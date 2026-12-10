// A dialog, opened with props { role: "dialog", spec }: a confirmation, a few fields to type, or
// the branch list. The action's error stays in the dialog so it can be fixed; a step that needs
// another answer replaces the spec in place.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, notify, setShared } from "herdr";
import { perform, branchList, nameWarning } from "./ops.js";
import { icon } from "./menu.js";

export class Dialog {
  init(cx) {
    this.setSpec(props().spec, cx);
    this.handle = cx.focus_handle();
  }

  setSpec(spec, cx) {
    this.spec = spec;
    this.values = { ...(spec.values ?? {}) };
    this.error = null; this.busy = false; this.focused = 0;
    for (const c of spec.checks ?? []) this.values[c.id] = c.value ?? false;
    this.inputs = (spec.fields ?? []).map((field, i) => {
      this.values[field.id] = field.value ?? "";
      const state = InputState.new({ value: field.value ?? "" });
      state.on("change", (_e, cx) => { this.values[field.id] = state.value(); this.error = null; cx.notify(); });
      state.on("submit", (_e, cx) => this.confirm(cx));
      state.on("focus", (_e, cx) => { this.focused = i; cx.notify(); });
      return { field, state };
    });
    if (spec.kind === "branches") this.loadBranches(cx);
    const first = this.inputs[0]?.state;
    if (first) { first.set_selected_range({ start: field0(spec).length, end: field0(spec).length }); first.focus(); cx.timer.after(400, () => first.focus()); }
    else this.handle?.focus();
  }

  loadBranches(cx) {
    this.branches = null;
    cx.spawn(async (cx) => {
      try { this.branches = await branchList(this.spec.repo.dir); } catch (e) { this.error = String(e.message ?? e); this.branches = { local: [], remote: [] }; }
      cx.notify();
    });
  }

  finish(r, cx) {
    setShared("hurbie.changed", { at: Date.now(), dirs: this.spec.action?.refresh ?? [this.spec.action?.repo?.dir ?? this.spec.repo?.dir] });
    if (r.confirm || r.input) { this.setSpec({ ...(r.confirm ?? r.input), kind: r.confirm ? "confirm" : "input", values: r.confirm?.values ?? this.values }, cx); cx.notify(); return; }
    this.busy = false;
    if (r.ok) { closeOverlay(props().overlay); notify({ title: r.message ?? "Done", level: "success", timeout: 3000 }); }
    else { this.error = r.message; cx.notify(); }
  }

  confirm(cx) {
    if (this.busy) return;
    const { spec } = this;
    for (const { field } of this.inputs) {
      const v = (this.values[field.id] ?? "").trim();
      if (!v) { this.error = `${field.label} is empty`; cx.notify(); return; }
      if (field.pattern && !new RegExp(field.pattern).test(v)) { this.error = field.hint ?? `${field.label} is not valid`; cx.notify(); return; }
    }
    this.busy = true; this.error = null;
    cx.spawn(async (cx) => { this.finish(await perform(spec.action, this.values), cx); });
    cx.notify();
  }

  pickBranch(branch, cx, remote = false) {
    if (this.busy) return;
    this.busy = true;
    const action = this.spec.pick === "merge"
      ? { type: "merge", repo: this.spec.repo, ctx: this.spec.ctx, branch: remote ? `origin/${branch}` : branch }
      : { type: "switch", repo: this.spec.repo, ctx: this.spec.ctx, branch };
    cx.spawn(async (cx) => this.finish(await perform(action), cx));
    cx.notify();
  }

  newBranch(cx) {
    this.busy = true;
    cx.spawn(async (cx) => this.finish(await perform({ type: "newBranch", repo: this.spec.repo, ctx: this.spec.ctx }), cx));
    cx.notify();
  }

