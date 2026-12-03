// My issues' display options, as Linear's: grouping, sub-grouping, ordering, which
// finished issues and sub-issues show, and which properties each row carries.
import { div } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { theme } from "herdr";
import { stateGroups } from "../linear/model.js";
import { TEXT, Icon, PriorityIcon, ProjectIcon, StateIcon } from "./ui.js";

const GROUPINGS = [
  { id: "none", label: "No grouping" },
  { id: "focus", label: "Focus" },
  { id: "status", label: "Status" },
  { id: "project", label: "Project" },
  { id: "priority", label: "Priority" },
  { id: "cycle", label: "Cycle" },
  { id: "label", label: "Label" },
  { id: "team", label: "Team" },
];
const ORDERINGS = [
  { id: "priority", label: "Priority" },
  { id: "status", label: "Status" },
  { id: "updated", label: "Last updated" },
  { id: "created", label: "Last created" },
  { id: "title", label: "Title" },
];
const COMPLETED = [
  { id: "all", label: "All" },
  { id: "day", label: "Past day" },
  { id: "week", label: "Past week" },
  { id: "month", label: "Past month" },
  { id: "none", label: "None" },
];
const COMPLETED_MS = { day: 864e5, week: 7 * 864e5, month: 30 * 864e5 };
const NESTING = [
  { id: "matching", label: "Show matching" },
  { id: "off", label: "Don't nest" },
];
export const PROPERTIES = [
  { id: "id", label: "ID" },
  { id: "status", label: "Status" },
  { id: "assignee", label: "Assignee" },
  { id: "priority", label: "Priority" },
  { id: "project", label: "Project" },
  { id: "cycle", label: "Cycle" },
  { id: "labels", label: "Labels" },
  { id: "created", label: "Created" },
  { id: "updated", label: "Updated" },
];
const PROJECT_ORDERINGS = [
  { id: "alphabetical", label: "Alphabetical" },
  { id: "status", label: "Status" },
  { id: "custom", label: "Custom" },
];
const PROJECT_STATUS_ORDER = ["started", "planned", "backlog", "paused", "completed", "canceled"];
const DEFAULTS = {
  grouping: "focus",
  subGrouping: "none",
  ordering: "priority",
  completedByRecency: true,
  completed: "all",
  subIssues: true,
  nesting: "matching",
  properties: ["status", "assignee", "priority"],
  projectOrdering: "alphabetical",
  projectOrder: [], // project names, for custom ordering
};
const FINISHED = ["completed", "canceled", "duplicate"];
// Urgent first, no priority last, as Linear orders them.
const priorityRank = (p) => (p ? p : 5);
const STATE_RANK = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"];
const time = (iso) => (iso ? new Date(iso).getTime() : 0);

// One group's key, name, icon and place in the list, for each grouping.
function groupsOf(issue, grouping, t, look) {
  switch (grouping) {
    case "project":
      return [issue.project ? { key: issue.project.name, label: issue.project.name, icon: ProjectIcon(look(issue.project.name), 14) } : { key: "~", label: "No project" }];
    case "priority":
      return [{ key: String(priorityRank(issue.priority)), label: issue.priorityLabel || "No priority", icon: PriorityIcon(issue.priority, 14) }];
    case "cycle": {
      const c = issue.cycle;
      return [c ? { key: String(c.number ?? c.name), label: c.name || `Cycle ${c.number}`, sort: c.number } : { key: "~", label: "No cycle", sort: Infinity }];
    }
    case "label": {
      const labels = issue.labels?.nodes ?? issue.labels ?? [];
      if (!labels.length) return [{ key: "~", label: "No label" }];
      return labels.map((l) => ({ key: l.name, label: l.name, icon: Icon("label", 13).text_color(l.color ?? t.dim) }));
    }
    case "team":
      return [issue.team ? { key: issue.team.name ?? issue.team.key, label: issue.team.name ?? issue.team.key } : { key: "~", label: "No team" }];
    default:
      return [{ key: "", label: "" }];
  }
}

