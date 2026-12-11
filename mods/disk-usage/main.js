// Disk panel: how full the disk is, then the hurbie folders, the cache folders and the largest folders in home, to see what to delete.
// Read only: it never deletes anything. A scan takes a couple of minutes, so the last one is kept and redone when older than STALE_MS.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, window, checking, run } from "herdr";
import { scan } from "./scan.js";

const STALE_MS = 6 * 3600 * 1000, CHECK_MS = 30 * 60 * 1000;
const BIG_BYTES = 10 * 1024 ** 3, OLD_DAYS = 30;
const ICON = (name) => `mods/disk-usage/icons/${name}.svg`;
// The theme has no orange: same warning color as the hurbie mod.
const WARNING_ORANGE = "#f0883e";

const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(`disk:${key}`)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`disk:${key}`, JSON.stringify(value)); } catch { /* storage may be blocked */ } },
};

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function formatAge(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

const daysSince = (seconds) => (Date.now() / 1000 - seconds) / 86400;

// A new Claude tab, started next to the folder (not inside it), that must ask before deleting anything.
function askClaudeToDelete(r) {
  const task = `Delete the folder ${r.path} (${formatBytes(r.bytes)}) to free disk space. `
    + "Before deleting anything: show me what it contains and its size, tell me if something still uses it "
    + "(for hurbie folders, whether a hurbie context, a running container or another folder depends on it), "
    + "then ask me for permission. Do not delete anything until I say yes.";
  run("tab.new", { name: `delete ${r.label}`, folder: r.path.split("/").slice(0, -1).join("/") || "/", argv: ["claude"], task });
}

export default class DiskUsage extends View {
  init(_props, cx) {
    this.data = store.get("scan", null);
    this.folded = new Set(store.get("folded", []));
    this.scanning = false; this.error = null;
    if (checking()) return;
    if (this.isStale()) this.rescan(cx);
    cx.timer.every(CHECK_MS, (cx) => { if (this.isStale() && window()?.visible) this.rescan(cx); });
  }

  isStale() { return !this.data || Date.now() - this.data.at * 1000 > STALE_MS; }

  rescan(cx) {
    if (this.scanning) return;
    this.scanning = true; this.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try { this.data = await scan(); store.set("scan", this.data); }
      catch (error) { this.error = String(error.message ?? error); }
      this.scanning = false; cx.notify();
    });
  }

  toggle(key, cx) {
    if (this.folded.has(key)) this.folded.delete(key); else this.folded.add(key);
    store.set("folded", [...this.folded]); cx.notify();
  }

  // ---- render

  diskCard(t) {
    const { total, used, free } = this.data.disk, percent = Math.round((used / total) * 100);
    const color = percent >= 90 ? t.blocked : percent >= 80 ? WARNING_ORANGE : t.accent;
    const hint = percent >= 90 ? "Almost full: free some space now." : percent >= 80 ? "Getting full: plan a cleanup." : null;
    return v_flex().mx(2).mb(6).p(10).gap(6).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().justify_between()
        .child(div().font_semibold().child(`${formatBytes(used)} used of ${formatBytes(total)}`))
        .child(div().text_color(color).font_semibold().child(`${percent}%`)))
      .child(div().h(6).w_full().rounded(3).bg(t.raised).overflow_hidden()
        .child(div().h_full().rounded(3).bg(color).w(`${percent}%`)))
      .child(div().text_size(12).text_color(t.muted).child(`${formatBytes(free)} free`))
      .when(Boolean(hint), (el) => el.child(div().text_size(12).text_color(color).child(hint)));
  }

  sectionHeader(t, key, title, bytes) {
    const open = !this.folded.has(key);
    return h_flex().id(`disk-head-${key}`).gap(6).px(8).pt(10).pb(4).items_center().cursor_pointer()
      .on_click((_e, cx) => this.toggle(key, cx))
      .child(svg(`mods/sidebar/icons/chevron-${open ? "down" : "right"}.svg`).size(12).text_color(t.muted))
      .child(div().flex_1().text_size(12).font_semibold().text_color(t.muted).child(title))
      .when(bytes != null, (el) => el.child(div().text_size(12).text_color(t.muted).child(formatBytes(bytes))));
  }

  // One folder: name, a tag (age, reclaimable, no context), its size and a bar against the biggest one in its list.
  row(t, id, r, max, warnOld) {
    const old = warnOld && r.changed && daysSince(r.changed) >= OLD_DAYS;
    const tag = r.orphan ? "no hurbie context" : r.reclaimable != null ? `${formatBytes(r.reclaimable)} reclaimable · ${r.count}`
      : r.changed ? (old ? `unused ${Math.floor(daysSince(r.changed))}d` : `${formatAge(Date.now() - r.changed * 1000)} ago`) : "";
    const warn = r.orphan || old;
    return v_flex().id(id).px(10).py(4).gap(3).rounded(6).hover((s) => s.bg(t.hover))
      .when(Boolean(r.path), (el) => el.tooltip(r.path))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().child(r.label))
        .child(div().flex_none().text_size(11).text_color(warn ? WARNING_ORANGE : t.dim).child(tag))
        .child(div().flex_none().w(64).text_right().text_color(r.bytes >= BIG_BYTES ? WARNING_ORANGE : t.foreground).child(formatBytes(r.bytes)))
        // Docker rows have no folder to delete.
        .child(r.path
          ? h_flex().id(`${id}-delete`).size(22).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
              .text_color(t.dim).hover((s) => s.bg(t.raised).text_color(t.blocked)).tooltip("Ask Claude to delete this folder")
              .on_click(() => askClaudeToDelete(r)).child(svg(ICON("trash")).size(13))
          : div().size(22).flex_none()))
      .child(div().h(3).w_full().rounded(2).bg(t.raised)
        .child(div().h_full().rounded(2).bg(r.bytes >= BIG_BYTES ? WARNING_ORANGE : t.accent).w(`${max ? Math.max(1, (r.bytes / max) * 100) : 0}%`)));
  }

  rows(t, key, list, warnOld) {
    const max = Math.max(0, ...list.map((r) => r.bytes));
    return v_flex().children(list.map((r, i) => this.row(t, `disk-${key}-${i}`, r, max, warnOld)));
  }

  section(t, key, title, list, warnOld) {
    return v_flex()
      .child(this.sectionHeader(t, key, title, null))
      .when(!this.folded.has(key), (el) => el.child(this.rows(t, key, list, warnOld)));
  }

  hurbieSection(t) {
    const groups = this.data.hurbie.filter((g) => g.rows.length);
    return v_flex()
      .child(this.sectionHeader(t, "hurbie", "Hurbie", null))
      .when(!this.folded.has("hurbie"), (el) => el.children(groups.map((g) => {
        const key = `hurbie-${g.title}`;
        return v_flex().pl(8)
          .child(this.sectionHeader(t, key, g.title, g.bytes))
          // Only contexts and bags have a meaningful last use; other folders' times only change when entries are added.
          .when(!this.folded.has(key), (inner) => inner.child(this.rows(t, key, g.rows, g.title === "Contexts" || g.title === "Bags")));
      })));
  }

  iconButton(id, t, icon, spinning, onClick) {
    const glyph = svg(icon).size(15);
    return h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx))
      .child(spinning ? glyph.spin(900) : glyph);
  }

  render() {
    const t = theme();
    const status = this.scanning ? "scanning…" : this.data ? `scanned ${formatAge(Date.now() - this.data.at * 1000)} ago` : "";
    // Same card and header as the other panel mods (QRSPI, Notes).
    return v_flex().id("disk-root").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background)
      .border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg(ICON("disk")).size(15).text_color(t.muted))
        .child(div().font_semibold().child("Disk"))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(status))
        .child(this.iconButton("disk-refresh", t, ICON("refresh"), this.scanning, (cx) => this.rescan(cx))))
      .child(div().id("disk-scroll").flex_1().min_h(0).overflow_y_scrollbar().p(8)
        .when(Boolean(this.error), (el) => el.child(div().p(8).text_color(t.blocked).child(`Scan failed: ${this.error}`)))
        .child(!this.data
          ? div().p(8).text_color(t.muted).child(this.scanning ? "Measuring folders: this takes a couple of minutes." : "No scan yet.")
          : v_flex()
              .child(this.diskCard(t))
              .child(this.hurbieSection(t))
              .child(this.section(t, "caches", "Caches", this.data.caches, false))
              .child(this.section(t, "largest", "Largest in home", this.data.largest, false))
              .child(div().px(10).pt(12).pb(4).text_size(11).text_color(t.dim)
                .child(`Orange: over ${formatBytes(BIG_BYTES)}, or a hurbie folder unused for ${OLD_DAYS}+ days. Hover a row for its path. Nothing is deleted here.`))));
  }
}
