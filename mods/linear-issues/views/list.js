// The two lists, and what sits around them: messages, the footer and refresh.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme } from "herdr";
import { linearQuery, PARENT_FIELDS } from "../linear/graphql.js";
import { person, stateGroups, timeAgo, workflowOrder } from "../linear/model.js";
import {
  TEXT,
  codeFont,
  halfTone,
  Avatar,
  Busy,
  Button,
  Chip,
  CodeBlock,
  GroupHeader,
  HeaderTab,
  Icon,
  IconButton,
  IssueRow,
  Markdown,
  Message,
  PanelHeader,
  PillTab,
  PriorityIcon,
  ProjectIcon,
  ProjectStateIcon,
  Row,
  RowBadge,
  SmallButton,
  StateDot,
  StateIcon,
  TextButton,
  TextField,
  Title,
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
const PRIORITY_CHOICES = [
  { id: 0, label: "No priority" },
  { id: 1, label: "Urgent" },
  { id: 2, label: "High" },
  { id: 3, label: "Medium" },
  { id: 4, label: "Low" },
];
const PROJECT_TABS = [
  { id: "overview", label: "Overview" },
  { id: "activity", label: "Activity" },
  { id: "issues", label: "Issues" },
];
const PROJECT_STATES = { backlog: "Backlog", planned: "Planned", started: "In progress", paused: "Paused", completed: "Completed", canceled: "Canceled" };
const HEALTHS = { onTrack: ["On track", "done"], atRisk: ["At risk", "waiting"], offTrack: ["Off track", "danger"] };
const PROJECT_QUERY =
  "query($id:String!){project(id:$id){id name url description content state progress health startDate targetDate createdAt color icon priority priorityLabel status{id name type color} lead{id name displayName} members{nodes{id name displayName}} externalLinks{nodes{id label url}} projectMilestones{nodes{id name targetDate progress sortOrder}} projectUpdates(first:20){nodes{id body health createdAt user{name displayName}}}}}";
// Every issue in the project, for the Issues tab: its filters, nesting and badges.
const PROJECT_ISSUES_QUERY =
  `query($id:String!){project(id:$id){issues(first:150){nodes{id identifier title url updatedAt priority priorityLabel sortOrder subIssueSortOrder state{id name type color} assignee{id name displayName} team{id} ${PARENT_FIELDS} projectMilestone{id} children(first:20){nodes{id state{type}}} relations(first:5){nodes{type relatedIssue{state{type}}}} inverseRelations(first:5){nodes{type issue{state{type}}}}}}}}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "Jul 21, 2026": the app's JavaScript ignores toLocaleDateString's options.
const shortDate = (iso) => {
  if (!iso) return "";
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  return `${MONTHS[month - 1]} ${day}, ${year}`;
};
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
      .child(this.newIssueButton())
      .child(this.refreshButton());
  },

  // In every header, so a new issue can start from a list, a project or an issue.
  newIssueButton() {
    return IconButton({
      id: "issue-new",
      icon: "plus",
      label: "New issue",
      disabled: this.mutating || !this.listLoaded,
      onClick: (cx) => this.startNewIssue(cx),
    });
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
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(TextField({ id: "issue-search-input", state: this.search }))
          .when(this.view === "all" || this.view === "projects", (el) => el.child(this.displayButton())),
      );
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
      .py(6);
    if (!this.items.length) list.child(Message("No matching issues."));
    // Parent, sub-issues and relations come from a second read, once it's back.
    const items = this.items.map((issue) => ({ ...issue, ...this.rowExtras?.get(issue.id) }));
    const shown = this.displayedItems(items);
    if (this.items.length && !shown.length) list.child(Message("The display options hide every issue."));
    this.displaySections(list, shown, t);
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
    const list = v_flex()
      .id(`issue-projects-${this.listKey()}`)
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .py(6);
    // One list in the chosen order. Issues without a project aren't a project; My issues shows them.
    const projects = this.orderedProjects(groups.filter((g) => g.name !== NO_PROJECT));
    if (!projects.length) list.child(Message("No matching projects."));
    const custom = this.displayOptions().projectOrdering === "custom";
    if (custom) this.projectDropZone(list, projects);
    if (projects.length) list.child(this.projectTableHeader(t, custom));
    for (const group of projects) list.child(custom ? this.draggableProject(group, t) : this.projectRow(group, t));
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

  // The Projects table's columns after Name: narrow, headed by an icon, so Name gets the room.
  projectColumns() {
    return [
      { id: "health", label: "Health", icon: "health", w: 22, align: "center" },
      { id: "progress", label: "Progress", text: "%", w: 36, align: "end" },
      { id: "issues", label: "My issues", icon: "issue", w: 28, align: "end" },
      { id: "status", label: "Status", icon: "project-planned", w: 22, align: "center" },
      { id: "lead", label: "Lead", icon: "user", w: 24, align: "center" },
    ];
  },

  projectCell(column, content) {
    const cell = h_flex().w(column.w).flex_none().items_center();
    const placed = column.align === "end" ? cell.justify_end() : column.align === "center" ? cell.justify_center() : cell;
    return content ? placed.child(content) : placed;
  },

  // The table's heading row, lined up with the rows below. `handle` leaves room for the grips.
  projectTableHeader(t, handle) {
    return h_flex()
      .id("issue-projects-header")
      .h(30)
      .flex_none()
      .mx(6)
      .px(8)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .text_size(TEXT.caption)
      .text_color(t.dim)
      .when(handle, (el) => el.child(div().w(14).flex_none()))
      .child(div().flex_1().min_w(0).child("Name"))
      .children(
        this.projectColumns().map((c) =>
          this.projectCell(c, div().id(`issue-projects-col-${c.id}`).tooltip(c.label).child(c.icon ? Icon(c.icon, 12) : c.text)),
        ),
      );
  },

  // One table row: priority, icon and name, then health, progress, my issues in it, status and lead.
  // `handle` goes first: the grip that drags it, in custom order.
  projectRow(group, t, handle = null) {
    const meta = this.projectMeta?.get(group.name);
    const COLORS = { danger: t.ansi1, waiting: t.ansi3, done: t.ansi2 };
    const health = HEALTHS[meta?.health];
    const lead = meta?.lead && (meta.lead.displayName || meta.lead.name);
    const cells = {
      health: health && Icon("health", 13).text_color(COLORS[health[1]]).tooltip(health[0]),
      progress: meta && div().text_size(TEXT.small).text_color(t.muted).child(`${Math.round((meta.progress ?? 0) * 100)}%`),
      issues: div().text_size(TEXT.small).text_color(t.muted).tooltip(`${group.items.length} of my issues`).child(String(group.items.length)),
      status: meta && ProjectStateIcon(meta.state, 14).tooltip(PROJECT_STATES[meta.state] ?? meta.state),
      lead: meta && (lead ? Avatar(lead, 18) : Icon("user", 14).text_color(t.dim).tooltip("No lead")),
    };
    return h_flex()
      .id(`issue-project-${group.name}`)
      .h(36)
      .flex_none()
      .mx(6)
      .px(8)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.openProject = group.name;
        this.projectTab = "overview";
        this.loadProjectDetail(group.name, cx);
        cx.notify();
      })
      .when(Boolean(handle), (el) => el.child(handle))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(8)
          .items_center()
          .child(meta ? PriorityIcon(meta.priority, 14) : div().w(14).flex_none())
          .child(ProjectIcon(meta ?? this.projectLook(group.name), 16))
          .child(div().flex_1().min_w(0).truncate().child(group.name)),
      )
      .children(this.projectColumns().map((c) => this.projectCell(c, cells[c.id] || null)));
  },

  findProject(name) {
    return (
      [...(this.myProjects ?? []), ...(this.favorites?.projects ?? [])].find((p) => p.name === name) ??
      this.projectMeta?.get(name)
    );
  },

  // Single issues and projects starred in Linear.
  favoritesList(t) {
    const list = v_flex().id("issue-favorites").flex_1().min_h(0).overflow_y_scrollbar().py(6);
    if (this.favoritesError) return list.child(Message(this.favoritesError, true));
    if (!this.favorites) return Busy("Loading favorites…");
    const { issues, projects } = this.favorites;
    if (!issues.length && !projects.length)
      return list.child(Message("Nothing is starred in Linear yet."));
    // Both open unless shut, unlike state groups.
    const shut = (key) => this.closedGroups.has(key);
    if (projects.length) {
      list.child(
        this.sectionHeader(
          { id: "favorite-projects", key: "favorites:projects", open: !shut("favorites:projects"), label: "Projects", count: String(projects.length), first: true },
          t,
        ),
      );
      if (!shut("favorites:projects"))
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
              .h(36)
              .mx(6)
              .gap(8)
              .child(ProjectIcon(this.projectLook(project.name), 16))
              .child(div().flex_1().min_w(0).truncate().child(project.name))
              .child(Icon("chevron-right", 12).text_color(t.dim)),
          );
    }
    if (issues.length) {
      list.child(
        this.sectionHeader(
          { id: "favorite-issues", key: "favorites:issues", open: !shut("favorites:issues"), label: "Issues", count: String(issues.length), first: !projects.length },
          t,
        ),
      );
      if (!shut("favorites:issues")) list.children(issues.map((issue) => this.projectIssueRow(issue, 0, t)));
    }
    return list;
  },

  // Overview, Activity and every issue of the project, read together and kept.
  // `force` re-reads one already loaded, keeping it on screen meanwhile.
  loadProjectDetail(name, cx, force = false) {
    this.projectDetails ??= new Map();
    this.loadWorkspace(cx);
    const old = this.projectDetails.get(name);
    if (old && (!force || old.loading)) return;
    const project = this.findProject(name);
    if (!project) return;
    this.projectDetails.set(name, { ...old, loading: !old?.data });
    cx.spawn(async (cx) => {
      try {
        const [detail, issues] = await Promise.all([
          linearQuery(PROJECT_QUERY, { id: project.id }),
          linearQuery(PROJECT_ISSUES_QUERY, { id: project.id }),
        ]);
        this.projectDetails.set(name, { data: detail.project, issues: issues.project?.issues?.nodes ?? [] });
      } catch (e) {
        this.projectDetails.set(name, { ...old, loading: false, error: e.message });
      } finally {
        cx.notify();
      }
    });
  },

  // One project as Linear's mobile page: a breadcrumb, three round tabs, then the picked one.
  renderProject(root, t) {
    const name = this.openProject;
    const group = projectGroups(this.items, this.shownProjects()).find((g) => g.name === name) ?? { name, items: [] };
    const detail = this.projectDetails?.get(name);
    const hasDetail = name !== NO_PROJECT && Boolean(this.findProject(name));
    const tab = hasDetail ? (this.projectTab ?? "overview") : "issues";
    root.child(this.projectHeader(name, detail?.data, t));
    this.messages(root);
    if (hasDetail)
      root.child(
        h_flex()
          .id("issue-project-tabs")
          .flex_none()
          .px(12)
          .py(8)
          .gap(4)
          .role("tab_list")
          .children(
            PROJECT_TABS.map((entry) =>
              PillTab({
                id: `issue-project-tab-${entry.id}`,
                label: entry.label,
                active: tab === entry.id,
                onClick: (cx) => {
                  this.projectTab = entry.id;
                  cx.notify();
                },
              }),
            ),
          ),
      );
    const body = v_flex().id(`issue-project-${name}-${tab}`).flex_1().min_h(0).overflow_y_scrollbar();
    if (tab === "overview") this.projectOverview(body, detail, t);
    else if (tab === "activity") this.projectActivity(body, detail, t);
    else this.projectIssueGroups(body, group, detail, t);
    return root.child(body);
  },

  projectHeader(name, data, t) {
    return PanelHeader()
      .gap(6)
      .child(
        IconButton({
          id: "issue-project-back",
          icon: "chevron-left",
          label: "Back to projects",
          onClick: (cx) => {
            this.openProject = null;
            cx.notify();
          },
        }).ml(-6),
      )
      .child(div().flex_none().text_size(TEXT.small).text_color(t.muted).child("Projects"))
      .child(div().flex_none().text_color(t.dim).child("›"))
      .child(ProjectIcon(data ?? this.projectLook(name), 15))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).child(name))
      .when(Boolean(data?.url), (el) =>
        el.child(IconButton({ id: "issue-project-open", icon: "external", label: "Open in Linear", onClick: (cx) => cx.open_url(data.url) })),
      )
      .child(this.newIssueButton())
      .child(this.refreshButton());
  },

  // Grouped by state with Linear's defaults: mine only, finished groups shut, sub-issues under their parent.
  projectIssueGroups(list, group, detail, t) {
    const all = detail?.issues;
    if (!all && detail?.loading) return list.child(Busy("Loading project…"));
    if (!all && detail?.error) list.child(Message(detail.error, true));
    // In Linear's own order.
    const milestones = [...(detail?.data?.projectMilestones?.nodes ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    this.milestoneFilter ??= new Map();
    this.projectShowAll ??= new Set();
    const showAll = this.projectShowAll.has(group.name);
    const picked = all && milestones.find((m) => m.id === this.milestoneFilter.get(group.name));
    // Without the project's own list, my issues from the main list are all there is.
    const source = all ?? group.items;
    const inMilestone = (issue) => !picked || issue.projectMilestone?.id === picked.id;
    const shown = source.filter((issue) => inMilestone(issue) && (!all || showAll || issue.assignee?.id === this.me?.id));
    const filtered = shown.length !== source.length;
    if (all)
      list.child(
        h_flex()
          .id("issue-project-filters")
          .px(12)
          .pb(6)
          .gap(6)
          .flex_wrap()
          .items_center()
          .child(
            Chip({
              id: "issue-project-mine",
              lead: Icon("user", 13).text_color(t.dim),
              label: showAll ? "All assignees" : "Assigned to me",
              tooltip: "Whose issues to show",
              onClick: (cx) => {
                if (!this.projectShowAll.delete(group.name)) this.projectShowAll.add(group.name);
                cx.notify();
              },
            }),
          )
          .when(milestones.length > 0, (el) =>
            el.child(
              this.chooser({
                id: "issue-milestone-pick",
                pill: true,
                lead: Icon("milestone", 13).text_color(t.dim),
                label: picked ? picked.name : "All milestones",
                accessibilityLabel: "Milestone",
                anchor: "top_left",
                width: 240,
                maxRows: 6,
                choices: [
                  { id: "all", label: "All milestones", icon: Icon("milestone", 13).text_color(t.dim) },
                  ...milestones.map((m) => ({
                    id: m.id,
                    label: m.name,
                    icon: Icon("milestone", 13).text_color(t.muted),
                    detail: `${Math.round(m.progress ?? 0)}%`,
                  })),
                ],
                value: picked?.id ?? "all",
                triggerFocus: this.milestonePick,
                onChoose: (id) => this.milestoneFilter.set(group.name, id === "all" ? null : id),
              }),
            ),
          ),
      );
    const totals = new Map(stateGroups(source.filter(inMilestone)).map((g) => [g.name, g.items.length]));
    if (!shown.length)
      list.child(div().px(16).py(8).text_size(TEXT.small).text_color(t.dim).child(picked ? "No issues in this milestone." : "No issues of yours in this project."));
    this.stateSections(list, shown, `project-group:${group.name}`, totals, t);
    if (filtered && all)
      list.child(
        h_flex()
          .id("issue-project-hidden")
          .py(16)
          .gap(10)
          .justify_center()
          .items_center()
          .text_size(TEXT.small)
          .child(div().text_color(t.muted).child(`${source.length - shown.length} ${source.length - shown.length === 1 ? "issue" : "issues"} hidden by filters`))
          .child(
            TextButton({
              id: "issue-project-clear",
              label: "Clear filters ×",
              onClick: (cx) => {
                this.projectShowAll.add(group.name);
                this.milestoneFilter.set(group.name, null);
                cx.notify();
              },
            }),
          ),
      );
    return list;
  },

  // A row's priority or state icon, which opens its menu in place and writes on choice.
  // Without the team's states, the state icon stays a picture.
  rowPicker(issue, field, icon, t) {
    const states = field === "state" && workflowOrder(this.teamStates?.get(issue.team?.id) ?? []);
    if (field === "state" && !states.length) return icon;
    // Icons only for the open menu, so a long list stays quick to draw.
    const open = this.openMenu === `row-${field}-${issue.id}`;
    const choices =
      field === "state"
        ? states.map((s) => ({ id: s.id, label: s.name, icon: open ? StateIcon(s, 14) : null }))
        : PRIORITY_CHOICES.map((p) => ({ ...p, icon: open ? PriorityIcon(p.id, 14) : null }));
    return this.chooser({
      id: `row-${field}-${issue.id}`,
      accessibilityLabel: field === "state" ? "State" : "Priority",
      anchor: "top_left",
      width: 200,
      maxRows: 8,
      trigger: div()
        .id(`row-${field}-trigger-${issue.id}`)
        .size(22)
        .mx(-4)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(5)
        .cursor_pointer()
        .hover((s) => s.bg(t.selected))
        .tooltip(field === "state" ? `State: ${issue.state?.name ?? "none"}` : `Priority: ${issue.priorityLabel || "No priority"}`)
        // The menu opens on press; the click mustn't then open the issue.
        .on_click((_e, cx) => cx.stop_propagation())
        .child(icon),
      choices,
      value: field === "state" ? issue.state?.id : issue.priority,
      onChoose: (id, cx) => {
        cx.stop_propagation();
        if (field === "state") {
          if (id !== issue.state?.id) this.updateRow(issue, { stateId: id }, "State", cx);
        } else if (id !== issue.priority) this.updateRow(issue, { priority: id }, "Priority", cx);
      },
    });
  },

  // A shaded section heading, as Linear's: open or shut, an icon, a name and a count.
  sectionHeader({ id, key, open, icon, label, count, first }, t) {
    return h_flex()
      .id(id)
      .h(34)
      .flex_none()
      .mx(6)
      .mt(first ? 2 : 6)
      .px(8)
      .gap(8)
      .items_center()
      .rounded(8)
      .bg(halfTone(t.raised))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.toggleGroup(key, cx))
      .child(Icon(open ? "chevron-down" : "chevron-right", 11).text_color(t.dim))
      .when(Boolean(icon), (el) => el.child(icon))
      .child(div().font_medium().text_size(TEXT.small).child(label))
      .child(div().text_size(TEXT.small).text_color(t.dim).child(count));
  },

  // Issues by state with Linear's defaults: finished groups shut, sub-issues under their parent.
  // `keyPrefix` keeps each list's open groups apart; a key there means "not as by default".
  // `totals` (state name → count) shows "shown / total" when a filter hides some.
  stateSections(list, items, keyPrefix, totals, t) {
    const CLOSED_BY_DEFAULT = ["backlog", "completed", "canceled", "duplicate"];
    stateGroups(items).forEach((states, i) => {
      const key = `${keyPrefix}:${states.name}`;
      const open = CLOSED_BY_DEFAULT.includes(states.state?.type) === this.closedGroups.has(key);
      const total = totals?.get(states.name) ?? states.items.length;
      list.child(
        this.sectionHeader(
          {
            id: `issue-group-${keyPrefix}-${states.name}`,
            key,
            open,
            icon: StateIcon(states.state, 14),
            label: states.name,
            count: total !== states.items.length ? `${states.items.length} / ${total}` : String(total),
            first: i === 0,
          },
          t,
        ),
      );
      if (open) this.nestedRows(list, states.items, t);
    });
  },

  // Sub-issues under their parent, as Linear. A parent that isn't in `issues` (another group,
  // or filtered out) shows dimmed above its sub-issues, where the first of them would be.
  nestedRows(list, issues, t, shown = null) {
    const ids = new Set(issues.map((issue) => issue.id));
    const draw = (issue, depth, context = false) => {
      list.child(this.projectIssueRow(issue, depth, t, shown, context));
      const children = issues.filter((c) => c.parent?.id === issue.id);
      children.sort((a, b) => (a.subIssueSortOrder ?? 0) - (b.subIssueSortOrder ?? 0));
      for (const child of children) draw(child, depth + 1);
    };
    const placed = new Set();
    for (const issue of issues) {
      const parent = issue.parent;
      if (ids.has(parent?.id)) continue;
      // Without the parent's title (not read yet), the sub-issue stands alone.
      if (!parent?.title) draw(issue, 0);
      else if (!placed.has(parent.id)) {
        placed.add(parent.id);
        draw(parent, 0, true);
      }
    }
  },

  // Priority, state, title, then what blocks it, what it blocks, its sub-issues and who has it.
  // `shown` (a Set of property ids) picks what a My issues row carries; without it, Linear's defaults.
  // `context` dims a parent shown only to hold its sub-issues.
  projectIssueRow(issue, depth, t, shown = null, context = false) {
    const has = (property) => !shown || shown.has(property);
    const children = issue.children?.nodes ?? [];
    const childrenDone = children.filter((c) => ["completed", "canceled"].includes(c.state?.type)).length;
    // As Linear, a block ends once the other issue is finished.
    const open = (other) => !["completed", "canceled"].includes(other?.state?.type);
    const blockedBy = (issue.inverseRelations?.nodes ?? []).filter((r) => r.type === "blocks" && open(r.issue)).length;
    const blocking = (issue.relations?.nodes ?? []).filter((r) => r.type === "blocks" && open(r.relatedIssue)).length;
    const owner = person(issue.assignee);
    return h_flex()
      .id(`project-issue-${issue.id}`)
      .h(36)
      .flex_none()
      .mx(6)
      .px(8)
      .gap(8)
      .items_center()
      .rounded(7)
      .when(context, (el) => el.opacity(0.5))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(issue.identifier)
      .on_click((_e, cx) => {
        if (this.openMenu) return; // a click inside a row's open menu
        this.composer = null;
        this.notice = null;
        this.opening = { identifier: issue.identifier };
        this.openIssue(issue.identifier, cx);
        cx.notify();
      })
      .when(depth > 0, (el) => el.child(div().w(depth * 18 - 10).h_full().flex_none().border_r(1).border_color(t.border)))
      .when(has("priority"), (el) => el.child(this.rowPicker(issue, "priority", PriorityIcon(issue.priority, 14), t)))
      .when(Boolean(shown?.has("id")), (el) =>
        el.child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).font_family(codeFont()).child(issue.identifier)),
      )
      .when(has("status"), (el) => el.child(this.rowPicker(issue, "state", StateIcon(issue.state, 14), t)))
      .child(div().flex_1().min_w(0).truncate().child(issue.title))
      .when(Boolean(shown?.has("labels")), (el) =>
        el.children(
          (issue.labels?.nodes ?? issue.labels ?? []).slice(0, 2).map((label) =>
            RowBadge({ label: label.name, tooltip: "Label" }),
          ),
        ),
      )
      .when(Boolean(shown?.has("project") && issue.project), (el) =>
        el.child(
          h_flex()
            .flex_shrink(1)
            .min_w(0)
            .max_w(130)
            .gap(5)
            .items_center()
            .text_size(TEXT.caption)
            .text_color(t.muted)
            .child(ProjectIcon(this.projectLook(issue.project.name), 12))
            .child(div().min_w(0).truncate().child(issue.project.name)),
        ),
      )
      .when(Boolean(shown?.has("cycle") && issue.cycle), (el) =>
        el.child(div().flex_none().text_size(TEXT.caption).text_color(t.muted).child(issue.cycle?.name || `Cycle ${issue.cycle?.number}`)),
      )
      .when(Boolean(shown?.has("created")), (el) =>
        el.child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).tooltip("Created").child(shortDate(issue.createdAt).replace(/, \d+$/, ""))),
      )
      .when(Boolean(shown?.has("updated")), (el) =>
        el.child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).tooltip("Updated").child(shortDate(issue.updatedAt).replace(/, \d+$/, ""))),
      )
      .when(blockedBy > 0, (el) => el.child(RowBadge({ icon: "blocked", color: t.ansi1, label: String(blockedBy), tooltip: `Blocked by ${blockedBy}` })))
      .when(blocking > 0, (el) => el.child(RowBadge({ icon: "blocking", color: t.ansi1, label: String(blocking), tooltip: `Blocking ${blocking}` })))
      .when(children.length > 0, (el) =>
        el.child(RowBadge({ label: `${childrenDone}/${children.length}`, tooltip: "Sub-issues done" })),
      )
      .when(has("assignee"), (el) => el.child(owner ? Avatar(owner, 18) : Icon("user", 14).text_color(t.dim)));
  },

  // A project update as a card: health, author and when, then what it says.
  updateCard(u, title, t) {
    const COLORS = { danger: t.ansi1, waiting: t.ansi3, done: t.ansi2 };
    const health = HEALTHS[u.health];
    const author = u.user?.displayName || u.user?.name || "Someone";
    return v_flex()
      .id(`project-update-${u.id}`)
      .flex_none()
      .min_w(0)
      .p(12)
      .gap(10)
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .when(Boolean(title), (el) => el.child(div().text_size(TEXT.small).text_color(t.muted).child(title)))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .text_size(TEXT.small)
          .when(Boolean(health), (el) =>
            el.child(
              h_flex()
                .gap(5)
                .items_center()
                .text_color(COLORS[health?.[1]])
                .child(Icon("health", 13).text_color(COLORS[health?.[1]]))
                .child(health?.[0] ?? ""),
            ),
          )
          .child(Avatar(author, 16))
          .child(div().min_w(0).truncate().font_medium().child(author))
          .child(div().flex_none().text_color(t.dim).child(timeAgo(u.createdAt))),
      )
      .child(Markdown(`project-update-body-${u.id}`, u.body || "", 14));
  },

  projectOverview(list, detail, t) {
    if (!detail || (detail.loading && !detail.data)) return list.child(Busy("Loading project…"));
    if (!detail.data) return list.child(Message(detail.error, true));
    const p = detail.data;
    const COLORS = { danger: t.ansi1, waiting: t.ansi3, done: t.ansi2 };
    const lead = p.lead && (p.lead.displayName || p.lead.name);
    const members = p.members?.nodes ?? [];
    const dates = [p.startDate, p.targetDate].some(Boolean) && `${shortDate(p.startDate) || "…"} → ${shortDate(p.targetDate) || "…"}`;
    const health = HEALTHS[p.health];
    const memberIds = new Set(members.map((m) => m.id));
    // The workspace's people, or the members alone until they're read.
    const people = this.orgUsers ?? members;
    // A workspace may name a status "Paused" with the started type; its icon follows the name.
    const statusLook = (s) => (s?.name?.toLowerCase() === "paused" ? "paused" : s?.type);
    const pick = (options) => this.chooser({ pill: true, anchor: "top_left", width: 220, maxRows: 8, ...options });
    const chips = h_flex()
      .gap(6)
      .flex_wrap()
      .items_center()
      // Status, priority, lead and members write on choice, as an issue's pills do.
      .child(
        pick({
          id: "project-state-pick",
          lead: ProjectStateIcon(statusLook(p.status) ?? p.state, 14),
          label: `${p.status?.name ?? PROJECT_STATES[p.state] ?? p.state} · ${Math.round((p.progress ?? 0) * 100)}%`,
          accessibilityLabel: "Status and progress",
          choices: (this.projectStatuses ?? []).map((s) => ({ id: s.id, label: s.name, icon: ProjectStateIcon(statusLook(s), 14) })),
          value: p.status?.id,
          onChoose: (statusId, cx) => statusId !== p.status?.id && this.updateProject(p, { statusId }, "Status", cx),
        }),
      )
      .child(
        pick({
          id: "project-priority-pick",
          lead: PriorityIcon(p.priority, 14),
          label: p.priorityLabel || "No priority",
          accessibilityLabel: "Priority",
          choices: PRIORITY_CHOICES.map((c) => ({ ...c, icon: PriorityIcon(c.id, 14) })),
          value: p.priority,
          onChoose: (priority, cx) => priority !== p.priority && this.updateProject(p, { priority }, "Priority", cx),
        }),
      )
      .child(
        pick({
          id: "project-lead-pick",
          lead: lead ? Avatar(lead, 16) : Icon("user", 13).text_color(t.dim),
          label: lead || "Lead",
          accessibilityLabel: "Lead",
          choices: [
            { id: "none", label: "No lead", icon: Icon("user", 14).text_color(t.dim) },
            ...people.map((u) => ({ id: u.id, label: person(u), icon: Avatar(person(u), 16) })),
          ],
          value: p.lead?.id ?? "none",
          onChoose: (id, cx) => id !== (p.lead?.id ?? "none") && this.updateProject(p, { leadId: id === "none" ? null : id }, "Lead", cx),
        }),
      )
      .child(
        pick({
          id: "project-members-pick",
          lead: Icon("members", 13).text_color(t.muted),
          label: String(members.length),
          accessibilityLabel: members.length ? `Members: ${members.map((m) => person(m)).join(", ")}` : "Members",
          // Each choice adds or removes one person; members first.
          choices: [...people]
            .sort((a, b) => memberIds.has(b.id) - memberIds.has(a.id))
            .map((u) => ({ id: u.id, label: person(u), icon: Avatar(person(u), 16), detail: memberIds.has(u.id) ? "Member · choose to remove" : undefined })),
          value: null,
          onChoose: (id, cx) => {
            const next = new Set(memberIds);
            if (!next.delete(id)) next.add(id);
            this.updateProject(p, { memberIds: [...next] }, "Members", cx);
          },
        }),
      )
      .when(Boolean(dates), (el) => el.child(Chip({ id: "project-dates", lead: Icon("calendar", 13).text_color(t.muted), label: dates, tooltip: "Start → target" })))
      .when(Boolean(health), (el) =>
        el.child(Chip({ id: "project-health", lead: Icon("health", 13).text_color(COLORS[health[1]]), label: health[0], tooltip: "Health" })),
      );
    const page = v_flex()
      .px(18)
      .pt(14)
      .pb(18)
      .gap(16)
      .min_w(0)
      .child(ProjectIcon(p, 40))
      .child(
        v_flex()
          .gap(6)
          .min_w(0)
          .child(Title(p.name, 24))
          .when(Boolean(p.description), (el) =>
            el.child(div().text_size(14.5).text_color(t.muted).whitespace_normal().child(p.description)),
          ),
      )
      .child(chips);
    const links = p.externalLinks?.nodes ?? [];
    if (links.length)
      page.child(
        v_flex()
          .gap(2)
          .child(div().pb(4).text_size(TEXT.small).text_color(t.muted).child("Resources"))
          .children(
            links.map((link) =>
              Row({ id: `project-link-${link.id}`, onClick: (cx) => cx.open_url(link.url) })
                .ml(-8)
                .h(30)
                .gap(8)
                .tooltip(link.url)
                .child(Icon("link", 13).text_color(t.muted))
                .child(div().min_w(0).truncate().font_medium().child(link.label || link.url))
                .child(Icon("external", 11).text_color(t.dim)),
            ),
          ),
      );
    const latest = p.projectUpdates?.nodes?.[0];
    if (latest) page.child(this.updateCard(latest, "Latest update", t));
    const milestones = [...(p.projectMilestones?.nodes ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    if (milestones.length)
      page.child(
        v_flex()
          .gap(2)
          .child(div().pb(4).text_size(TEXT.small).text_color(t.muted).child("Milestones"))
          .children(
            milestones.map((m) =>
              Row({ id: `project-milestone-${m.id}` })
                .ml(-8)
                .h(30)
                .gap(8)
                .child(Icon("milestone", 13).text_color(t.muted))
                .child(div().flex_1().min_w(0).truncate().child(m.name))
                .child(
                  div()
                    .flex_none()
                    .text_size(TEXT.caption)
                    .text_color(t.dim)
                    .child([shortDate(m.targetDate), `${Math.round(m.progress ?? 0)}%`].filter(Boolean).join(" · ")),
                ),
            ),
          ),
      );
    if (p.content && p.content !== p.description) page.child(Markdown(`project-content-${p.id}`, p.content, 14.5));
    return list.child(page);
  },

  projectActivity(list, detail, t) {
    if (!detail || (detail.loading && !detail.data)) return list.child(Busy("Loading project…"));
    if (!detail.data) return list.child(Message(detail.error, true));
    const p = detail.data;
    const updates = p.projectUpdates?.nodes ?? [];
    const page = v_flex().px(12).pt(4).pb(16).gap(10).min_w(0);
    for (const u of updates) page.child(this.updateCard(u, null, t));
    if (!updates.length) page.child(div().px(4).py(8).text_size(TEXT.small).text_color(t.dim).child("No project updates yet."));
    page.child(div().px(4).py(4).text_size(TEXT.caption).text_color(t.dim).child(`Project created ${timeAgo(p.createdAt)}`));
    return list.child(page);
  },

  renderList(root) {
    const t = theme();
    // A favorite project that isn't one of mine opens with no issues of mine.
    if (this.view === "projects" && this.openProject) return this.renderProject(root, t);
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
