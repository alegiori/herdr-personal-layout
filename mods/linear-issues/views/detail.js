// An issue: its title and numbers, its tabs, and the Overview.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme } from "herdr";
import { activityEvents, commentThreads, issueStats, linkedPRs, person, timeAgo, workflowOrder } from "../linear/model.js";
import { agentName } from "../actions/agents.js";
import {
  TEXT,
  codeFont,
  halfTone,
  Avatar,
  Chip,
  GroupHeader,
  Icon,
  IconButton,
  Markdown,
  MenuButton,
  Message,
  PanelHeader,
  PriorityIcon,
  ProjectIcon,
  Row,
  Stat,
  StateDot,
  StateIcon,
  Button,
  Busy,
  TextBox,
  TextField,
  Title,
} from "./ui.js";

const PRIORITIES = [
  { id: 0, label: "No priority" },
  { id: 1, label: "Urgent" },
  { id: 2, label: "High" },
  { id: 3, label: "Medium" },
  { id: 4, label: "Low" },
];
const AGENT_COLORS = { working: "working", blocked: "blocked", done: "done" };

export const detailMethods = {
  // One page, as Linear's mobile app: title, properties, description, sub-issues, then Activity.
  renderDetail(root) {
    const issue = this.issue;
    root.child(this.detailHeader(issue));
    this.messages(root);
    const body = v_flex()
      .id(`issue-detail-${issue.id}`)
      .flex_1()
      .min_w(0)
      .min_h(0)
      .overflow_y_scrollbar();
    body.child(this.about(issue));
    this.overview(body, issue);
    this.subIssues(body, issue);
    this.activity(body, issue);
    root.child(body);
    // A handoff from Actions. Docked below the scroll area: gpui-kit can only scroll a virtual list from code.
    if (this.composer && !this.composer.entry) root.child(this.dockedComposer());
    else root.child(this.commentDock());
    return root;
  },

  // A new issue: team, state, priority, assignee and project as pills, then title and description.
  renderNewIssue(root) {
    const t = theme();
    const form = this.newIssue;
    const team = this.newIssueTeam();
    root.child(
      PanelHeader()
        .gap(6)
        .child(IconButton({ id: "new-issue-back", icon: "chevron-left", label: "Cancel", disabled: this.mutating, onClick: (cx) => this.cancelNewIssue(cx) }).ml(-6))
        .child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).child("New issue")),
    );
    this.messages(root);
    if (!team) return root.child(Busy("Loading teams…"));
    const pick = (options) => this.chooser({ pill: true, width: 220, anchor: "top_left", maxRows: 8, ...options });
    const set = (field, value) => {
      if (this.newIssue) this.newIssue[field] = value;
    };
    const states = workflowOrder(this.teamStates?.get(team.id) ?? []);
    const state = states.find((s) => s.id === form.stateId);
    const people = [
      ...(this.me ? [{ id: this.me.id, label: "Me", icon: Avatar(person(this.me), 16) }] : []),
      { id: "none", label: "Unassigned", icon: Icon("user", 14).text_color(t.dim) },
      ...(this.orgUsers ?? [])
        .filter((u) => u.id !== this.me?.id)
        .map((u) => ({ id: u.id, label: person(u), icon: Avatar(person(u), 16) })),
    ];
    const assignee = people.find((p) => p.id === form.assigneeId);
    const projects = this.myProjects ?? [];
    const project = projects.find((p) => p.id === form.projectId);
    const pills = h_flex()
      .id("new-issue-properties")
      .gap(6)
      .flex_wrap()
      .items_center()
      .child(
        pick({
          id: "new-issue-team",
          lead: Icon("members", 13).text_color(t.muted),
          label: team.key ?? team.name,
          accessibilityLabel: "Team",
          choices: this.teams.map((tm) => ({ id: tm.id, label: tm.name, detail: tm.key })),
          value: team.id,
          // A team's states are its own, so the state goes back to its default.
          onChoose: (id) => {
            set("teamId", id);
            set("stateId", "");
          },
        }),
      )
      .child(
        pick({
          id: "new-issue-state",
          lead: state ? StateIcon(state, 14) : Icon("state", 13).text_color(t.dim),
          label: state?.name ?? "Default state",
          accessibilityLabel: "State",
          choices: [{ id: "", label: "Default state", icon: Icon("state", 13).text_color(t.dim) }, ...states.map((s) => ({ id: s.id, label: s.name, icon: StateIcon(s, 14) }))],
          value: form.stateId,
          onChoose: (id) => set("stateId", id),
        }),
      )
      .child(
        pick({
          id: "new-issue-priority",
          lead: PriorityIcon(form.priority, 14),
          label: PRIORITIES.find((p) => p.id === form.priority)?.label ?? "No priority",
          accessibilityLabel: "Priority",
          choices: PRIORITIES.map((p) => ({ ...p, icon: PriorityIcon(p.id, 14) })),
          value: form.priority,
          onChoose: (id) => set("priority", id),
        }),
      )
      .child(
        pick({
          id: "new-issue-assignee",
          lead: form.assigneeId !== "none" ? assignee?.icon : undefined,
          icon: "user",
          label: form.assigneeId === "none" ? "Assignee" : (assignee?.label ?? "Assignee"),
          accessibilityLabel: "Assignee",
          choices: people,
          value: form.assigneeId,
          onChoose: (id) => set("assigneeId", id),
        }),
      )
      .child(
        pick({
          id: "new-issue-project",
          lead: project ? ProjectIcon(this.projectLook(project.name), 14) : Icon("issue", 13).text_color(t.dim),
          label: project?.name ?? "Project",
          accessibilityLabel: "Project",
          choices: [
            { id: "none", label: "No project", icon: Icon("issue", 13).text_color(t.dim) },
            ...projects.map((p) => ({ id: p.id, label: p.name, icon: ProjectIcon(this.projectLook(p.name), 14) })),
          ],
          value: form.projectId,
          onChoose: (id) => set("projectId", id),
        }),
      );
    const title = this.newIssueTitle.value().trim();
    const page = v_flex()
      .id("new-issue-page")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .px(16)
      .pt(12)
      .pb(16)
      .gap(12)
      .child(pills)
      .child(h_flex().child(TextField({ id: "new-issue-title", state: this.newIssueTitle, height: 36 })))
      .child(TextBox({ id: "new-issue-description", state: this.newIssueBody, label: "Description", height: 180 }))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(Button({ id: "new-issue-cancel", label: "Cancel", disabled: this.mutating, onClick: (cx) => this.cancelNewIssue(cx) }))
          .child(
            Button({
              id: "new-issue-create",
              label: this.mutating ? "Creating…" : "Create issue",
              primary: true,
              disabled: this.mutating || !title,
              onClick: (cx) => this.createIssue(cx),
            }),
          ),
      );
    return root.child(page);
  },

  // The breadcrumb: back, the project, then the issue itself.
  detailHeader(issue) {
    const t = theme();
    const project = issue.project?.name;
    return PanelHeader()
      .gap(6)
      .when(this.showsBack(issue.identifier), (el) => el.child(this.backButton().ml(-6)))
      .when(Boolean(project), (el) =>
        el
          .child(
            h_flex()
              .id("issue-crumb-project")
              .flex_shrink(1)
              .min_w(0)
              .max_w(140)
              .gap(6)
              .items_center()
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .text_color(t.muted)
              .text_size(TEXT.small)
              .tooltip("Open project")
              .on_click((_e, cx) => this.openProjectPage(project, cx))
              .child(ProjectIcon(this.projectLook(project), 15))
              .child(div().min_w(0).truncate().child(project)),
          )
          .child(div().flex_none().text_color(t.dim).child("›")),
      )
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(TEXT.small)
          .text_color(t.foreground)
          .child(`${issue.identifier} ${issue.title}`),
      )
      .child(this.newIssueButton())
      .child(this.refreshButton());
  },

  // The project page, from the breadcrumb or the project pill.
  openProjectPage(name, cx) {
    if (this.mutating) return;
    this.backToList(cx);
    this.view = "projects";
    localStorage.setItem("view", "projects");
    this.openProject = name;
    this.projectTab = "overview";
    this.loadProjectDetail(name, cx);
    cx.notify();
  },

  // What's known of a project's look (colour, icon), from wherever it was read.
  projectLook(name) {
    return this.projectDetails?.get(name)?.data ?? this.projectMeta?.get(name) ?? this.favorites?.projects?.find((p) => p.name === name) ?? { name };
  },

  backButton() {
    return IconButton({
      id: "issue-back",
      icon: "chevron-left",
      label: "Back to issues",
      disabled: this.mutating,
      onClick: (cx) => this.backToList(cx),
    });
  },

  // A branch's only issue has no list to go back to.
  showsBack(identifier) {
    return this.soleBranchIssue()?.identifier !== identifier;
  },

  // Starting work, handing it on and undoing a link: what's done to the issue itself.
  actionsMenu(issue, trigger) {
    const agents = this.agentChoices();
    const choices = [
      ...agents.flatMap((a, i) => [
        { id: `agent:${a.address}`, label: `Send to ${agentName(a)}`, divided: i === 0 },
        ...(this.spawnRun(a)
          ? [{ id: `agent:spawn:${a.address}`, label: `Send to ${agentName(a)} (spawn)` }]
          : []),
      ]),
      ...this.newAgentChoices().map((a, i) => ({
        id: `agent:${a.address}`,
        label: `Send to ${agentName(a)}`,
        divided: i === 0,
      })),
      ...(this.linkedIdentifiers.has(issue.identifier)
        ? [{ id: "unlink", label: "Unlink from this branch", divided: true }]
        : []),
    ];
    if (!choices.length) return div();
    return this.chooser({
      id: "issue-actions",
      accessibilityLabel: "Actions for this issue",
      width: 220,
      trigger: trigger ?? MenuButton({ id: "issue-actions-trigger", label: "Actions" }),
      choices,
      onChoose: (id, cx) => {
        if (id === "unlink") this.unlinkIssue(issue.identifier, cx);
        else this.compose("agent", null, null, cx, { target: id.slice("agent:".length) });
      },
    });
  },

  // Quick actions on the right, then the title and the properties as pills.
  about(issue) {
    const t = theme();
    const copy = (id, icon, label, text, said) =>
      IconButton({
        id,
        icon,
        label,
        onClick: (cx) => {
          cx.write_to_clipboard(text);
          this.notice = said;
          cx.notify();
        },
      });
    return v_flex()
      .id("issue-about")
      .flex_none()
      .px(16)
      .pt(8)
      .pb(4)
      .gap(10)
      .child(
        h_flex()
          .gap(2)
          .justify_end()
          .items_center()
          .child(copy("issue-copy-link", "link", "Copy link", issue.url, "Link copied."))
          .child(copy("issue-copy-id", "copy", "Copy ID", issue.identifier, `${issue.identifier} copied.`))
          .when(Boolean(issue.branchName), (el) =>
            el.child(copy("issue-copy-branch", "checkout", "Copy branch name", issue.branchName, "Branch name copied.")),
          )
          .child(
            IconButton({
              id: "issue-open-linear",
              icon: "external",
              label: "Open in Linear",
              onClick: (cx) => cx.open_url(issue.url),
            }),
          )
          .child(div().w(4))
          .child(this.actionsMenu(issue)),
      )
      .child(Title(issue.title, 22).text_color(t.foreground))
      .child(this.propertyBox(issue));
  },

  // The same numbers on every issue. Each opens where it's explained.
  // What's quickest to change, then how far along it is when there's anything to say.
  summary(issue) {
    const t = theme();
    const box = v_flex().id("issue-stats").px(10).py(4).gap(2).rounded(6).bg(halfTone(t.raised));
    box.child(this.propertyLine(issue));
    const stats = issueStats(issue);
    if (!stats.length) return box;
    const COLORS = { danger: t.ansi1, waiting: t.ansi3, good: t.ansi2, none: t.muted };
    const line = h_flex().min_h(24).gap(8).flex_wrap().items_center();
    stats.forEach((stat, i) => {
      if (i) line.child(div().text_color(t.dim).child("·"));
      line.child(
        Stat({
          id: `issue-stat-${stat.key}`,
          value: stat.value,
          label: stat.label,
          color: COLORS[stat.tone],
          detail: stat.detail,
        }),
      );
    });
    return box.child(line);
  },

  // State, priority and assignee as pills, each writing on choice; then project,
  // milestone, labels and related issues.
  propertyBox(issue) {
    const t = theme();
    const extras = this.issueExtras?.get(issue.id);
    const pick = (options) => this.chooser({ pill: true, width: 200, ...options });
    const states = workflowOrder(issue.team?.states ?? []).map((s) => ({
      id: s.id,
      label: s.name,
      icon: StateIcon(s, 14),
    }));
    const members = [
      ...(this.me ? [{ id: this.me.id, label: "Me", icon: Avatar(person(this.me), 16) }] : []),
      { id: "none", label: "Unassigned", icon: Icon("user", 14).text_color(t.dim) },
      ...(issue.team?.members ?? [])
        .filter((m) => m.active !== false && m.id !== this.me?.id)
        .map((m) => ({ id: m.id, label: person(m), icon: Avatar(person(m), 16) })),
    ];
    const name = person(issue.assignee);
    const labels = (issue.labels?.nodes ?? issue.labels ?? []).map((l) => l.name);
    const related = [
      ...(extras?.relations?.nodes ?? []).map((r) => ({ issue: r.relatedIssue, kind: r.type === "blocks" ? "Blocking" : r.type })),
      ...(extras?.inverseRelations?.nodes ?? []).map((r) => ({ issue: r.issue, kind: r.type === "blocks" ? "Blocked by" : r.type })),
    ].filter((r) => r.issue);
    return h_flex()
      .id("issue-properties")
      .gap(6)
      .flex_wrap()
      .items_center()
      .child(
        pick({
          id: "issue-state-pick",
          lead: StateIcon(issue.state, 14),
          label: issue.state?.name ?? "None",
          accessibilityLabel: "State",
          anchor: "top_left",
          choices: states,
          value: issue.state?.id,
          triggerFocus: this.statePick,
          onChoose: (stateId, cx) => this.update({ stateId }, "State", cx),
        }),
      )
      .child(
        pick({
          id: "issue-priority-pick",
          lead: PriorityIcon(issue.priority, 14),
          label: issue.priorityLabel || "No priority",
          accessibilityLabel: "Priority",
          anchor: "top_left",
          choices: PRIORITIES.map((p) => ({ ...p, icon: PriorityIcon(p.id, 14) })),
          value: issue.priority,
          triggerFocus: this.priorityPick,
          onChoose: (priority, cx) => this.update({ priority }, "Priority", cx),
        }),
      )
      .child(
        pick({
          id: "issue-assignee-pick",
          lead: name ? Avatar(name, 16) : undefined,
          icon: "user",
          label: name || "Assignee",
          accessibilityLabel: "Assignee",
          anchor: "top_left",
          choices: members,
          value: issue.assignee?.id ?? "none",
          triggerFocus: this.assigneePick,
          onChoose: (id, cx) =>
            this.update(id === "none" ? { unassign: true } : { assignee: id }, "Assignee", cx),
        }),
      )
      .child(
        Chip({
          id: "issue-project",
          lead: issue.project
            ? ProjectIcon(this.projectLook(issue.project.name), 14)
            : Icon("issue", 13).text_color(t.dim),
          label: issue.project?.name ?? "Project",
          dim: !issue.project,
          tooltip: issue.project ? "Open project" : "No project",
          onClick: issue.project ? (cx) => this.openProjectPage(issue.project.name, cx) : null,
        }),
      )
      .when(Boolean(extras?.projectMilestone), (el) =>
        el.child(
          Chip({
            id: "issue-milestone",
            lead: Icon("milestone", 13).text_color(t.muted),
            label: extras.projectMilestone.name,
            tooltip: "Milestone",
          }),
        ),
      )
      .child(
        Chip({
          id: "issue-labels",
          lead: Icon("label", 13).text_color(t.dim),
          label: labels.length ? labels.join(", ") : "Labels",
          dim: !labels.length,
          tooltip: "Labels",
        }),
      )
      .when(related.length > 0, (el) =>
        el.child(
          this.chooser({
            id: "issue-related",
            accessibilityLabel: "Related issues",
            anchor: "top_left",
            width: 260,
            trigger: Chip({
              id: "issue-related-trigger",
              lead: Icon("related", 13).text_color(t.muted),
              label: `${related.length} related`,
            }),
            choices: related.map((r) => ({
              id: r.issue.identifier,
              label: `${r.issue.identifier} ${r.issue.title}`,
              detail: r.kind,
            })),
            onChoose: (identifier, cx) => this.openRelated({ identifier }, cx),
          }),
        ),
      );
  },

  // A collapsible part of the Overview; the first has no rule above it.
  group(body, { key, label, count, action }, fill) {
    const open = !this.closedGroups.has(key);
    body.child(
      GroupHeader({
        id: `issue-group-${key}`,
        label,
        count,
        action,
        collapsed: !open,
        divided: this.groupsDrawn++ > 0,
        onClick: (cx) => this.toggleGroup(key, cx),
      }),
    );
    if (open) fill(body);
  },

  overview(body, issue) {
    this.groupsDrawn = 0;
    if (this.editingDescription === issue.id) {
      body.child(
        v_flex()
          .px(16)
          .pt(12)
          .pb(10)
          .gap(8)
          .child(TextBox({ id: "issue-description-editor", state: this.descriptionEditor, label: "Description", height: 280 }))
          .child(
            h_flex()
              .gap(8)
              .justify_end()
              .child(Button({ id: "issue-description-cancel", label: "Cancel", disabled: this.mutating, onClick: (cx) => this.cancelDescriptionEdit(cx) }))
              .child(Button({ id: "issue-description-save", label: "Save", primary: true, disabled: this.mutating, onClick: (cx) => this.saveDescription(cx) })),
          ),
      );
      return;
    }
    const t = theme();
    body.child(
      v_flex()
        .px(16)
        .pt(14)
        .pb(6)
        .min_w(0)
        .gap(10)
        .child(
          issue.description
            ? Markdown(`issue-description-${issue.id}`, issue.description, 14.5)
            : div().text_size(14.5).text_color(t.dim).child("Add description…"),
        )
        .child(
          h_flex()
            .ml(-6)
            .child(
              IconButton({
                id: "issue-description-edit",
                icon: "pencil",
                label: "Edit description",
                onClick: (cx) => this.startDescriptionEdit(cx),
              }),
            ),
        ),
    );
  },

  // Sub-issues as rows: state, title, number. Each opens its issue.
  subIssues(body, issue) {
    const t = theme();
    const children = issue.children ?? [];
    if (!children.length) return;
    const done = children.filter((c) => ["completed", "canceled"].includes(c.state?.type)).length;
    body.child(
      v_flex()
        .id("issue-sub-issues")
        .px(10)
        .pb(8)
        .child(
          h_flex()
            .h(28)
            .px(6)
            .gap(8)
            .items_center()
            .text_size(TEXT.small)
            .text_color(t.muted)
            .child(div().font_medium().child("Sub-issues"))
            .child(div().text_color(t.dim).child(`${done}/${children.length}`)),
        )
        .children(
          children.map((child) =>
            Row({ id: `issue-child-${child.id}`, onClick: (cx) => this.openRelated(child, cx) })
              .h(32)
              .gap(8)
              .child(StateIcon(child.state, 14))
              .child(div().flex_1().min_w(0).truncate().child(child.title))
              .child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).child(child.identifier)),
          ),
        ),
    );
  },

  // History and comments on one line of time, oldest first, as Linear's Activity.
  activity(body, issue) {
    const t = theme();
    const events = activityEvents(issue, this.issueExtras?.get(issue.id)).map((e) => ({ ...e, type: "event" }));
    const threads = commentThreads(issue).map((thread) => ({ type: "thread", at: thread[0].createdAt, thread }));
    const entries = [...events, ...threads].sort((a, b) => new Date(a.at) - new Date(b.at));
    const ICONS = {
      title: () => Icon("pencil", 13).text_color(t.dim),
      blocked: () => Icon("blocked", 14).text_color(t.ansi1),
      unblocked: () => Icon("blocked", 14).text_color(t.dim),
      other: () => div().size(6).rounded(3).bg(t.dim),
    };
    const line = (e) =>
      h_flex()
        .id(`issue-activity-${e.id}`)
        .gap(10)
        .items_start()
        .child(
          div()
            .w(18)
            .h(18)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .child(
              e.kind === "created" ? Avatar(e.actor, 16) : e.kind === "state" ? StateIcon(e.state, 14) : ICONS[e.kind](),
            ),
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .pt(1)
            .text_size(TEXT.small)
            .text_color(t.muted)
            .whitespace_normal()
            .child(`${e.actor ? `${e.actor} ` : ""}${e.text} · ${timeAgo(e.at)}`),
        );
    const card = ({ thread }) => {
      const [root] = thread;
      const block = v_flex()
        .id(`comment-${root.id}`)
        .flex_none()
        .min_w(0)
        .p(10)
        .gap(10)
        .rounded(10)
        .border_1()
        .border_color(t.border)
        .bg(halfTone(t.raised))
        .children(thread.map((c, n) => this.commentBlock(c, n > 0, t)))
        .child(this.threadActions(root, thread));
      if (this.composer?.entry === root.id) block.child(this.composerView());
      return block;
    };
    body.child(
      v_flex()
        .id("issue-activity")
        .mt(8)
        .px(16)
        .pt(14)
        .pb(16)
        .gap(14)
        .border_t(1)
        .border_color(t.border)
        .child(
          h_flex()
            .items_center()
            .child(div().flex_1().text_size(15).font_semibold().child("Activity"))
            .when(Boolean(this.me), (el) => el.child(Avatar(person(this.me), 20))),
        )
        .children(entries.map((e) => (e.type === "thread" ? card(e) : line(e)))),
    );
  },

  // Always under the page, so a comment takes no scrolling.
  commentDock() {
    const t = theme();
    const posting = this.mutating && !this.composer;
    const writing = Boolean(this.newComment.value().trim());
    return v_flex()
      .id("issue-new-comment")
      .flex_none()
      .px(10)
      .py(10)
      .gap(8)
      .border_t(1)
      .border_color(t.border)
      .child(TextBox({ id: "issue-comment-input", state: this.newComment, label: "New comment", height: writing ? 88 : 38 }))
      .when(writing, (el) =>
        el.child(
          h_flex()
            .justify_end()
            .child(
              Button({
                id: "issue-add-comment",
                label: posting ? "Sending…" : "Comment",
                primary: true,
                disabled: this.mutating,
                onClick: (cx) => this.postComment(cx),
              }),
            ),
        ),
      );
  },

  openRelated(related, cx) {
    this.opening = { identifier: related.identifier };
    this.issue = null;
    this.openIssue(related.identifier, cx);
    cx.notify();
  },

  agentRows(body) {
    const t = theme();
    const list = this.issueAgents();
    if (!list.length) return;
    this.group(body, { key: "agents", label: "Agents", count: list.length }, (into) => {
      for (const agent of list)
        into.child(
          Row({ id: `issue-agent-${agent.address}`, onClick: () => this.focusAgent(agent) })
            .tooltip("Go to this agent")
            .child(
              div()
                .size(8)
                .flex_none()
                .mx(3)
                .rounded(4)
                .bg(t[AGENT_COLORS[agent.status] ?? "dim"]),
            )
            .child(div().flex_1().min_w(0).truncate().child(agentName(agent)))
            .child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).child(agent.status)),
        );
    });
  },

  // State, priority and assignee write as soon as they're chosen.
  // What can't be changed here, for reading.
  propertyRows(body, issue) {
    const t = theme();
    const row = (id, label, value) =>
      value &&
      Row({ id: `issue-prop-${id}` })
        .child(div().flex_1().min_w(0).text_size(TEXT.small).text_color(t.dim).child(label))
        .child(div().min_w(0).truncate().text_size(TEXT.small).text_color(t.muted).child(value));
    const labels = (issue.labels ?? []).map((l) => l.name).join(", ");
    const rows = [
      row("labels", "Labels", labels),
      row("project", "Project", issue.project?.name),
      row(
        "cycle",
        "Cycle",
        issue.cycle?.name || (issue.cycle?.number && `Cycle ${issue.cycle.number}`),
      ),
      row("estimate", "Estimate", issue.estimate ? String(issue.estimate) : ""),
    ].filter(Boolean);
    if (!rows.length) return;
    this.group(body, { key: "properties", label: "Properties" }, (into) => into.children(rows));
  },

  linkRows(body, issue) {
    const t = theme();
    const links = issue.attachments ?? [];
    if (!links.length) return;
    const prs = new Map(linkedPRs(issue).map((pr) => [pr.id, pr]));
    this.group(body, { key: "links", label: "Links", count: links.length }, (into) => {
      for (const link of links) {
        const pr = prs.get(link.id);
        const COLORS = { danger: t.ansi1, waiting: t.ansi3, good: t.ansi2, none: t.dim };
        into.child(
          Row({ id: `issue-link-${link.id}`, onClick: (cx) => cx.open_url(link.url) })
            .tooltip(link.url)
            .child(Icon("link", 13).text_color(t.muted))
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .child(link.title || link.url),
            )
            .when(Boolean(pr), (el) =>
              el.child(
                div()
                  .flex_none()
                  .text_size(TEXT.caption)
                  .text_color(COLORS[pr.tone])
                  .child(pr.label),
              ),
            ),
        );
      }
    });
  },

  childRows(body, issue) {
    const t = theme();
    const children = issue.children ?? [];
    if (!children.length) return;
    this.group(body, { key: "children", label: "Sub-issues", count: children.length }, (into) => {
      for (const child of children)
        into.child(
          Row({ id: `issue-child-${child.id}`, onClick: (cx) => this.openRelated(child, cx) })
            .child(StateDot(child.state?.color, 8))
            .child(div().flex_1().min_w(0).truncate().child(child.title))
            .child(
              div()
                .flex_none()
                .text_size(TEXT.caption)
                .text_color(t.dim)
                .font_family(codeFont())
                .child(child.identifier),
            ),
        );
    });
  },
};
