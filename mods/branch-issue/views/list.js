// The two lists, and what sits around them: messages, the footer and refresh.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme } from "herdr";
import { linearQuery } from "../linear/graphql.js";
import { person, stateGroups, timeAgo } from "../linear/model.js";
import {
  TEXT,
  Busy,
  Button,
  CodeBlock,
  GroupHeader,
  HeaderTab,
  Icon,
  IconButton,
  IssueRow,
  Markdown,
  Message,
  PanelHeader,
  Row,
  SmallButton,
  StateDot,
  TextButton,
  TextField,
} from "./ui.js";

const SCOPES = [
  { id: "mine", label: "My issues" },
  { id: "cycle", label: "Active cycle" },
  { id: "all", label: "All issues" },
];
const STATES = [
  { id: "active", label: "Active" },
  { id: "backlog", label: "Backlog" },
  { id: "started", label: "Started" },
  { id: "done", label: "Done" },
  { id: "cancelled", label: "Cancelled" },
  { id: "all", label: "All states" },
];
const NO_PROJECT = "No project";
const PROJECT_TABS = [
  { id: "overview", label: "Overview" },
  { id: "activity", label: "Activity" },
  { id: "issues", label: "Issues" },
];
const PROJECT_STATES = { backlog: "Backlog", planned: "Planned", started: "In progress", paused: "Paused", completed: "Completed", canceled: "Canceled" };
const HEALTHS = { onTrack: ["On track", "done"], atRisk: ["At risk", "waiting"], offTrack: ["Off track", "danger"] };
const PROJECT_QUERY =
  "query($id:String!){project(id:$id){id name url description content state progress health startDate targetDate createdAt lead{name displayName} members{nodes{id name displayName}} projectMilestones{nodes{id name targetDate progress sortOrder issues(first:250){nodes{id}}}} projectUpdates(first:20){nodes{id body health createdAt user{name displayName}}}}}";