// Linear's Focus: what needs you first. Urgent, then what holds others up, then the
// rest of the active work, the backlog and what's finished.
const FOCUS = [
  { key: "urgent", label: "Urgent" },
  { key: "blocking", label: "Blocking issues" },
  { key: "active", label: "Other active" },
  { key: "backlog", label: "Backlog", type: "backlog" },
  { key: "completed", label: "Completed", type: "completed" },
  { key: "canceled", label: "Canceled", type: "canceled" },
];
function focusOf(issue) {
  const type = issue.state?.type;
  if (type === "completed") return "completed";
  if (["canceled", "duplicate"].includes(type)) return "canceled";
  if (type === "backlog") return "backlog";
  if (issue.priority === 1) return "urgent";
  // As Linear, a block ends once the blocked issue is finished.
  const blocks = (issue.relations?.nodes ?? []).some(
    (r) => r.type === "blocks" && !FINISHED.includes(r.relatedIssue?.state?.type),
  );
  return blocks ? "blocking" : "active";
}
function focusGroups(items, t) {
  const icons = {
    urgent: () => PriorityIcon(1, 14),
    blocking: () => Icon("blocking", 14).text_color(t.ansi1),
    backlog: () => StateIcon({ type: "backlog", color: t.dim }, 14),
    completed: () => StateIcon({ type: "completed", color: t.accent }, 14),
    canceled: () => StateIcon({ type: "canceled", color: t.dim }, 14),
  };
  return FOCUS.map((f) => ({
    key: f.key,
    label: f.label,
    icon: icons[f.key]?.(),
    // A state type, so finished and backlog groups start shut as in Status.
    state: f.type ? { type: f.type } : null,
    items: items.filter((issue) => focusOf(issue) === f.key),
  })).filter((g) => g.items.length);
}

// Items into ordered groups: { key, label, icon, state, items }.
function grouped(items, grouping, t, look) {
  if (grouping === "focus") return focusGroups(items, t);
  if (grouping === "status") return stateGroups(items).map((g) => ({ key: g.name, label: g.name, icon: StateIcon(g.state, 14), state: g.state, items: g.items }));
  const groups = new Map();
  for (const issue of items)
    for (const g of groupsOf(issue, grouping, t, look)) {
      if (!groups.has(g.key)) groups.set(g.key, { ...g, items: [] });
      groups.get(g.key).items.push(issue);
    }
  const order = (a, b) =>
    grouping === "priority"
      ? Number(a.key) - Number(b.key)
      : grouping === "cycle"
        ? a.sort - b.sort
        : (a.key === "~") - (b.key === "~") || a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
  return [...groups.values()].sort(order);
}