  renderBranches(t, cx) {
    const q = (this.values.filter ?? "").toLowerCase(), b = this.branches;
    const match = (x) => !q || x.name.toLowerCase().includes(q);
    // Two lines, as in VS Code: the name and when, then author • hash • subject.
    const row = (x, remote) => {
      const current = !remote && x.name === this.spec.current;
      const sync = x.tracked && (x.ahead || x.behind) ? `${x.behind}↓ ${x.ahead}↑ • ` : "";
      return v_flex().id(`hb-${remote ? "r" : "l"}-${x.name}`).flex_none().px(8).py(5).gap(2).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
        .when(current, (e) => e.bg(t.selected)).on_click((_e, cx) => this.pickBranch(x.name, cx, remote))
        .child(h_flex().gap(8).items_center()
          .child(svg(icon(remote ? "mods/hurbie/icons/cloud.svg" : "mods/hurbie/icons/branch.svg")).size(13).flex_none().text_color(remote ? t.dim : t.muted))
          .child(div().min_w(0).flex_shrink_1().truncate().text_color(remote ? t.muted : t.foreground).child(remote ? `origin/${x.name}` : x.name))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`${sync}${x.when}`))
          .when(current, (e) => e.child(div().flex_1()).child(div().flex_none().text_size(10.5).text_color(t.dim).child("current"))))
        .child(div().pl(21).truncate().text_size(11).text_color(t.dim).child(`${x.author} • ${x.hash} • ${x.subject}`));
    };
    // A line above each group, its name on the right.
    const group = (label, list, remote) => list.length ? [
      h_flex().h(22).flex_none().mt(4).px(8).items_center().border_t_1().border_color(t.border).child(div().flex_1()).child(div().text_size(10.5).text_color(t.dim).child(label)),
      ...list.map((x) => row(x, remote)),
    ] : [];
    const local = b?.local.filter(match) ?? [], remote = b?.remote.filter(match) ?? [];
    return v_flex().flex_1().min_h(0).gap(4)
      .when(!this.spec.pick, (e) => e.child(h_flex().id("hb-new").h(30).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().text_color(t.accent).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.newBranch(cx))
        .child(svg(icon("mods/hurbie/icons/plus.svg")).size(13).flex_none()).child(div().child("Create new branch…"))))
      .child(v_flex().id("hb-list").flex_1().min_h(0).overflow_y_scroll()
        .children(!b ? [div().p(8).text_color(t.dim).child("Loading branches…")]
          : !local.length && !remote.length ? [div().p(8).text_color(t.dim).child("No matching branch")]
          : [...group("branches", local, false), ...group("remote branches", remote, true)]));
  }

  render(cx) {
    const t = theme(), s = this.spec, danger = !!s.danger;
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
      .border_color(primary ? (danger ? t.ansi1 : t.solid) : t.input).bg(primary ? (danger ? t.ansi1 : t.solid) : t.raised)
      .text_color(primary ? (danger ? t.background : t.solid_foreground) : t.foreground).text_size(12.5).font_medium().cursor_pointer().hover((st) => st.opacity(0.88)).on_click(action).child(text);
    const branches = s.kind === "branches";
    return v_flex().id("hurbie-dialog").track_focus(this.handle).size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "enter" && !this.inputs.length && !branches) this.confirm(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().truncate().child(s.title)).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .when(Boolean(s.detail), (e) => e.child(v_flex().pt(8).text_color(t.muted).children(s.detail.split("\n").map((l) => div().min_h(16).child(l)))))
      .children(this.inputs.map(({ field, state }, i) => {
        const warn = field.check ? nameWarning(field.check.role, field.check.lineBase, (this.values[field.id] ?? "").trim()) : null;
        return v_flex().child(div().pt(14).pb(7).text_size(11.5).text_color(t.dim).child(field.label))
          .child(Input.new(state).h(36).px(10).rounded(9).border_1().border_color(this.focused === i ? t.accent : t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
          .when(Boolean(warn), (e) => e.child(div().pt(6).text_size(11.5).text_color(t.ansi3).child(`${warn}. Allowed, the repo row will flag it.`)));
      }))
      .when(branches, (e) => e.child(div().h(8).flex_none()).child(this.renderBranches(t, cx)))
      .children((s.checks ?? []).map((c) => {
        const on = Boolean(this.values[c.id]);
        return h_flex().id(`hd-check-${c.id}`).pt(12).gap(9).items_center().cursor_pointer().on_click((_e, cx) => { this.values[c.id] = !on; cx.notify(); })
          .child(div().size(15).flex_none().rounded(4).border_1().border_color(on ? t.accent : t.input).when(on, (e) => e.bg(t.accent)).flex().items_center().justify_center()
            .when(on, (e) => e.child(svg(icon("mods/hurbie/icons/check.svg")).size(11).text_color(t.accent_foreground))))
          .child(div().flex_1().text_color(t.foreground).child(c.label));
      }))
      .when(Boolean(this.error), (e) => e.child(v_flex().pt(12).text_size(12).text_color(t.ansi1).children(String(this.error).split("\n").map((l) => div().min_h(15).child(l)))))
      .when(!branches, (e) => e.child(div().flex_1()))
      .child(h_flex().pt(16).gap(8).justify_end().child(button("hd-cancel", branches ? "Close" : "Cancel", false, () => closeOverlay(props().overlay)))
        .when(!branches, (e) => e.child(button("hd-ok", this.busy ? "Working…" : (s.label ?? "OK"), true, (_e, cx) => this.confirm(cx)))));
  }
}

const field0 = (spec) => spec.fields?.[0]?.value ?? "";
