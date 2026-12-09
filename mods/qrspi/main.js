// QRSPI side panel: the current task, its artifacts, and the next command to send to Claude.
// Opened with props { file }, the same mod shows one artifact as Markdown instead.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme, props, readTextFile, watchFolder, checking } from "herdr";
import { base, currentTaskDir, listTasks, loadTask, nextSteps } from "./model.js";
import { pickTarget, focusedTerminal, sendCommand, openArtifact } from "./ops.js";

// Plain classes: herdr runs init() itself on every View it constructs, so only the export extends View.
class Viewer {
  init(viewerProps, cx) {
    this.file = viewerProps.file;
    this.text = null;
    this.reload(cx);
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(this.file.split("/").slice(0, -1).join("/")); } catch { await cx.sleep(5000); }
        this.reload(cx);
      }
    });
  }

  reload(cx) {
    // Drop the frontmatter: Markdown would run its fields together into one line.
    cx.spawn(async (cx) => { this.text = (await readTextFile(this.file))?.replace(/^---\n[\s\S]*?\n---\n/, "") ?? null; cx.notify(); });
  }

  render() {
    const t = theme();
    return v_flex().size_full().bg(t.background).text_color(t.foreground)
      .child(div().px(12).py(6).text_size(12).text_color(t.muted).border_b(1).border_color(t.border).truncate()
        .child(this.file.split("/").at(-1)))
      .child(div().id("qrspi-viewer-scroll").flex_1().min_h(0).overflow_y_scrollbar().p(12)
        .child(this.text === null
          ? div().text_color(t.dim).child("File not found")
          : TextView.markdown(`qrspi-md-${this.text.length}`, this.text).text_size(13).w_full().min_w(0).scrollable(false)));
  }
}

class Panel {
  init(_props, cx) {
    this.tasks = []; this.task = null; this.current = null; this.selected = null;
    this.showTasks = false; this.lastTerminal = null; this.message = null;
    this.reload(cx);
    if (checking()) return;
    // The storage folder may not exist yet: poll until a watch can start.
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(base()); } catch { await cx.sleep(5000); }
        this.reload(cx);
      }
    });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      try {
        this.tasks = await listTasks();
        this.current = await currentTaskDir(this.tasks);
        const dir = this.selected ?? this.current;
        this.task = dir ? await loadTask(dir) : null;
        this.error = null;
      } catch (error) {
        this.error = String(error);
      }
      cx.notify();
    });
  }

  send(step, target, cx) {
    cx.spawn(async (cx) => {
      const result = await sendCommand(target.terminal, step.command, step.fresh, cx);
      this.message = result.code === 0 ? `Sent ${step.command}` : `Send failed: ${result.stderr.trim() || result.code}`;
      cx.notify();
    });
  }

  row(id, t, left, right, onClick) {
    return h_flex().id(id).justify_between().gap(8).px(10).py(6).rounded(8).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onClick(cx))
      .child(div().truncate().child(left))
      .child(div().text_color(t.muted).flex_none().child(right ?? ""));
  }

  header(t, text) {
    return div().pt(12).pb(4).px(10).text_size(12).font_semibold().text_color(t.muted).child(text);
  }

  taskList(t) {
    return v_flex().children(this.tasks.map((task) =>
      this.row(`qrspi-task-${task.dir}`, t, `${task.dir === this.current ? "● " : "  "}${task.project ? task.project + " / " : ""}${task.name}`, null, (cx) => {
        this.selected = task.dir === this.current ? null : task.dir;
        this.showTasks = false;
        this.reload(cx);
      })));
  }

  taskView(t) {
    const task = this.task, { route, steps } = nextSteps(task);
    const isCurrent = task.dir === this.current;
    const target = pickTarget(this.lastTerminal);
    const title = task.ticket ? `${task.ticket.id ? task.ticket.id + " — " : ""}${task.ticket.title ?? task.name}` : task.name;
    return v_flex().gap(2)
      .child(div().px(10).pt(4).text_size(16).font_medium().child(title))
      .child(div().px(10).text_size(12).text_color(t.muted).child(`${task.project ?? "no project"} · route: ${route ?? "?"}${isCurrent ? "" : " · not the current task"}`))
      .child(this.header(t, "Artifacts"))
      .when(Boolean(task.ticket), (el) => el.child(this.row("qrspi-ticket", t, "ticket.md", null, () => openArtifact(task.ticket.path))))
      .children(task.artifacts.map((a) => {
        const latest = task.latest[a.kind] === a;
        return this.row(`qrspi-art-${a.file}`, t, `${String(a.num).padStart(2, "0")} ${a.kind}`, latest ? a.badge : "old", () => openArtifact(a.path));
      }))
      .child(this.header(t, "Next"))
      .children(steps.map((s, i) => s.command && isCurrent && target
        ? h_flex().id(`qrspi-step-${i}`).mx(8).my(2).h(28).px(10).items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground)
            .text_size(12).font_medium().cursor_pointer().hover((st) => st.opacity(0.88)).on_click((_e, cx) => this.send(s, target, cx)).child(s.label)
        : div().px(8).py(2).text_color(t.muted).child(s.label)))
      .child(div().px(8).pt(6).text_size(11).text_color(t.dim).child(
        !isCurrent ? "Commands act on the current task: switch with qrspi.sh use <task> first."
          : target ? `Sends to: ${target.label}` : "No Claude terminal found: focus the one running qrspi."))
      .when(Boolean(this.message), (el) => el.child(div().px(8).text_size(11).text_color(t.muted).child(this.message)));
  }

  iconButton(id, t, icon, active, onClick) {
    return h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
      .text_color(active ? t.foreground : t.muted).when(active, (e) => e.bg(t.selected))
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)).child(svg(icon).size(15));
  }

  render() {
    const t = theme(), terminal = focusedTerminal();
    if (terminal) this.lastTerminal = terminal;
    // Same card and header as the other panel mods (Notes, Hurbie).
    return v_flex().id("qrspi-root").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background)
      .border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("QRSPI"))
        .when(this.tasks.length > 0, (e) => e.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border)
          .text_size(10).text_color(t.muted).child(String(this.tasks.length))))
        .child(div().flex_1())
        .child(this.iconButton("qrspi-tasks", t, "mods/sidebar/icons/layers.svg", this.showTasks, (cx) => { this.showTasks = !this.showTasks; cx.notify(); }))
        .child(this.iconButton("qrspi-refresh", t, "mods/qrspi/icons/refresh.svg", false, (cx) => this.reload(cx))))
      .when(this.showTasks, (el) => el.child(v_flex().p(8).border_b(1).border_color(t.border).child(this.taskList(t))))
      .child(div().id("qrspi-scroll").flex_1().min_h(0).overflow_y_scrollbar().p(8)
        .when(Boolean(this.error), (el) => el.child(div().p(8).text_color(t.blocked).child(`Could not read the tasks: ${this.error}`)))
        .child(this.task ? this.taskView(t)
          : div().p(8).text_color(t.muted).child(this.tasks.length ? "No current task: pick one under tasks." : `No QRSPI tasks under ${base()}. Run /qrspi:start.`)));
  }
}

export default class Qrspi extends View {
  init(viewProps, cx) {
    this.inner = props()?.file ? new Viewer() : new Panel();
    this.inner.init(viewProps ?? props(), cx);
  }
  render(cx) { return this.inner.render(cx); }
}