export const displayMethods = {
  displayOptions() {
    if (!this.display) {
      let saved = {};
      try {
        saved = JSON.parse(localStorage.getItem("display-options") ?? "{}");
      } catch {
        // Defaults then.
      }
      this.display = { ...DEFAULTS, ...saved };
    }
    return this.display;
  },

  setDisplay(change, cx) {
    this.display = { ...this.displayOptions(), ...change };
    localStorage.setItem("display-options", JSON.stringify(this.display));
    cx?.notify();
  },

  // The sliders button and its panel. The panel stays open while one of its own menus is.
  displayButton() {
    const t = theme();
    const open = Boolean(this.displayOpen);
    return Popover.new("issue-display")
      .accessibility_label("Display options")
      .open(open)
      .anchor("top_right")
      .on_open_change((value, cx) => {
        if (!value && this.openMenu?.startsWith("display-")) return;
        this.displayOpen = value;
        cx.notify();
      })
      .trigger(
        div()
          .id("issue-display-trigger")
          .size(32)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(open ? t.selected : t.input)
          .text_color(open ? t.foreground : t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Display options")
          .child(Icon("sliders", 15)),
      )
      .when(open, (el) => el.content(this.view === "projects" ? this.projectDisplayPanel(t) : this.displayPanel(t)));
  },

  displayPanel(t) {
    const d = this.displayOptions();
    const line = (label, control, muted = false) =>
      h_flex()
        .h(34)
        .gap(8)
        .items_center()
        .child(div().flex_1().min_w(0).truncate().text_color(muted ? t.dim : t.muted).child(label))
        .child(control);
    const pick = (id, choices, value, onChoose, disabled = false) =>
      disabled
        ? div().h(28).px(9).flex().items_center().rounded(8).text_size(TEXT.small).text_color(t.dim).border_1().border_color(t.border).child(choices.find((c) => c.id === value)?.label ?? "")
        : this.chooser({
            id: `display-${id}`,
            small: true,
            label: choices.find((c) => c.id === value)?.label ?? "",
            accessibilityLabel: id,
            anchor: "top_right",
            width: 170,
            maxRows: 9,
            choices,
            value,
            onChoose: (choice, cx) => this.setDisplay(onChoose(choice), cx),
          });
    const toggle = (id, on, onFlip) =>
      div()
        .id(`display-${id}`)
        .w(32)
        .h(18)
        .flex_none()
        .p(2)
        .flex()
        .items_center()
        .when(on, (el) => el.justify_end())
        .rounded(9)
        .bg(on ? t.accent : t.border)
        .cursor_pointer()
        .role("switch")
        .aria_selected(on)
        .on_click((_e, cx) => this.setDisplay(onFlip(!on), cx))
        .child(div().size(14).rounded(7).bg(on ? t.accent_foreground : t.muted));
    const section = () => v_flex().px(14).py(8).gap(2);
    const shown = new Set(d.properties);
    // Ordering by status says nothing new inside status groups.
    const orderings = ORDERINGS.map((o) => ({ ...o, disabled: o.id === "status" && d.grouping === "status" }));
    return v_flex()
      .id("issue-display-panel")
      .w(320)
      .rounded(12)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .text_size(TEXT.body)
      .text_color(t.foreground)
      .child(
        section()
          .pt(10)
          .child(line("Grouping", pick("grouping", GROUPINGS, d.grouping, (id) => ({ grouping: id, subGrouping: id === d.subGrouping ? "none" : d.subGrouping, ordering: id === "status" && d.ordering === "status" ? "priority" : d.ordering }))))
          .child(
            line(
              "Sub-grouping",
              pick("sub-grouping", GROUPINGS.map((g) => ({ ...g, disabled: g.id !== "none" && g.id === d.grouping })), d.subGrouping, (id) => ({ subGrouping: id })),
            ),
          )
          .child(line("Ordering", pick("ordering", orderings, d.ordering, (id) => ({ ordering: id }))))
          .child(line("Order completed by recency", toggle("recency", d.completedByRecency, (on) => ({ completedByRecency: on })))),
      )
      .child(
        section()
          .border_t(1)
          .border_color(t.border)
          .child(line("Completed issues", pick("completed", COMPLETED, d.completed, (id) => ({ completed: id }))))
          .child(line("Show sub-issues", toggle("sub-issues", d.subIssues, (on) => ({ subIssues: on })))),
      )
      .child(
        section()
          .pb(12)
          .border_t(1)
          .border_color(t.border)
          .child(div().h(30).flex().items_center().font_medium().child("List options"))
          .child(line("Nested sub-issues", pick("nesting", NESTING, d.nesting, (id) => ({ nesting: id }), !d.subIssues), !d.subIssues))
          .child(div().h(30).flex().items_center().text_color(t.muted).child("Display properties"))
          .child(
            h_flex()
              .gap(6)
              .flex_wrap()
              .children(
                PROPERTIES.map((p) =>
                  div()
                    .id(`display-property-${p.id}`)
                    .h(28)
                    .px(11)
                    .flex()
                    .items_center()
                    .rounded(14)
                    .border_1()
                    .border_color(t.border)
                    .bg(shown.has(p.id) ? t.raised : t.popover)
                    .text_size(TEXT.small)
                    .font_medium()
                    .text_color(shown.has(p.id) ? t.foreground : t.dim)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => {
                      const next = new Set(shown);
                      if (!next.delete(p.id)) next.add(p.id);
                      this.setDisplay({ properties: PROPERTIES.map((q) => q.id).filter((id) => next.has(id)) }, cx);
                    })
                    .child(p.label),
                ),
              ),
          ),
      );
  },

  // The Projects list's options: only how it's ordered.
  projectDisplayPanel(t) {
    const d = this.displayOptions();
    return v_flex()
      .id("issue-display-panel")
      .w(280)
      .px(14)
      .py(10)
      .gap(4)
      .rounded(12)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .text_size(TEXT.body)
      .text_color(t.foreground)
      .child(
        h_flex()
          .h(34)
          .gap(8)
          .items_center()
          .child(div().flex_1().text_color(t.muted).child("Ordering"))
          .child(
            this.chooser({
              id: "display-project-ordering",
              small: true,
              label: PROJECT_ORDERINGS.find((o) => o.id === d.projectOrdering)?.label ?? "",
              accessibilityLabel: "Ordering",
              anchor: "top_right",
              width: 170,
              choices: PROJECT_ORDERINGS,
              value: d.projectOrdering,
              onChoose: (id, cx) => this.setDisplay({ projectOrdering: id }, cx),
            }),
          ),
      )
      .when(d.projectOrdering === "custom", (el) =>
        el.child(div().text_size(TEXT.small).text_color(t.dim).whitespace_normal().child("Drag a project by its handle to move it.")),
      );
  },

  // Projects (name groups) in the chosen order. Custom keeps the saved order, new ones last A to Z.
  orderedProjects(groups) {
    const d = this.displayOptions();
    const name = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    const sorted = [...groups].sort(name);
    if (d.projectOrdering === "status") {
      const rank = (g) => {
        const i = PROJECT_STATUS_ORDER.indexOf(this.projectMeta?.get(g.name)?.state);
        return i < 0 ? PROJECT_STATUS_ORDER.length : i;
      };
      return sorted.sort((a, b) => rank(a) - rank(b) || name(a, b));
    }
    if (d.projectOrdering === "custom") {
      const at = (g) => {
        const i = d.projectOrder.indexOf(g.name);
        return i < 0 ? Infinity : i;
      };
      return sorted.sort((a, b) => at(a) - at(b));
    }
    return sorted;
  },

  // A project row with a grip. Pressing the grip starts a drag; while one is on, the row
  // under the pointer shows a line where the project will land.
  draggableProject(group, t) {
    const drag = this.projectDrag;
    const target = drag?.target?.name === group.name && drag.name !== group.name ? drag.target : null;
    const line = (on) => div().h(2).mx(6).flex_none().rounded(1).bg(on ? t.accent : "#00000000");
    const handle = div()
      .id(`project-grip-${group.name}`)
      .w(14)
      .h(24)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .text_color(t.dim)
      .cursor_grab()
      .hover((s) => s.text_color(t.foreground))
      .tooltip("Drag to reorder")
      .on_mouse_down("left", (_e, cx) => {
        // The press is the grip's alone, so the row doesn't open on release.
        cx.stop_propagation();
        this.projectDrag = { name: group.name, target: null };
        cx.notify();
      })
      .child(Icon("grip", 12));
    return v_flex()
      .id(`project-drag-${group.name}`)
      .flex_none()
      .when(drag?.name === group.name, (el) => el.opacity(0.45))
      .on_mouse_move((e, cx) => {
        if (!this.projectDrag) return;
        const after = e.local_position.y > 19;
        const now = this.projectDrag.target;
        if (now?.name === group.name && now.after === after) return;
        this.projectDrag.target = { name: group.name, after };
        cx.notify();
      })
      .child(line(Boolean(target) && !target.after))
      .child(this.projectRow(group, t, handle))
      .child(line(Boolean(target?.after)));
  },

  // Follows the pointer anywhere in the window, so a drag ends wherever it's released.
  projectDropZone(list, projects) {
    list
      .on_window_mouse_move((e, cx) => {
        // Released outside the window: no release comes, so the next move ends it.
        if (this.projectDrag && e.pressed_button !== "left") {
          this.projectDrag = null;
          cx.notify();
        }
      })
      .on_window_mouse_up("left", (_e, cx) => {
        const drag = this.projectDrag;
        if (!drag) return;
        this.projectDrag = null;
        if (drag.target && drag.target.name !== drag.name) {
          const order = projects.map((g) => g.name).filter((n) => n !== drag.name);
          const at = order.indexOf(drag.target.name) + (drag.target.after ? 1 : 0);
          order.splice(at, 0, drag.name);
          this.setDisplay({ projectOrder: order });
        }
        cx.notify();
      });
  },

  // Which issues the options leave in, in the chosen order.
  displayedItems(items) {
    const d = this.displayOptions();
    const now = Date.now();
    const finished = (issue) => FINISHED.includes(issue.state?.type);
    const finishedAt = (issue) => time(issue.completedAt ?? issue.canceledAt ?? issue.updatedAt);
    const kept = items.filter((issue) => {
      if (!d.subIssues && issue.parent) return false;
      if (!finished(issue) || d.completed === "all") return true;
      if (d.completed === "none") return false;
      return now - finishedAt(issue) <= COMPLETED_MS[d.completed];
    });
    const by = {
      priority: (a, b) => priorityRank(a.priority) - priorityRank(b.priority),
      status: (a, b) => STATE_RANK.indexOf(a.state?.type) - STATE_RANK.indexOf(b.state?.type),
      updated: (a, b) => time(b.updatedAt) - time(a.updatedAt),
      created: (a, b) => time(b.createdAt) - time(a.createdAt),
      title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
    }[d.ordering];
    return kept.sort((a, b) => {
      // Finished issues last, newest first, when asked.
      if (d.completedByRecency && (finished(a) || finished(b)))
        return finished(a) - finished(b) || finishedAt(b) - finishedAt(a);
      return by(a, b);
    });
  },

  // My issues by the chosen grouping and sub-grouping, each group open or shut.
  displaySections(list, items, t) {
    const d = this.displayOptions();
    const shown = new Set(d.properties);
    const nest = d.subIssues && d.nesting === "matching";
    const rows = (into, issues) => {
      const ids = new Set(issues.map((issue) => issue.id));
      const draw = (issue, depth) => {
        into.child(this.projectIssueRow(issue, depth, t, shown));
        if (!nest) return;
        const children = issues.filter((c) => c.parent?.id === issue.id);
        children.sort((a, b) => (a.subIssueSortOrder ?? 0) - (b.subIssueSortOrder ?? 0));
        for (const child of children) draw(child, depth + 1);
      };
      for (const issue of issues) if (!nest || !ids.has(issue.parent?.id)) draw(issue, 0);
    };
    const sub = (group, prefix) => {
      if (d.subGrouping === "none") return rows(list, group.items);
      for (const s of grouped(group.items, d.subGrouping, t, (name) => this.projectLook(name))) {
        const key = `${prefix}:${s.key}`;
        const open = !this.closedGroups.has(key);
        list.child(
          h_flex()
            .id(`issue-subgroup-${key}`)
            .h(28)
            .flex_none()
            .mx(6)
            .mt(4)
            .px(10)
            .gap(7)
            .items_center()
            .text_size(TEXT.caption)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((st) => st.text_color(t.foreground))
            .on_click((_e, cx) => this.toggleGroup(key, cx))
            .child(Icon(open ? "chevron-down" : "chevron-right", 10).text_color(t.dim))
            .when(Boolean(s.icon), (el) => el.child(s.icon))
            .child(div().font_medium().child(s.label))
            .child(div().text_color(t.dim).child(String(s.items.length))),
        );
        if (open) rows(list, s.items);
      }
    };
    if (d.grouping === "none") return sub({ items }, "my-sub");
    const CLOSED_BY_DEFAULT = ["backlog", "completed", "canceled", "duplicate"];
    grouped(items, d.grouping, t, (name) => this.projectLook(name)).forEach((group, i) => {
      // Status and Focus shut finished and backlog groups by default; a key there means "not as by default".
      const key = `my-${d.grouping}:${group.key}`;
      const shutByDefault = ["status", "focus"].includes(d.grouping) && CLOSED_BY_DEFAULT.includes(group.state?.type);
      const open = shutByDefault === this.closedGroups.has(key);
      list.child(this.sectionHeader({ id: `issue-group-${key}`, key, open, icon: group.icon, label: group.label, count: String(group.items.length), first: i === 0 }, t));
      if (open) sub(group, key);
    });
  },
};
