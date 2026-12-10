// A file's diff in a tab, side by side as in VS Code: the old file on the left, the new on the right,
// unchanged lines across from each other, removed lines red, added green, blanks where a side has none.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { props, theme, settings, exec, readTextFile, watchFolder, run, spaces, checking, shared, setShared } from "herdr";
import { followFileIcons, fileIcon, isLight } from "./file-icons.js";
import { WHOLE_FILE_LINES, languageOf, syntaxColors, highlightLines, tokenizeLine } from "./syntax.js";

const MAX_ROWS = 20000;
const HEADER = 40;
const GUTTER = 66;
const DIVIDER = 5;
// A monospace character is about this much of the font size wide.
const CHAR_WIDTH = 0.6;
// The whole file as context, so the two sides show all of it.
const WHOLE_FILE = "--unified=1000000";

// What each group compares, as VS Code names it in the tab title.
export const diffTitle = (file) => `${file.name} (${file.group === "staged" ? "Index" : file.untracked ? "Untracked" : file.group === "merge" ? "Merge" : "Working Tree"})`;

// Opens the file's diff in a tab of the active space, or shows the one already open.
export function openDiffTab(repoDir, file) {
  const space = spaces().find((x) => x.active);
  if (!space) return;
  const name = diffTitle(file);
  const open = space.tabs?.find((x) => x.name === name);
  if (open) return run("tab.select", { id: open.id });
  run("tab.new", { space: space.id, name, mod: "hurbie", props: { role: "diff", dir: repoDir, file: { path: file.path, name: file.name, group: file.group, untracked: !!file.untracked, kind: file.kind } } });
}

// A unified diff → rows of { left, right }, each side { n, text, kind } or null where that side has no line.
export function sideBySide(lines) {
  const rows = [];
  let oldN = 0, newN = 0, removed = [], added = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push({ left: removed[i] ?? null, right: added[i] ?? null });
    removed = []; added = [];
  };
  for (const line of lines) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      flush();
      if (rows.length) rows.push({ gap: true });
      oldN = Number(hunk[1]); newN = Number(hunk[2]);
      continue;
    }
    const mark = line[0], text = line.slice(1).replaceAll("\t", "    ");
    if (mark === "-") removed.push({ n: oldN++, text, kind: "removed" });
    else if (mark === "+") added.push({ n: newN++, text, kind: "added" });
    else if (mark === " ") { flush(); rows.push({ left: { n: oldN++, text, kind: "same" }, right: { n: newN++, text, kind: "same" } }); }
  }
  flush();
  return rows;
}

// Where each run of changed rows starts: the stops of the ↑ ↓ arrows.
const changed = (row) => !row.gap && (row.left?.kind === "removed" || row.right?.kind === "added");
export function blockStarts(rows) {
  const starts = [];
  rows.forEach((row, i) => { if (changed(row) && !(i > 0 && changed(rows[i - 1]))) starts.push(i); });
  return starts;
}

