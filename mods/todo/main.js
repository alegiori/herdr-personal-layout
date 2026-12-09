// Todo: Google Tasks in a side panel, in the Tasks app's Material look. Every list is a card that
// opens and shuts, with "Add a task", its open tasks (subtasks under their parent) and a
// Completed section. A circle ticks a task done or back. Sign-in and tokens: google.py;
// API calls: tasks.js.
import { View, div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { checking, theme, window as appWindow } from "herdr";
import { Google, NO_CLIENT, NOT_SIGNED_IN } from "./tasks.js";
import { Icon, material, savedSet, saveSet, dueOf, byPosition, byCompleted, isDone } from "./look.js";
import { detailMethods } from "./detail.js";
import { guideMethods } from "./guide.js";

const REFRESH_MS = 2 * 60 * 1000;

class Todo extends View {
  init(_props, cx) {
    this.google = new Google();
    this.phase = "loading"; // loading | setup | signin | signing | ready
    this.lists = [];
    this.error = null;
    this.closed = savedSet("closed");
    this.completedOpen = savedSet("completed-open");
    this.adding = null;
    this.newTask = InputState.new({ placeholder: "Title" });
    this.newTask.on("submit", (_e, cx) => this.addTask(cx));
    this.creatingList = false;
    this.newList = InputState.new({ placeholder: "List name" });
    this.newList.on("submit", (_e, cx) => this.createList(cx));
    this.initDetail(cx);
    if (checking()) return;
    this.load(cx);
    cx.timer.every(REFRESH_MS, (cx) => {
      if (appWindow()?.visible === false || this.phase !== "ready") return;
      this.load(cx);
    });
  }

  // ---- data

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const lists = await this.google.lists();
        const tasks = await Promise.all(lists.map((l) => this.google.tasks(l.id)));
        this.lists = lists.map((l, i) => ({ id: l.id, title: l.title, tasks: tasks[i].filter((t) => !t.deleted) }));
        this.phase = "ready";
        this.error = null;
      } catch (e) {
        if (e.code === NO_CLIENT) this.phase = "setup";
        else if (e.code === NOT_SIGNED_IN) this.phase = "signin";
        else {
          if (this.phase === "loading") this.phase = "ready";
          this.error = e.message ?? String(e);
        }
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  // "Try again" starts a new sign-in; an older one still waiting in the browser is then ignored.
  signIn(cx) {
    const attempt = (this.signInAttempt = (this.signInAttempt ?? 0) + 1);
    this.phase = "signing";
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.google.signIn();
        if (attempt !== this.signInAttempt) return;
        this.phase = "loading";
        this.load(cx);
      } catch (e) {
        if (attempt !== this.signInAttempt) return;
        this.phase = e.code === NO_CLIENT ? "setup" : "signin";
        this.error = e.message ?? String(e);
        cx.notify();
      }
    });
  }

  signOut(cx) {
    cx.spawn(async (cx) => {
      await this.google.signOut().catch(() => null);
      this.lists = [];
      this.phase = "signin";
      cx.notify();
    });
  }

  // Ticked at once on screen; put back if Google refuses.
  toggle(list, task, cx) {
    const before = { status: task.status, completed: task.completed };
    const done = !isDone(task);
    task.status = done ? "completed" : "needsAction";
    task.completed = done ? new Date().toISOString() : undefined;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const saved = await this.google.setDone(list.id, task.id, done);
        if (saved) Object.assign(task, saved);
      } catch (e) {
        Object.assign(task, before);
        this.error = e.message ?? String(e);
      }
      cx.notify();
    });
  }

  startAdding(list, cx) {
    this.adding = list.id;
    this.closed.delete(list.id);
    saveSet("closed", this.closed);
    this.newTask.set_value("");
    this.newTask.focus();
    cx.notify();
  }

  stopAdding(cx) {
    this.adding = null;
    this.newTask.blur();
    cx.notify();
  }

  // Shown first in its list straight away, as Google will place it.
  addTask(cx) {
    const list = this.lists.find((l) => l.id === this.adding);
    const title = this.newTask.value().trim();
    if (!list || !title) return this.stopAdding(cx);
    const draft = { id: `new-${Date.now()}`, title, status: "needsAction", position: "" };
    list.tasks.push(draft);
    this.newTask.set_value("");
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        Object.assign(draft, await this.google.add(list.id, title));
      } catch (e) {
        list.tasks = list.tasks.filter((t) => t !== draft);
        this.error = e.message ?? String(e);
      }
      cx.notify();
    });
  }

  startNewList(cx) {
    this.creatingList = true;
    this.newList.set_value("");
    this.newList.focus();
    cx.notify();
  }

  stopNewList(cx) {
    this.creatingList = false;
    this.newList.blur();
    cx.notify();
  }

  // Shown last straight away, as Google will place it; tasks can be added once it's saved.
  createList(cx) {
    const title = this.newList.value().trim();
    if (!title) return this.stopNewList(cx);
    const draft = { id: `new-list-${Date.now()}`, title, tasks: [] };
    this.lists.push(draft);
    this.stopNewList(cx);
    cx.spawn(async (cx) => {
      try {
        const saved = await this.google.createList(title);
        draft.id = saved.id;
        draft.title = saved.title ?? title;
      } catch (e) {
        this.lists = this.lists.filter((l) => l !== draft);
        this.error = e.message ?? String(e);
      }
      cx.notify();
    });
  }

  flip(set, key, id, cx) {
    if (set.has(id)) set.delete(id);
    else set.add(id);
    saveSet(key, set);
    cx.notify();
  }

  // ---- drawing

  iconButton(id, icon, label, onClick, spinning = false) {
    const t = theme();
    const glyph = Icon(icon, 18);
    return div()
      .id(id)
      .size(36)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(18)
      .text_color(t.muted)
      .cursor_pointer()
      .tooltip(label)
      .accessibility_label(label)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(spinning ? glyph.spin(900) : glyph);
  }

  // A filled pill (primary) or an outlined one.
  button(id, label, onClick, primary = false) {
    const t = theme();
    const m = material();
    return h_flex()
      .id(id)
      .h(40)
      .px(24)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(20)
      .text_size(14)
      .font_medium()
      .when(primary, (el) => el.bg(m.primary).text_color(m.onPrimary).hover((s) => s.opacity(0.9)))
      .when(!primary, (el) => el.border_1().border_color(t.input).text_color(m.primary).hover((s) => s.bg(t.hover)))
      .cursor_pointer()
      .on_click((_e, cx) => onClick(cx))
      .child(label);
  }

  header(t) {
    return h_flex()
      .h(56)
      .flex_none()
      .pl(20)
      .pr(8)
      .gap(12)
      .items_center()
      .child(Icon("todo", 20).text_color(material().primary))
      .child(div().flex_1().text_size(18).child("Tasks"))
      .when(this.phase === "ready", (el) =>
        el
          .child(this.iconButton("todo-refresh", "refresh", "Refresh", (cx) => this.load(cx), Boolean(this.loading)))
          .child(this.iconButton("todo-signout", "log-out", "Sign out of Google", (cx) => this.signOut(cx))),
      );
  }

  message(text, error = false) {
    const t = theme();
    return div().px(20).py(10).text_size(13).whitespace_normal().text_color(error ? material().error : t.muted).child(text);
  }

  // A Material card for the sign-in and setup steps.
  card(title, text, actions) {
    const t = theme();
    return v_flex()
      .m(12)
      .p(20)
      .gap(12)
      .rounded(16)
      .bg(t.raised)
      .child(div().text_size(16).font_medium().child(title))
      .child(div().text_size(14).whitespace_normal().text_color(t.muted).child(text))
      .child(h_flex().mt(4).gap(8).children(actions));
  }

  signInView() {
    if (this.phase === "signing")
      return this.card("Finish in your browser", "Choose your account and allow access to Tasks. If the browser shows an error or you closed it, try again.", [
        this.button("todo-signin-retry", "Try again", (cx) => this.signIn(cx)),
      ]);
    return this.card("Sign in to Google Tasks", "Your browser opens to choose the account.", [
      this.button("todo-signin", "Sign in with Google", (cx) => this.signIn(cx), true),
      this.button("todo-signin-guide", "Setup guide", (cx) => {
        this.showGuide = true;
        cx.notify();
      }),
    ]);
  }

  // The circle shows a tick on hover, and turns into a filled tick when done.
  checkbox(list, task, done, pending, t) {
    const m = material();
    const hovered = this.hoveredCheck === task.id;
    return div()
      .id(`todo-check-${task.id}`)
      .size(24)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(12)
      .text_color(done || hovered ? m.primary : t.muted)
      .when(!pending, (el) =>
        el
          .cursor_pointer()
          .tooltip(done ? "Mark not done" : "Mark done")
          .on_hover((on, cx) => {
            this.hoveredCheck = on ? task.id : this.hoveredCheck === task.id ? null : this.hoveredCheck;
            cx.notify();
          })
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.toggle(list, task, cx);
          }),
      )
      .child(Icon(done ? "circle-check-filled" : hovered ? "circle-check" : "circle", 20));
  }

  dueChip(due, t) {
    const m = material();
    return h_flex()
      .mt(6)
      .h(24)
      .px(8)
      .gap(6)
      .flex_none()
      .items_center()
      .rounded(8)
      .border_1()
      .border_color(due.overdue ? m.error : t.input)
      .text_size(12)
      .font_medium()
      .text_color(due.overdue ? m.error : t.foreground)
      .child(Icon("calendar", 13))
      .child(due.label);
  }

  taskRow(list, task, depth, t) {
    const done = isDone(task);
    const due = dueOf(task);
    const pending = task.id.startsWith("new-");
    return h_flex()
      .id(`todo-task-${task.id}`)
      .flex_none()
      .items_start()
      .gap(12)
      .pl(12 + depth * 32)
      .pr(16)
      .py(8)
      .rounded(12)
      .hover((s) => s.bg(t.hover))
      .when(!pending, (el) => el.cursor_pointer().on_click((_e, cx) => this.openTask(list.id, task.id, cx)))
      .child(this.checkbox(list, task, done, pending, t))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .pt(2)
          .gap(2)
          .child(
            div()
              .text_size(14)
              .whitespace_normal()
              .text_color(done || pending ? t.muted : t.foreground)
              .when(done, (el) => el.line_through())
              .child(task.title || "(no title)"),
          )
          .when(Boolean(task.notes) && !done, (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(task.notes.split("\n")[0])))
          .when(Boolean(due) && !done, (el) => el.child(h_flex().child(this.dueChip(due, t)))),
      );
  }

  // "Add a task" in Google blue at the top of a list, or the field to type one.
  addRow(list, t) {
    const m = material();
    if (this.adding === list.id)
      return h_flex()
        .id(`todo-new-${list.id}`)
        .flex_none()
        .mx(4)
        .h(44)
        .px(8)
        .gap(12)
        .items_center()
        .rounded(12)
        .bg(t.hover)
        .on_key_down((event, cx) => {
          if (event.keystroke !== "escape") return;
          cx.stop_propagation();
          this.stopAdding(cx);
        })
        .child(Icon("circle", 20).text_color(t.muted))
        .child(Input.new(this.newTask).flex_1().text_size(14));
    return h_flex()
      .id(`todo-add-${list.id}`)
      .flex_none()
      .h(44)
      .px(12)
      .gap(12)
      .items_center()
      .rounded(12)
      .text_size(14)
      .font_medium()
      .text_color(m.primary)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.startAdding(list, cx))
      .child(Icon("circle-plus", 20))
      .child("Add a task");
  }

  listSection(list, t) {
    const open = !this.closed.has(list.id);
    const active = list.tasks.filter((x) => !isDone(x));
    const completed = list.tasks.filter(isDone).sort(byCompleted);
    const ids = new Set(active.map((x) => x.id));
    // A subtask whose parent is done or gone stands on its own.
    const top = active.filter((x) => !x.parent || !ids.has(x.parent)).sort(byPosition);
    const children = (id) => active.filter((x) => x.parent === id).sort(byPosition);
    const completedOpen = this.completedOpen.has(list.id);
    const card = v_flex().flex_none().p(4).pb(8).rounded(16).bg(t.raised);
    card.child(
      h_flex()
        .id(`todo-list-${list.id}`)
        .h(48)
        .pl(12)
        .pr(8)
        .gap(8)
        .items_center()
        .rounded(12)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.flip(this.closed, "closed", list.id, cx))
        .child(div().flex_1().min_w(0).truncate().text_size(16).font_medium().child(list.title))
        .child(div().text_size(12).text_color(t.muted).child(active.length ? `${active.length}` : ""))
        .child(Icon(open ? "chevron-down" : "chevron-right", 16).text_color(t.muted)),
    );
    if (!open) return card;
    if (list.id.startsWith("new-list-")) return card.child(div().px(16).py(8).text_size(13).text_color(t.muted).child("Creating the list…"));
    card.child(this.addRow(list, t));
    for (const task of top) {
      card.child(this.taskRow(list, task, 0, t));
      for (const sub of children(task.id)) card.child(this.taskRow(list, sub, 1, t));
    }
    if (!top.length && this.adding !== list.id) card.child(div().px(16).py(8).text_size(13).text_color(t.muted).child("No tasks yet"));
    if (completed.length) {
      card.child(
        h_flex()
          .id(`todo-completed-${list.id}`)
          .mt(4)
          .h(44)
          .px(12)
          .gap(8)
          .items_center()
          .rounded(12)
          .text_size(14)
          .font_medium()
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.flip(this.completedOpen, "completed-open", list.id, cx))
          .child(div().flex_1().child(`Completed (${completed.length})`))
          .child(Icon(completedOpen ? "chevron-down" : "chevron-right", 16).text_color(t.muted)),
      );
      if (completedOpen) for (const task of completed) card.child(this.taskRow(list, task, 0, t));
    }
    return card;
  }

  // "Create new list" under the lists, or the field to name one.
  newListRow(t) {
    const m = material();
    if (this.creatingList)
      return h_flex()
        .id("todo-new-list")
        .flex_none()
        .h(48)
        .px(12)
        .gap(12)
        .items_center()
        .rounded(16)
        .bg(t.raised)
        .on_key_down((event, cx) => {
          if (event.keystroke !== "escape") return;
          cx.stop_propagation();
          this.stopNewList(cx);
        })
        .child(Icon("circle-plus", 20).text_color(t.muted))
        .child(Input.new(this.newList).flex_1().text_size(16));
    return h_flex()
      .id("todo-create-list")
      .flex_none()
      .h(48)
      .px(12)
      .gap(12)
      .items_center()
      .rounded(16)
      .text_size(14)
      .font_medium()
      .text_color(m.primary)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.startNewList(cx))
      .child(Icon("circle-plus", 20))
      .child("Create new list");
  }

  render() {
    const t = theme();
    const root = v_flex()
      .id("todo")
      .size_full()
      .min_w(0)
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(14)
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .when(!(this.detail && this.phase === "ready"), (el) => el.child(this.header(t)));
    if (this.error) root.child(this.message(this.error, true));
    if (this.detail && this.phase === "ready") return root.child(this.detailView(t));
    if (this.phase === "setup" || (this.showGuide && this.phase === "signin")) return root.child(this.guideView(t));
    if (this.phase === "signin" || this.phase === "signing") return root.child(this.signInView());
    if (this.phase === "loading") return root.child(this.message("Loading your tasks…"));
    return root.child(
      v_flex()
        .id("todo-lists")
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .px(12)
        .pb(12)
        .gap(12)
        .when(!this.lists.length, (el) => el.child(this.message("No task lists.")))
        .children(this.lists.map((list) => this.listSection(list, t)))
        .child(this.newListRow(t)),
    );
  }
}

Object.assign(Todo.prototype, detailMethods, guideMethods);

export default Todo;
