// The formatting menu, opened by a right-click in the editor as a popup at the pointer with props
// { role: "menu", start, end } (the selection when it was opened). A choice goes back to the
// editor through a shared value.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, theme, setShared } from "herdr";
import { FORMATS } from "./format.js";

export const MENU_HEIGHT = FORMATS.reduce((n, f) => n + (f ? 30 : 9), 10);

export class FormatMenu {
  init(cx) {
    this.at = -1;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(id) {
    const { start, end, overlay } = props();
    setShared("quick-notes.cmd", { id, start, end, at: Date.now() });
    closeOverlay(overlay);
  }

  move(step) {
    const n = FORMATS.length;
    for (let k = 1; k <= n; k++) {
      const i = (this.at + step * k + n * 2) % n;
      if (FORMATS[i]) { this.at = i; return; }
    }
  }

  render() {
    const t = theme();
    return v_flex().id("notes-format-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.move(1);
        else if (e.key === "up") this.move(-1);
        else if (e.key === "enter" && FORMATS[this.at]) { this.choose(FORMATS[this.at][0]); return; }
        else if (e.key === "escape") { closeOverlay(props().overlay); return; }
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .children(FORMATS.map((f, i) => !f
        ? div().mx(7).my(4).h(1).flex_none().bg(t.border)
        : h_flex().id(`fm-${f[0]}`).h(30).flex_none().px(10).gap(9).items_center().rounded(7).cursor_pointer().text_color(t.foreground)
          .when(i === this.at, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click(() => this.choose(f[0]))
          .child(div().flex_1().min_w(0).truncate().child(f[1]))
          .child(div().text_size(11).text_color(t.dim).child(f[2]))));
  }
}