async function loadRows(dir, file) {
  if (file.untracked) {
    const text = await readTextFile(`${dir}/${file.path}`).catch(() => null);
    if (text === null) return { note: "Cannot show this file (binary, too large, or unreadable)" };
    if (text.includes("\0")) return { note: "Binary file: no text diff" };
    const lines = text.replace(/\n$/, "").split("\n");
    return { rows: lines.map((l, i) => ({ left: null, right: { n: i + 1, text: l.replaceAll("\t", "    "), kind: "added" } })) };
  }
  const args = ["--no-optional-locks", "diff", "--no-ext-diff", "--no-textconv", "--no-color", WHOLE_FILE, ...(file.group === "staged" ? ["--cached"] : []), "--", file.path];
  const r = await exec("git", args, { cwd: dir, timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git diff failed");
  const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
  if (first < 0) return { note: /^Binary files/m.test(r.stdout) ? "Binary file: no text diff" : "No changes left in this file" };
  // A conflicted file gives a combined diff (@@@), which has no two sides.
  if (all[first].startsWith("@@@")) return { note: "Conflicted file: open it to resolve the conflict" };
  return { rows: sideBySide(all.slice(first)) };
}

// Each side's lines coloured by the file's language: whole sides at once, so a block comment or
// string carries across lines; past WHOLE_FILE_LINES a row is coloured on its own as it's drawn.
function colour(rows, path) {
  const language = languageOf(path);
  for (const key of ["left", "right"]) {
    const cells = rows.map((x) => x[key]).filter(Boolean);
    if (cells.length > WHOLE_FILE_LINES) continue;
    try { highlightLines(cells.map((c) => c.text), language).forEach((runs, i) => (cells[i].runs = runs)); } catch { /* left plain */ }
  }
  return rows;
}

const runsOf = (cell, path) => {
  if (cell.runs) return cell.runs;
  try { return tokenizeLine(cell.text, languageOf(path)).runs; } catch { return [{ text: cell.text, kind: null }]; }
};

export class Diff {
  init(cx) {
    const p = props();
    this.dir = p.dir; this.file = p.file;
    this.rows = null; this.note = null; this.error = null; this.height = 0; this.width = 0;
    this.blocks = []; this.current = -1;
    // The left side's share of the width, the same in every diff tab; the code's shared sideways offset.
    this.split = Number(shared("hurbie.diffSplit")) || 0.5;
    this.scrollX = 0; this.drag = null;
    this.scroll = VirtualListScrollHandle.new();
    if (checking()) return;
    followFileIcons(this, cx);
    this.reload(cx);
    // A change in the repo (an edit, a stage, a commit) redraws the diff.
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(this.dir); } catch { await new Promise((done) => cx.timer.after(5000, done)); }
        this.reload(cx);
      }
    });
  }

  reload(cx) {
    if (this.loading) { this.again = true; return; }
    this.loading = true;
    cx.spawn(async (cx) => {
      do {
        this.again = false;
        try {
          const got = await loadRows(this.dir, this.file);
          const first = this.rows === null;
          this.rows = got.rows ? colour(got.rows.slice(0, MAX_ROWS), this.file.path) : null; this.note = got.note ?? null; this.error = null;
          this.blocks = this.rows ? blockStarts(this.rows) : [];
          this.current = Math.min(this.current, this.blocks.length - 1);
          // Opened at its first change, as VS Code does.
          if (first && this.blocks.length) this.goTo(0);
        }
        catch (e) { this.error = String(e.message ?? e); }
      } while (this.again);
      this.loading = false;
      cx.notify();
    });
  }

  goTo(block) {
    this.current = block;
    this.scroll.scroll_to_item(this.blocks[block], "center");
  }

  // The next or previous change from the one last reached, or from the middle of the view when it was scrolled away.
  step(dir, rowH, cx) {
    if (!this.blocks.length) return;
    const top = this.scroll.offset().y / rowH, middle = top + this.scroll.viewport_size().height / rowH / 2;
    const at = this.blocks[this.current];
    const near = at !== undefined && at >= top - 1 && at <= top + this.scroll.viewport_size().height / rowH;
    let next;
    if (near) next = this.current + dir;
    else if (dir > 0) next = this.blocks.findIndex((x) => x > middle);
    else next = this.blocks.findLastIndex((x) => x < middle);
    if (next < 0 || next >= this.blocks.length) next = dir > 0 ? 0 : this.blocks.length - 1;
    this.goTo(next);
    cx.notify();
  }

  // Both sides scroll sideways together, up to the longest line.
  scrollSideways(event, size, cx) {
    const dx = event.delta.x || (event.modifiers?.shift ? event.delta.y : 0);
    if (!dx) return;
    const max = Math.max(0, this.longest * size * CHAR_WIDTH - Math.min(this.leftW, this.rightW) + GUTTER + 24);
    const next = Math.min(max, Math.max(0, this.scrollX - dx));
    if (next !== this.scrollX) { this.scrollX = next; cx.notify(); }
  }

  side(cell, t, size, syntax, width) {
    const tint = cell?.kind === "removed" ? t.ansi1 + "26" : cell?.kind === "added" ? t.ansi2 + "26" : null;
    return h_flex().w(width).flex_none().h_full().items_center().overflow_hidden()
      .when(!cell, (e) => e.bg(t.raised + "80"))
      .when(Boolean(tint), (e) => e.bg(tint))
      .child(div().w(52).flex_none().pr(10).text_right().text_color(t.dim).text_size(size - 1).child(cell ? String(cell.n) : ""))
      .child(div().w(14).flex_none().text_color(cell?.kind === "removed" ? t.ansi1 : t.ansi2).child(cell?.kind === "removed" ? "-" : cell?.kind === "added" ? "+" : ""))
      .child(!cell ? div().flex_1() : h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden()
        .child(h_flex().flex_none().ml(-this.scrollX).whitespace_nowrap()
          .children(runsOf(cell, this.file.path).map((run) => div().flex_none().whitespace_nowrap().text_color(syntax[run.kind] ?? t.foreground).child(run.text || " ")))));
  }

  render() {
    const t = theme(), size = settings().font_size ?? 13, rowH = Math.round(size * 1.5), syntax = syntaxColors(t);
    const rows = this.rows ?? [];
    const added = rows.filter((x) => x.right?.kind === "added").length, removed = rows.filter((x) => x.left?.kind === "removed").length;
    const arrow = (id, glyph, tip, dir) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover)).tooltip(tip)
      .on_click((_e, cx) => this.step(dir, rowH, cx)).child(svg(`mods/hurbie/icons/${glyph}.svg`).size(14));
    const header = h_flex().h(HEADER).flex_none().px(14).gap(8).items_center().border_b_1().border_color(t.border).bg(t.chrome)
      .when(Boolean(this.fileIcons), (e) => e.child(image(fileIcon(this.fileIcons, this.file.path, { light: isLight(t.background) })).size(16).flex_none()))
      .child(div().flex_none().text_size(13).font_medium().child(diffTitle(this.file)))
      .child(div().min_w(0).flex_1().truncate().text_size(11.5).text_color(t.dim).child(`${this.file.path}`))
      .when(added > 0, (e) => e.child(div().flex_none().text_size(12).text_color(t.ansi2).child(`+${added}`)))
      .when(removed > 0, (e) => e.child(div().flex_none().text_size(12).text_color(t.ansi1).child(`−${removed}`)))
      .when(this.blocks.length > 0, (e) => e
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${this.current >= 0 ? this.current + 1 : "–"} of ${this.blocks.length}`))
        .child(arrow("diff-prev", "arrow-up", "Previous change", -1))
        .child(arrow("diff-next", "arrow-down", "Next change", 1)))
      .child(h_flex().id("diff-refresh").size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover)).tooltip("Reload the diff")
        .on_click((_e, cx) => this.reload(cx)).child(svg("mods/hurbie/icons/refresh.svg").size(14)));
    const root = v_flex().id("diff-root").size_full().bg(t.background).text_color(t.foreground)
      .on_size_change((s, cx) => {
        const zoom = settings().zoom ?? 1, h = s.height / zoom, w = s.width / zoom;
        if (Math.abs(h - this.height) > 0.5 || Math.abs(w - this.width) > 0.5) { this.height = h; this.width = w; cx.notify(); }
      })
      // Dragging the divider: followed across the window until the button is let go.
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button !== "left") { this.drag = null; return; }
        const zoom = settings().zoom ?? 1;
        this.split = Math.min(0.85, Math.max(0.15, this.drag.split + (e.position.x - this.drag.x) / zoom / Math.max(1, this.width - DIVIDER)));
        cx.notify();
      })
      .on_window_mouse_up("left", () => { if (this.drag) { this.drag = null; setShared("hurbie.diffSplit", this.split); } })
      .child(header);
    const message = (text, color) => root.child(div().p(16).text_size(12.5).text_color(color).child(text));
    if (this.error) return message(this.error, t.ansi1);
    if (!this.rows) return message(this.note ?? "Loading the diff…", t.dim);
    if (!rows.length) return message("No changes left in this file", t.dim);
    const listH = Math.max(0, this.height - HEADER);
    this.leftW = Math.floor((this.width - DIVIDER) * this.split); this.rightW = Math.max(0, this.width - DIVIDER - this.leftW);
    this.longest = rows.reduce((n, x) => Math.max(n, x.left?.text.length ?? 0, x.right?.text.length ?? 0), 0);
    // Rows can't take clicks (a virtual list rebuilds them every frame), so they only draw the
    // line, and one handle over the whole list, at the same place, takes the drag.
    const divider = () => div().w(DIVIDER).h_full().flex_none().flex().justify_center().child(div().w(1).h_full().bg(this.drag ? t.accent : t.border));
    const handle = div().id("diff-divider").absolute().top(0).left(this.leftW).w(DIVIDER).h(listH).cursor_col_resize()
      .hover((s) => s.bg(t.accent + "40"))
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.drag = { x: e.position.x, split: this.split }; cx.notify(); });
    return root.child(div().id("diff-body").relative().h(listH).flex_none().on_scroll_wheel((e, cx) => this.scrollSideways(e, size, cx)).font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
      .child(v_virtual_list("diff-rows", rows.length, rowH, (i) => String(i), (range) => {
        const out = [];
        for (let i = range.start; i < range.end; i++) {
          const row = rows[i];
          if (row.gap) { out.push(div().h(rowH).flex_none().w_full().bg(t.raised).border_y_1().border_color(t.border)); continue; }
          const current = this.current >= 0 && i === this.blocks[this.current];
          out.push(h_flex().h(rowH).flex_none().w_full()
            .child(this.side(row.left, t, size, syntax, this.leftW))
            .child(divider())
            .child(this.side(row.right, t, size, syntax, this.rightW))
            .when(current, (e) => e.border_t_1().border_color(t.accent)));
        }
        return out;
      }).track_scroll(this.scroll).size_full())
      .child(handle));
  }
}
