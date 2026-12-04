// One task, as the Tasks app opens it: its list (to move it), title, details, date and
// subtasks, with "Mark completed" at the bottom. Edits save shortly after typing stops, and
// at once on leaving. A subtask opens the same way; the back arrow returns to its parent.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState, CalendarState } from "gpui-base";
import { theme } from "herdr";
import { Icon, material, MONTHS, WEEKDAYS, dueOf, dueDay, dueValue, byPosition, isDone } from "./look.js";

const SAVE_DELAY_MS = 700;
const DAY_MS = 86400000;

// "YYYY-MM-DD" for today plus some days, in local time.
function dayFromToday(days) {
  const d = new Date(Date.now() + days * DAY_MS);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const detailMethods = {
  initDetail(cx) {
    this.detail = null; // { listId, taskId }
    this.detailBack = []; // the parents a subtask was opened from
    this.titleField = InputState.new({ placeholder: "Enter title" });
    this.titleField.on("change", (_e, cx) => this.edited(cx));
    this.notesField = TextareaState.new({ placeholder: "Add details", rows: 1 });
    this.notesField.set_auto_grow(1, 20);
    this.notesField.on("change", (_e, cx) => this.edited(cx));
    this.subtaskField = InputState.new({ placeholder: "Enter title" });
    this.subtaskField.on("submit", (_e, cx) => this.addSubtask(cx));
    this.calendar = CalendarState.new();
    this.calendar.on("change", (date, cx) => {
      if (typeof date === "string") this.setDue(date, cx);
    });
  },

  // The open task and its list, or null once it's gone (deleted, or moved elsewhere).
  openedTask() {
    if (!this.detail) return null;
    const list = this.lists.find((l) => l.id === this.detail.listId);
    const task = list?.tasks.find((x) => x.id === this.detail.taskId);
    return task ? { list, task } : null;
  },

  openTask(listId, taskId, cx, fromParent = false) {
    this.saveNow(cx);
    if (fromParent && this.detail) this.detailBack.push(this.detail);
    else if (!fromParent) this.detailBack = [];
    this.detail = { listId, taskId };
    this.pickingList = false;
    this.pickingDate = false;
    this.addingSubtask = false;
    const { task } = this.openedTask() ?? {};
    this.loadingFields = true;
    this.titleField.set_value(task?.title ?? "");
    this.notesField.set_value(task?.notes ?? "");
    this.loadingFields = false;
    cx.notify();
  },

  closeTask(cx) {
    this.saveNow(cx);
    this.detail = this.detailBack.pop() ?? null;
    if (this.detail) {
      const back = this.detail;
      this.detail = null;
      return this.openTask(back.listId, back.taskId, cx, false);
    }
    this.titleField.blur();
    this.notesField.blur();
    cx.notify();
  },

  // ---- saving

  edited(cx) {
    if (this.loadingFields || !this.detail) return;
    const gen = (this.editGen = (this.editGen ?? 0) + 1);
    cx.timer.after(SAVE_DELAY_MS, (cx) => {
      if (gen === this.editGen) this.saveNow(cx);
    });
  },

  // Title and details, if they differ from what Google has.
  saveNow(cx) {
    const opened = this.openedTask();
    if (!opened) return;
    const { list, task } = opened;
    const fields = {};
    const title = this.titleField.value();
    const notes = this.notesField.value();
    if (title !== (task.title ?? "")) fields.title = title;
    if (notes !== (task.notes ?? "")) fields.notes = notes;
    if (Object.keys(fields).length) this.patch(list, task, fields, cx);
  },

  // Shown at once; put back if Google refuses.
  patch(list, task, fields, cx) {
    const before = Object.fromEntries(Object.keys(fields).map((k) => [k, task[k]]));
    Object.assign(task, fields);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const saved = await this.google.update(list.id, task.id, fields);
        // Typing since then wins over what Google sends back.
        if (saved) Object.assign(task, { updated: saved.updated, due: saved.due, status: saved.status, completed: saved.completed });
      } catch (e) {
        Object.assign(task, before);
        this.error = e.message ?? String(e);
      }
      cx.notify();
    });
  },

  setDue(day, cx) {
    const opened = this.openedTask();
    if (!opened) return;
    this.pickingDate = false;
    this.patch(opened.list, opened.task, { due: dueValue(day) }, cx);
  },

  deleteTask(cx) {
    const opened = this.openedTask();
    if (!opened) return;
    const { list, task } = opened;
    const gone = list.tasks.filter((x) => x === task || x.parent === task.id);
    list.tasks = list.tasks.filter((x) => !gone.includes(x));
    this.detail = null;
    this.closeTask(cx);
    cx.spawn(async (cx) => {
      try {
        await this.google.remove(list.id, task.id);
      } catch (e) {
        list.tasks.push(...gone);
        this.error = e.message ?? String(e);
      }
      cx.notify();
    });
  },

  // Google moves it to the top of the other list; everything is read again after.
  moveTask(destination, cx) {
    const opened = this.openedTask();
    this.pickingList = false;
    if (!opened || destination === opened.list.id) return cx.notify();
    this.saveNow(cx);
    const { list, task } = opened;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.google.move(list.id, task.id, destination);
        this.detail = { listId: destination, taskId: task.id };
        this.load(cx);
      } catch (e) {
        this.error = e.message ?? String(e);
      }
      cx.notify();
    });
  },

  addSubtask(cx) {
    const opened = this.openedTask();
    const title = this.subtaskField.value().trim();
    if (!opened || !title) {
      this.addingSubtask = false;
      return cx.notify();
    }
    const { list, task } = opened;
    const draft = { id: `new-${Date.now()}`, title, status: "needsAction", position: "", parent: task.id };
    list.tasks.push(draft);
    this.subtaskField.set_value("");
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        Object.assign(draft, await this.google.add(list.id, title, task.id));
      } catch (e) {
        list.tasks = list.tasks.filter((x) => x !== draft);
        this.error = e.message ?? String(e);
      }
      cx.notify();
    });
  },

  // ---- drawing

  // A row with an icon in the left column, as the app lines up details, date and subtasks.
  // `top` keeps the icon by the first line of a tall row.
  detailRow(id, icon, content, onClick = null, top = false) {
    const t = theme();
    return h_flex()
      .id(id)
      .flex_none()
      .min_h(48)
      .px(12)
      .gap(20)
      .when(top, (el) => el.items_start().py(12))
      .when(!top, (el) => el.items_center())
      .rounded(12)
      .when(Boolean(onClick), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(div().w(24).flex().justify_center().text_color(t.muted).child(Icon(icon, 20)))
      .child(div().flex_1().min_w(0).child(content));
  },

  listPicker(list, t) {
    const m = material();
    const trigger = h_flex()
      .id("todo-detail-list")
      .h(32)
      .px(12)
      .gap(4)
      .items_center()
      .rounded(16)
      .cursor_pointer()
      .text_size(14)
      .font_medium()
      .text_color(m.primary)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.pickingList = !this.pickingList;
        cx.notify();
      })
      .child(list.title)
      .child(Icon("chevron-down", 16));
    const box = v_flex().px(8).gap(2).child(h_flex().child(trigger));
    if (!this.pickingList) return box;
    return box.child(
      v_flex()
        .mt(4)
        .p(4)
        .rounded(12)
        .bg(t.raised)
        .children(
          this.lists.map((l) =>
            h_flex()
              .id(`todo-move-${l.id}`)
              .h(40)
              .px(12)
              .gap(12)
              .items_center()
              .rounded(8)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.moveTask(l.id, cx))
              .child(div().w(16).text_color(m.primary).when(l.id === list.id, (el) => el.child(Icon("check", 16))))
              .child(div().flex_1().truncate().child(l.title)),
          ),
        ),
    );
  },

  calendarView(task, t) {
    const m = material();
    const grid = this.calendar.month_days()[0] ?? [];
    const chosen = dueDay(task);
    const today = this.calendar.today();
    const month = this.calendar.month();
    const quick = [
      ["Today", dayFromToday(0)],
      ["Tomorrow", dayFromToday(1)],
      ["Next week", dayFromToday(7)],
    ];
    const chip = (id, label, onClick) =>
      h_flex()
        .id(id)
        .h(32)
        .px(12)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(t.input)
        .text_size(13)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => onClick(cx))
        .child(label);
    const nav = (id, icon, step) =>
      div()
        .id(id)
        .size(32)
        .flex()
        .items_center()
        .justify_center()
        .rounded(16)
        .cursor_pointer()
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (step > 0) this.calendar.next_month();
          else this.calendar.prev_month();
          cx.notify();
        })
        .child(Icon(icon, 18));
    const cell = (day) => {
      const selected = day === chosen;
      const inMonth = Number(day.slice(5, 7)) === month;
      return div()
        .id(`todo-day-${day}`)
        .size(36)
        .flex()
        .items_center()
        .justify_center()
        .rounded(18)
        .text_size(13)
        .cursor_pointer()
        .when(selected, (el) => el.bg(m.primary).text_color(m.onPrimary))
        .when(!selected && day === today, (el) => el.border_1().border_color(m.primary).text_color(m.primary))
        .when(!selected && day !== today, (el) => el.text_color(inMonth ? t.foreground : t.dim).hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.setDue(day, cx))
        .child(String(Number(day.slice(8))));
    };
    const headings = (grid[0] ?? []).map((day) => WEEKDAYS[new Date(`${day}T12:00:00`).getDay()].slice(0, 1));
    return v_flex()
      .mx(12)
      .p(12)
      .gap(8)
      .rounded(16)
      .bg(t.raised)
      .child(
        h_flex()
          .gap(8)
          .flex_wrap()
          .children(quick.map(([label, day]) => chip(`todo-due-${label}`, label, (cx) => this.setDue(day, cx))))
          .when(Boolean(chosen), (el) => el.child(chip("todo-due-clear", "No date", (cx) => this.setDue(null, cx)))),
      )
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().pl(4).text_size(14).font_medium().child(`${MONTHS[month - 1]} ${this.calendar.year()}`))
          .child(nav("todo-cal-prev", "chevron-left", -1))
          .child(nav("todo-cal-next", "chevron-right", 1)),
      )
      .child(h_flex().children(headings.map((h, i) => div().id(`todo-wd-${i}`).w(36).flex().justify_center().text_size(12).text_color(t.muted).child(h))))
      .children(grid.map((week, i) => h_flex().id(`todo-week-${i}`).children(week.map(cell))));
  },

  subtaskRow(list, sub, t) {
    const done = isDone(sub);
    const pending = sub.id.startsWith("new-");
    return h_flex()
      .id(`todo-sub-${sub.id}`)
      .flex_none()
      .min_h(40)
      .pl(56)
      .pr(12)
      .gap(12)
      .items_center()
      .rounded(12)
      .hover((s) => s.bg(t.hover))
      .when(!pending, (el) => el.cursor_pointer().on_click((_e, cx) => this.openTask(list.id, sub.id, cx, true)))
      .child(this.checkbox(list, sub, done, pending, t))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_color(done || pending ? t.muted : t.foreground)
          .when(done, (el) => el.line_through())
          .child(sub.title || "(no title)"),
      );
  },

  detailView(t) {
    const opened = this.openedTask();
    if (!opened) {
      this.detail = null;
      this.detailBack = [];
      return div();
    }
    const { list, task } = opened;
    const m = material();
    const done = isDone(task);
    const due = dueOf(task);
    const subtasks = task.parent ? [] : list.tasks.filter((x) => x.parent === task.id).sort(byPosition);
    const body = v_flex()
      .id("todo-detail")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .pb(12)
      .gap(4)
      .child(this.listPicker(list, t))
      .child(div().px(20).pt(8).pb(4).child(Input.new(this.titleField).w_full().text_size(22).text_color(done ? t.muted : t.foreground)))
      .child(this.detailRow("todo-detail-notes", "align-left", Textarea.new(this.notesField).w_full().text_size(14), null, true))
      .child(
        this.detailRow(
          "todo-detail-date",
          "calendar",
          due
            ? h_flex()
                .gap(8)
                .items_center()
                .child(
                  h_flex()
                    .h(32)
                    .pl(12)
                    .pr(4)
                    .gap(6)
                    .items_center()
                    .rounded(8)
                    .border_1()
                    .border_color(due.overdue ? m.error : t.input)
                    .text_size(13)
                    .font_medium()
                    .text_color(due.overdue ? m.error : t.foreground)
                    .child(due.label)
                    .child(
                      div()
                        .id("todo-detail-date-clear")
                        .size(24)
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(12)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover))
                        .tooltip("Remove date")
                        .on_click((_e, cx) => {
                          cx.stop_propagation();
                          this.setDue(null, cx);
                        })
                        .child(Icon("x", 14)),
                    ),
                )
            : div().text_size(14).text_color(t.muted).child("Add date"),
          (cx) => {
            this.pickingDate = !this.pickingDate;
            cx.notify();
          },
        ),
      )
      .when(Boolean(this.pickingDate), (el) => el.child(this.calendarView(task, t)));
    // Google keeps subtasks one level deep.
    if (!task.parent) {
      body.child(
        this.detailRow("todo-detail-subtasks", "corner-down-right", div().text_size(14).text_color(t.muted).child("Add subtasks"), (cx) => {
          this.addingSubtask = true;
          this.subtaskField.set_value("");
          this.subtaskField.focus();
          cx.notify();
        }),
      );
      if (this.addingSubtask)
        body.child(
          h_flex()
            .id("todo-detail-new-subtask")
            .flex_none()
            .h(40)
            .ml(56)
            .mr(12)
            .px(8)
            .gap(12)
            .items_center()
            .rounded(12)
            .bg(t.hover)
            .on_key_down((event, cx) => {
              if (event.keystroke !== "escape") return;
              cx.stop_propagation();
              this.addingSubtask = false;
              this.subtaskField.blur();
              cx.notify();
            })
            .child(Icon("circle", 20).text_color(t.muted))
            .child(Input.new(this.subtaskField).flex_1().text_size(14)),
        );
      body.children(subtasks.map((sub) => this.subtaskRow(list, sub, t)));
    }
    const top = h_flex()
      .h(56)
      .flex_none()
      .px(8)
      .items_center()
      .child(this.iconButton("todo-detail-back", "arrow-left", "Back", (cx) => this.closeTask(cx)))
      .child(div().flex_1())
      .child(this.iconButton("todo-detail-delete", "trash", "Delete task", (cx) => this.deleteTask(cx)));
    const bottom = h_flex()
      .flex_none()
      .px(16)
      .py(12)
      .justify_end()
      .child(this.button("todo-detail-done", done ? "Mark uncompleted" : "Mark completed", (cx) => this.toggle(list, task, cx), true));
    return v_flex().flex_1().min_h(0).child(top).child(body).child(bottom);
  },
};
