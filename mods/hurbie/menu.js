// The row menu, opened as a popup at the pointer with props { role: "menu", items }. An item is
// { label, icon, action } (runs `perform`), { label, icon, run } (a local step: terminal, copy,
// url) or { separator }. A step that needs an answer opens the dialog.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, notify, theme, run, openOverlay, setShared } from "herdr";
import { perform } from "./ops.js";

export const icon = (name) => (name.includes("/") ? name : `mods/hurbie/icons/${name}.svg`);

export function openDialog(spec) {
  const rows = (spec.fields?.length ?? 0) + (spec.checks?.length ?? 0), lines = (spec.detail ?? "").split("\n").length;
  const height = spec.kind === "branches" ? 560 : Math.min(560, 150 + rows * 70 + lines * 18 + (spec.checks?.length ?? 0) * 12);
  openOverlay({ mod: "hurbie", kind: "dialog", width: spec.kind === "branches" ? 620 : 460, height, props: { role: "dialog", spec } });
}

// Runs an action and tells the person: done, or the dialog that asks the next thing.
export async function perform_and_report(action, values = {}) {
  const r = await perform(action, values);
  setShared("hurbie.changed", { at: Date.now(), dirs: action.refresh ?? [action.repo?.dir] });
  return r;
}

export class Menu {
  init(cx) {
    this.items = props().items;
    this.at = -1;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(i, cx) {
    const it = this.items[i], overlay = props().overlay;
    if (!it || it.separator || this.busy !== undefined) return;
    if (it.run) {
      const r = it.run;
      closeOverlay(overlay);
      if (r.type === "terminal") run("tab.new", { folder: r.folder });
      else if (r.type === "url") cx.open_url(r.url);
      else if (r.type === "copy") { cx.write_to_clipboard(r.text); notify({ title: "Copied", body: r.text, level: "success", timeout: 2000 }); }
      else if (r.type === "dialog") openDialog(r.spec);
      else setShared("hurbie.cmd", { ...r, at: Date.now() });
      return;
    }
    this.busy = i;
    cx.spawn(async (cx) => {
      const r = await perform_and_report(it.action);
      closeOverlay(overlay);
      if (r.confirm || r.input) openDialog({ ...(r.confirm ?? r.input), kind: r.confirm ? "confirm" : "input", values: r.confirm?.values });
      else if (r.ok) notify({ title: r.message ?? "Done", level: "success", timeout: 3000 });
      else notify({ title: "Couldn't do that", body: r.message, level: "error" });
    });
    cx.notify();
  }

  move(step) {
    const n = this.items.length;
    for (let k = 1; k <= n; k++) {
      const i = (this.at + step * k + n * 2) % n;
      if (!this.items[i].separator) { this.at = i; return; }
    }
  }

  render(cx) {
    const t = theme();
    return v_flex().id("hurbie-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.move(1);
        else if (e.key === "up") this.move(-1);
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .children(this.items.map((it, i) => it.separator
        ? div().mx(7).my(4).h(1).flex_none().bg(t.border)
        : h_flex().id(`hm-${i}`).h(30).flex_none().px(8).gap(9).rounded(7).items_center().cursor_pointer().text_color(it.danger ? t.ansi1 : t.foreground)
          .when(i === this.at || this.busy === i || it.selected, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.choose(i, cx))
          .when(it.icon !== null, (e) => e.child(svg(icon(it.icon ?? "repos")).size(14).flex_none().text_color(it.danger ? t.ansi1 : t.muted)))
          .child(div().flex_1().min_w(0).truncate().child(this.busy === i ? "Working…" : it.label))));
  }
}
