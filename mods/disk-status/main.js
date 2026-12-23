// Disk status for the status bar: how full the home disk is and how much is free, read with df every POLL_MS.
// Click: the Disk panel with the largest folders. The block is as wide as its content.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, run, theme, home, props, window as appWindow, checking } from "herdr";

const POLL_MS = 10000;
const TIMEOUT_MS = 3000;
// The theme has no orange: same warning color as the Disk panel.
const WARNING_ORANGE = "#f0883e";
const BAR_PAD_W = 8; // the bar's left and right padding

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export default class DiskStatus extends View {
  init(_props, cx) {
    this.disk = null; // {total, used, free}
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(POLL_MS, (cx) => {
      if (appWindow()?.visible === false) return;
      this.refresh(cx);
    });
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      const result = await exec("df", ["-B1", "--output=size,used,avail", home()], { timeout: TIMEOUT_MS }).catch(() => null);
      const numbers = result?.stdout?.trim().split("\n").pop()?.trim().split(/\s+/).map(Number);
      if (!numbers || numbers.length < 3 || numbers.some(Number.isNaN)) return;
      const [total, used, free] = numbers;
      this.disk = { total, used, free };
      cx.notify();
    });
  }

  // The content was measured: fit the layout block (`block` in the props, else "disk-status") to it.
  fitBlock(contentWidth) {
    const px = Math.ceil(contentWidth) + BAR_PAD_W;
    if (this.blockPx === px) return;
    this.blockPx = px;
    run("layout.resize", { id: props()?.block ?? "disk-status", px });
  }

  openPanel() {
    run("layout.select", { stack: "panel-body", child: "disk" });
    run("layout.show", { id: "panel" });
  }

  render() {
    const t = theme();
    const bar = h_flex().size_full().px(4).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8);
    if (!this.disk) return bar;
    const { total, used, free } = this.disk;
    // Same percent as df: reserved blocks don't count as usable.
    const percent = Math.ceil((used / (used + free)) * 100);
    const color = percent >= 90 ? t.blocked : percent >= 80 ? WARNING_ORANGE : t.foreground;
    const tip = `Disk ${percent}% full: ${formatBytes(used)} used of ${formatBytes(total)}, ${formatBytes(free)} free`
      + "\nClick to see what takes the space";
    return bar.child(
      h_flex().id("disk-status").flex_none().gap(6).items_center().h(24).px(8).rounded(7).cursor_pointer()
        .hover((el) => el.bg("#1b1d20"))
        .tooltip(tip)
        .on_size_change((size) => this.fitBlock(size.width))
        .on_click(() => this.openPanel())
        .child(svg("mods/disk-status/icons/disk.svg").size(14).flex_none().text_color(color))
        .child(div().text_color(color).font_semibold().child(`${percent}%`))
        .child(div().text_color(t.dim).child(`${formatBytes(free)} free`)),
    );
  }
}