const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
// Groups by project name, A to Z, with the issues that have none at the end.
function projectGroups(items, mine = []) {
  const groups = new Map();
  for (const project of mine) groups.set(project.name, { name: project.name, items: [] });
  for (const item of items) {
    const name = item.project?.name ?? NO_PROJECT;
    if (!groups.has(name)) groups.set(name, { name, items: [] });
    groups.get(name).items.push(item);
  }
  return [...groups.values()].sort(
    (a, b) =>
      (a.name === NO_PROJECT) - (b.name === NO_PROJECT) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}
const labelOf = (choices, id) => choices.find((c) => c.id === id)?.label ?? "";

export const listMethods = {
  // Errors, confirmations and settings problems, under whichever header is showing.
  messages(root) {
    const t = theme();
    if (this.error)
      root.child(
        h_flex()
          .id("issue-error")
          .flex_none()
          .px(8)
          .gap(8)
          .items_center()
          .child(div().flex_1().min_w(0).child(Message(this.error, true)))
          .child(
            TextButton({
              id: "issue-retry",
              icon: "refresh",
              label: "Retry",
              disabled: this.busy || this.mutating,
              onClick: (cx) => this.refresh(cx),
            }),
          ),
      );
    if (this.notice)
      root.child(
        div().flex_none().px(14).py(5).text_size(TEXT.small).text_color(t.done).child(this.notice),
      );
    if (this.settingsProblems.length)
      root.child(
        div()
          .id("issue-settings-problems")
          .px(14)
          .py(5)
          .flex_none()
          .text_size(TEXT.caption)
          .text_color(t.ansi1)
          .whitespace_normal()
          .child(`mod.json settings: ${this.settingsProblems.join("; ")}`),
      );
    return root;
  },

  refreshButton() {
    return IconButton({
      id: "issue-refresh",
      icon: "refresh",
      label: "Refresh issues",
      spinning: Boolean(this.busy),
      disabled: this.busy || this.mutating,
      onClick: (cx) => this.refresh(cx),
    });
  },

  showView(view, cx) {
    if (view === this.view && !this.issue && !this.opening) return;
    if (this.issue || this.opening) this.backToList(cx);
    if (this.issue) return; // a write is under way, and leaving waits for it
    this.view = view;
    this.openProject = null;
    this.notice = null;
    localStorage.setItem("view", view);
    cx.notify();
  },

  // Waiting on a count not known yet. A refresh of a filter already read keeps its number.
  allCountPending() {
    if (!this.listLoaded || this.searchPending) return true;
    return Boolean(this.loading) && !this.cache[this.listKey()];
  },

  listHeader() {
    return PanelHeader()
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .ml(-8) // Lines the pills up with the rows below.
          .gap(4)
          .items_center()
          .role("tab_list")
          .child(
            HeaderTab({
              id: "issue-view-all",
              label: "My issues",
              count: `${this.items.length}${this.cursor ? "+" : ""}`,
              loading: this.allCountPending(),
              disabled: !this.listLoaded,
              active: this.view === "all",
              onClick: (cx) => this.showView("all", cx),
            }),
          )
          .child(
            HeaderTab({
              id: "issue-view-projects",
              label: "Projects",
              disabled: !this.listLoaded,
              active: this.view === "projects",
              onClick: (cx) => this.showView("projects", cx),
            }),
          )
          .child(
            HeaderTab({
              id: "issue-view-favorites",
              label: "Favorites",
              active: this.view === "favorites",
              onClick: (cx) => this.showView("favorites", cx),
            }),
          ),
      )
      .child(
        div()
          .flex_none()
          .text_size(TEXT.caption)
          .text_color(theme().dim)
          .tooltip(this.lastUpdated ? new Date(this.lastUpdated).toLocaleString() : "")
          .child(this.busy ? "Updating…" : this.updatedLabel().replace(/^Updated /, "")),
      )
      .child(this.refreshButton());
  },

  filters() {
    const t = theme();
    const pick = (id, label, accessibilityLabel, width, choices, value, triggerFocus, onChoose) =>
      this.chooser({
        id,
        label,
        accessibilityLabel,
        anchor: "top_left",
        width,
        choices,
        value,
        triggerFocus,
        onChoose,
      });
    return v_flex()
      .id("issue-filter-row")
      .flex_none()
      .px(14)
      .py(10)
      .gap(8)
      .border_b(1)
      .border_color(t.border)
      .child(h_flex().child(TextField({ id: "issue-search-input", state: this.search })));
  },

  issueRow(issue, t, underProject = false) {
    const owner = person(issue.assignee) || "Unassigned";
    const where = underProject ? null : issue.project?.name; // already the group's name
    return IssueRow({
      id: `issue-${issue.id}`,
      icon: StateDot(issue.state?.color),
      title: issue.title,
      identifier: issue.identifier,
      meta: [owner, timeAgo(issue.updatedAt), where].filter(Boolean).join(" · "),
      onClick: (cx) => {
        this.composer = null;
        this.notice = null;
        this.opening = { identifier: issue.identifier };
        this.openIssue(issue.identifier, cx);
        cx.notify();
      },
    });
  },

  // With nothing on the branch, say so and offer to link one.
  branchEmpty() {
    const t = theme();
    const box = v_flex().p(8).gap(10).min_w(0);
    if (!this.branch) return box.child(Message("Check out a branch to see its issue."));
    box.child(Message(`No issue found for ${this.branch}.`));
    return box.child(
      h_flex()
        .id("issue-link-row")
        .px(8)
        .gap(8)
        .items_center()
        .child(TextField({ id: "issue-link-input", state: this.linkInput, height: 28 }))
        .child(
          SmallButton({
            id: "issue-link",
            icon: "link",
            label: "Link issue",
            disabled: this.mutating,
            onClick: (cx) => this.linkIssue(cx),
          }),
        ),
    );
  },

  branchList(t) {
    if (!this.branchIssues.length && this.branchLoading)
      return Busy("Loading this branch's issues…");
    const list = v_flex()
      .id("issue-branch-list")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(6)
      .gap(2);
    if (!this.branchIssues.length) return list.child(this.branchEmpty());
    return list.children(this.branchIssues.map((issue) => this.issueRow(issue, t)));
  },

  // Linear does the matching, including identifiers and bare numbers.
  allList(t) {
    if (!this.items.length && this.busy) return Busy("Loading issues…");
    const list = v_flex()
      .id(`issue-list-${this.listKey()}`)
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(6);
    if (!this.items.length) list.child(Message("No matching issues."));
    stateGroups(this.items).forEach((group, i) => {
      const key = `state:${group.name}`;
      const open = !this.closedGroups.has(key);
      list.child(
        GroupHeader({
          id: `issue-group-${group.name}`,
          label: group.name,
          count: group.items.length,
          icon: StateDot(group.state?.color, 8),
          collapsed: !open,
          divided: i > 0,
          onClick: (cx) => this.toggleGroup(key, cx),
        }),
      );
      if (open) list.children(group.items.map((issue) => this.issueRow(issue, t)));
    });
    if (this.cursor)
      list.child(
        Row({
          id: "issue-more",
          onClick: this.loading || this.searchPending ? null : (cx) => this.loadList(cx, true),
        })
          .justify_center()
          .text_size(TEXT.small)
          .text_color(t.muted)
          .child(this.loading ? "Loading…" : "+ more"),
      );
    return list;
  },

  // Your own projects join the list unless a search is narrowing it.
  shownProjects() {
    return this.serverSearch ? [] : (this.myProjects ?? []);
  },

  // Projects only, with how many of my issues each holds. A click opens that project's list.
  projectList(t) {
    if (!this.items.length && this.busy) return Busy("Loading issues…");
    const groups = projectGroups(this.items, this.shownProjects());
    // A favorite project that isn't one of mine opens with no issues of mine.
    const open =
      this.openProject && (groups.find((g) => g.name === this.openProject) ?? { name: this.openProject, items: [] });
    if (open) return this.projectIssues(open, t);
    const list = v_flex()
      .id(`issue-projects-${this.listKey()}`)
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(6);
    if (!groups.length) list.child(Message("No matching issues."));
    for (const group of groups)
      list.child(
        Row({
          id: `issue-project-${group.name}`,
          onClick: (cx) => {
            this.openProject = group.name;
            this.projectTab = "overview";
            this.loadProjectDetail(group.name, cx);
            cx.notify();
          },
        })
          .gap(8)
          .child(Icon("issue", 13).text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().child(group.name))
          .child(
            div()
              .flex_none()
              .text_size(TEXT.caption)
              .text_color(t.dim)
              .child(`${group.items.length} ${group.items.length === 1 ? "issue" : "issues"}`),
          )
          .child(Icon("chevron-right", 12).text_color(t.dim)),
      );
    if (this.cursor)
      list.child(
        Row({
          id: "issue-more",
          onClick: this.loading || this.searchPending ? null : (cx) => this.loadList(cx, true),
        })
          .justify_center()
          .text_size(TEXT.small)
          .text_color(t.muted)
          .child(this.loading ? "Loading…" : "+ more"),
      );
    return list;
  },

  findProject(name) {
    return [...(this.myProjects ?? []), ...(this.favorites?.projects ?? [])].find((p) => p.name === name);
  },

  // Single issues and projects starred in Linear.
  favoritesList(t) {
    const list = v_flex().id("issue-favorites").flex_1().min_h(0).overflow_y_scrollbar().p(6);
    if (this.favoritesError) return list.child(Message(this.favoritesError, true));
    if (!this.favorites) return Busy("Loading favorites…");
    const { issues, projects } = this.favorites;
    if (!issues.length && !projects.length)
      return list.child(Message("Nothing is starred in Linear yet."));
    if (projects.length) {
      list.child(GroupHeader({ id: "favorite-projects", label: "Projects", count: projects.length, icon: Icon("issue", 13).text_color(t.dim) }));
      for (const project of projects)
        list.child(
          Row({
            id: `favorite-project-${project.id}`,
            onClick: (cx) => {
              this.view = "projects";
              localStorage.setItem("view", "projects");
              this.openProject = project.name;
              this.projectTab = "overview";
              this.loadProjectDetail(project.name, cx);
              cx.notify();
            },
          })
            .gap(8)
            .child(Icon("issue", 13).text_color(t.dim))
            .child(div().flex_1().min_w(0).truncate().child(project.name))
            .child(Icon("chevron-right", 12).text_color(t.dim)),
        );
    }
    if (issues.length) {
      list.child(GroupHeader({ id: "favorite-issues", label: "Issues", count: issues.length, divided: projects.length > 0 }));
      list.children(issues.map((issue) => this.issueRow(issue, t)));
    }
    return list;
  },

  // Overview and Activity come from the project itself; read once per project and kept.
  loadProjectDetail(name, cx) {
    this.projectDetails ??= new Map();
    if (this.projectDetails.has(name)) return;
    const project = this.findProject(name);
    if (!project) return;
    this.projectDetails.set(name, { loading: true });
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(PROJECT_QUERY, { id: project.id });
        this.projectDetails.set(name, { data: data.project });
      } catch (e) {
        this.projectDetails.set(name, { error: e.message });
      } finally {
        cx.notify();
      }
    });
  },

  // One project: a way back, three pills (Overview, Activity, Issues), then the picked one.
  projectIssues(group, t) {
    const hasDetail = group.name !== NO_PROJECT && Boolean(this.findProject(group.name));
    const tab = hasDetail ? (this.projectTab ?? "overview") : "issues";
    const list = v_flex()
      .id(`issue-project-${group.name}-${tab}`)
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(6);
    list.child(
      Row({
        id: "issue-project-back",
        onClick: (cx) => {
          this.openProject = null;
          cx.notify();
        },
      })
        .gap(8)
        .child(Icon("chevron-left", 12).text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().font_medium().child(group.name)),
    );
    if (hasDetail)
      list.child(
        h_flex()
          .id("issue-project-tabs")
          .px(6)
          .py(4)
          .gap(4)
          .role("tab_list")
          .children(
            PROJECT_TABS.map((entry) =>
              HeaderTab({
                id: `issue-project-tab-${entry.id}`,
                label: entry.label,
                count: entry.id === "issues" ? group.items.length : undefined,
                active: tab === entry.id,
                onClick: (cx) => {
                  this.projectTab = entry.id;
                  cx.notify();
                },
              }),
            ),
          ),
      );
    if (tab === "overview") return this.projectOverview(list, this.projectDetails?.get(group.name), t);
    if (tab === "activity") return this.projectActivity(list, this.projectDetails?.get(group.name), t);
    return this.projectIssueGroups(list, group, t);
  },

  projectIssueGroups(list, group, t) {
    // Milestone pills filter the project's issues; "All" clears the filter.
    // In Linear's own order.
    const milestones = [...(this.projectDetails?.get(group.name)?.data?.projectMilestones?.nodes ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    this.milestoneFilter ??= new Map();
    const picked = milestones.find((m) => m.id === this.milestoneFilter.get(group.name));
    const pickedIds = picked && new Set(picked.issues.nodes.map((n) => n.id));
    const items = pickedIds ? group.items.filter((issue) => pickedIds.has(issue.id)) : group.items;
    if (milestones.length)
      list.child(
        h_flex()
          .id("issue-milestone-filter")
          .px(6)
          .py(4)
          .child(
            this.chooser({
              id: "issue-milestone-pick",
              pill: true,
              icon: "state",
              label: picked ? picked.name : "All milestones",
              accessibilityLabel: "Milestone",
              anchor: "top_left",
              width: 240,
              maxRows: 6,
              choices: [
                { id: "all", label: "All milestones" },
                ...milestones.map((m) => ({ id: m.id, label: m.name, detail: `${Math.round(m.progress ?? 0)}%` })),
              ],
              value: picked?.id ?? "all",
              triggerFocus: this.milestonePick,
              onChoose: (id, cx) => this.milestoneFilter.set(group.name, id === "all" ? null : id),
            }),
          ),
      );
    if (!items.length)
      list.child(div().px(14).py(8).text_size(TEXT.small).text_color(t.dim).child(picked ? "No issues of yours in this milestone." : "No issues of yours in this project."));
    stateGroups(items).forEach((states, i) => {
      const key = `project-state:${group.name}:${states.name}`;
      const open = !this.closedGroups.has(key);
      list.child(
        GroupHeader({
          id: `issue-project-group-${states.name}`,
          label: states.name,
          count: states.items.length,
          icon: StateDot(states.state?.color, 8),
          collapsed: !open,
          divided: i > 0,
          onClick: (cx) => this.toggleGroup(key, cx),
        }),
      );
      if (open) list.children(states.items.map((issue) => this.issueRow(issue, t, true)));
    });
    return list;
  },

  projectOverview(list, detail, t) {
    if (!detail || detail.loading) return list.child(Busy("Loading project…"));
    if (detail.error) return list.child(Message(detail.error, true));
    const p = detail.data;
    const COLORS = { danger: t.ansi1, waiting: t.ansi3, done: t.ansi2 };
    const pill = (label, color) =>
      div().h(28).px(11).flex().items_center().flex_none().rounded(14).bg(t.hover).text_size(TEXT.small).font_medium().text_color(color ?? t.foreground).child(label);
    const pills = h_flex().gap(8).flex_wrap().items_center()
      .child(pill(PROJECT_STATES[p.state] ?? p.state))
      .child(pill(`${Math.round((p.progress ?? 0) * 100)}%`))
      .when(Boolean(HEALTHS[p.health]), (el) => el.child(pill(HEALTHS[p.health][0], COLORS[HEALTHS[p.health][1]])))
      .when(Boolean(p.lead), (el) => el.child(pill(`Lead · ${p.lead.displayName || p.lead.name}`)))
      .when(Boolean(p.startDate), (el) => el.child(pill(`Start ${shortDate(p.startDate)}`, t.muted)))
      .when(Boolean(p.targetDate), (el) => el.child(pill(`Target ${shortDate(p.targetDate)}`, t.muted)));
    list.child(
      v_flex().px(8).pt(6).pb(8).gap(10).min_w(0)
        .child(v_flex().px(10).py(10).gap(8).rounded(14).bg(`${t.raised.slice(0, 7)}80`).child(pills))
        .when(Boolean(p.description), (el) => el.child(div().text_size(TEXT.body + 1).text_color(t.muted).whitespace_normal().child(p.description)))
        .when(Boolean(p.content) && p.content !== p.description, (el) => el.child(Markdown(`project-content-${p.id}`, p.content, 14.5))),
    );
    const milestones = [...(p.projectMilestones?.nodes ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    if (milestones.length) {
      list.child(GroupHeader({ id: "project-milestones", label: "Milestones", count: milestones.length, divided: true }));
      for (const m of milestones)
        list.child(
          Row({ id: `project-milestone-${m.id}` })
            .gap(8)
            .child(div().flex_1().min_w(0).truncate().child(m.name))
            .child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).child([shortDate(m.targetDate), `${Math.round(m.progress ?? 0)}%`].filter(Boolean).join(" · "))),
        );
    }
    const members = p.members?.nodes ?? [];
    if (members.length) {
      list.child(GroupHeader({ id: "project-members", label: "Members", count: members.length, divided: true }));
      list.child(div().px(14).py(4).text_size(TEXT.small).text_color(t.muted).whitespace_normal().child(members.map((m) => m.displayName || m.name).join(", ")));
    }
    return list;
  },

  projectActivity(list, detail, t) {
    if (!detail || detail.loading) return list.child(Busy("Loading project…"));
    if (detail.error) return list.child(Message(detail.error, true));
    const p = detail.data;
    const COLORS = { danger: t.ansi1, waiting: t.ansi3, done: t.ansi2 };
    const updates = p.projectUpdates?.nodes ?? [];
    for (const u of updates)
      list.child(
        v_flex().id(`project-update-${u.id}`).px(10).py(8).gap(4).min_w(0).border_b(1).border_color(t.border)
          .child(
            h_flex().gap(8).items_center()
              .child(div().text_size(TEXT.small).font_medium().child(u.user?.displayName || u.user?.name || "Someone"))
              .child(div().text_size(TEXT.caption).text_color(t.dim).child(timeAgo(u.createdAt)))
              .child(div().flex_1())
              .when(Boolean(HEALTHS[u.health]), (el) => el.child(div().text_size(TEXT.caption).text_color(COLORS[HEALTHS[u.health][1]]).child(HEALTHS[u.health][0]))),
          )
          .child(Markdown(`project-update-body-${u.id}`, u.body || "", 14)),
      );
    if (!updates.length) list.child(div().px(14).py(8).text_size(TEXT.small).text_color(t.dim).child("No project updates yet."));
    return list.child(div().px(14).py(8).text_size(TEXT.caption).text_color(t.dim).child(`Project created ${timeAgo(p.createdAt)}`));
  },

  renderList(root) {
    const t = theme();
    root.child(this.listHeader());
    this.messages(root);
    if (this.view !== "favorites") root.child(this.filters());
    root.child(
      this.view === "projects"
        ? this.projectList(t)
        : this.view === "favorites"
          ? this.favoritesList(t)
          : this.allList(t),
    );
    return root;
  },

  // Nothing works without a key, so this replaces everything below the tabs.
  renderKeyProblem(root, problem) {
    const t = theme();
    root.child(this.listHeader());
    root.child(
      v_flex()
        .id("issue-key-problem")
        .flex_1()
        .min_h(0)
        .px(24)
        .gap(12)
        .items_center()
        .justify_center()
        .child(Icon("issue", 24).text_color(t.dim))
        .child(div().font_medium().child(problem.title))
        .child(
          div()
            .text_size(TEXT.small)
            .text_color(t.muted)
            .whitespace_normal()
            .text_center()
            .child(problem.detail),
        )
        .child(CodeBlock(problem.command))
        .child(
          h_flex()
            .gap(8)
            .child(
              Button({
                id: "issue-get-key",
                label: "Create a key",
                onClick: (cx) => cx.open_url("https://linear.app/settings/api"),
              }),
            )
            .child(
              Button({
                id: "issue-key-retry",
                label: this.busy ? "Checking…" : "Try again",
                primary: true,
                disabled: this.busy,
                onClick: (cx) => {
                  this.error = null;
                  this.refresh(cx);
                },
              }),
            ),
        ),
    );
    return root;
  },

  // From opening an issue until it arrives, the content is only this.
  renderOpening(root) {
    root.child(this.listHeader());
    this.messages(root);
    if (this.showsBack(this.opening.identifier))
      root.child(h_flex().flex_none().px(8).py(5).child(this.backButton()));
    root.child(Busy(`Loading ${this.opening.identifier}…`));
    return root;
  },
};
