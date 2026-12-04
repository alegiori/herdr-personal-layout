// Quick Notes: rapid notes in a side panel. The list shows the saved notes, newest first; "+"
// starts a new one and opens it ready to type. Each note is a markdown file in data/quick-notes/,
// with its dates in a frontmatter block, saved as you type; Preview renders the markdown.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, TextView, InputState, Input, Scrollbar } from "gpui-base";
import { theme, appHome, exec, writeTextFile, readTextFile, checking, shared, openOverlay, props } from "herdr";
import { applyFormat } from "./format.js";
import { parseBlocks, joinBlocks, onEnter, slashAt, slashItems, applySlash, applySlashAt } from "./blocks.js";
import { FormatMenu, MENU_HEIGHT } from "./menu.js";

const ICON = (name) => `mods/better-sidebar/icons/${name}.svg`;
const GRAPH = (name) => `mods/quick-notes/icons/${name}.svg`;
const SAVE_DELAY_MS = 500;

const ago = (ms) => {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return new Date(ms).toLocaleDateString();
};
const stamp = (ms) => new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortStamp = (ms) => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const MARK = "@@@NOTE@@@";

// `---\ncreated: <iso>\nupdated: <iso>\n---\n<markdown>`
const oneLine = (v) => (v ?? "").replace(/\s+/g, " ").trim();
const toFile = (n) => `---\n${oneLine(n.title) ? `title: ${oneLine(n.title)}\n` : ""}created: ${new Date(n.created).toISOString()}\nupdated: ${new Date(n.updated).toISOString()}\n---\n${n.text}`;
function fromFile(id, raw) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  const meta = {};
  for (const line of (m ? m[1] : "").split("\n")) { const kv = /^(\w+):\s*(.*)$/.exec(line); if (kv) meta[kv[1]] = kv[2].trim(); }
  const time = (v) => (Number.isFinite(Date.parse(v)) ? Date.parse(v) : Date.now());
  return { id, title: meta.title ?? "", text: m ? m[2] : raw, created: time(meta.created), updated: time(meta.updated ?? meta.created), raw };
}
const titleOf = (text) => (text.split("\n").find((l) => l.trim())?.trim() ?? "").replace(/^#{1,6}\s+/, "");
// The title typed for the note, else its first line.
const nameOf = (n) => oneLine(n.title) || titleOf(n.text);
// Blocks that can't be joined with their neighbours as text.
const isCode = (block) => /^```/.test(block);
const isDivider = (block) => /^(-{3,}|\*{3,}|_{3,})$/.test(block.trim());
// Keys that cross into the next block at a block's edge (onBlockKeyUp).
const BLOCK_KEYS = ["up", "down", "left", "right", "backspace", "delete"];

class Notes {
  init(cx) {
    this.cmdSeen = shared("quick-notes.cmd")?.at;
    this.notes = []; this.openId = null; this.loaded = false;
    this.blocks = []; this.active = null; this.slashAt = 0; this.slashClosed = false;
    this.dir = `${appHome()}/data/quick-notes`;
    // One textarea, moved onto whichever block is being edited; the other blocks are drawn rendered.
    this.editor = TextareaState.new({ placeholder: "Type / for commands", rows: 1 });
    this.editor.set_auto_grow(1, 40);
    this.editor.on("change", (_e, cx) => this.blockChanged(cx));
    this.titleInput = InputState.new({ placeholder: "Title" });
    this.titleInput.on("change", (_e, cx) => this.touch(cx));
    this.titleInput.on("submit", (_e, cx) => this.activate(this.blocks.length ? 0 : this.insertBlock(0, ""), cx, "start"));
    this.handle = cx.focus_handle();
    if (checking()) return;
    this.load(cx);
    // Refresh the "5m" labels.
    cx.timer.every(60000, (cx) => cx.notify());
  }

  // ---- storage

  async load(cx) {
    await exec("mkdir", ["-p", this.dir]).catch(() => {});
    await this.migrate();
    const r = await exec("bash", ["-c", `cd "$1" && for f in *.md; do [ -e "$f" ] || continue; printf '%s %s\\n' "${MARK}" "$f"; cat "$f"; printf '\\n'; done`, "x", this.dir]).catch(() => null);
    this.notes = (r?.stdout ?? "").split(`${MARK} `).slice(1).map((chunk) => {
      const nl = chunk.indexOf("\n"), name = chunk.slice(0, nl), body = chunk.slice(nl + 1).replace(/\n$/, "");
      return fromFile(name.replace(/\.md$/, ""), body);
    });
    this.loaded = true;
    cx.notify();
  }

  // Notes kept by the first version in one notes.json become files.
  async migrate() {
    const old = `${this.dir}/notes.json`, raw = await readTextFile(old).catch(() => null);
    if (raw === null) return;
    try {
      for (const n of JSON.parse(raw)) {
        const note = { id: n.id, text: n.text ?? "", created: n.created ?? Date.now(), updated: n.updated ?? Date.now() };
        await writeTextFile(`${this.dir}/${note.id}.md`, toFile(note), null).catch(() => {});
      }
      await exec("mv", [old, `${old}.migrated`]);
    } catch { /* an unreadable old file stays where it is */ }
  }

  sorted() { return [...this.notes].sort((a, b) => b.updated - a.updated); }

  async persist(note, cx) {
    if (note.saving) { note.pending = true; return; }
    note.saving = true; cx.notify();
    try {
      do {
        note.pending = false;
        const text = toFile(note);
        try { await writeTextFile(`${this.dir}/${note.id}.md`, text, note.raw ?? null); note.raw = text; }
        catch {
          // The file changed or appeared under us: write over it with what is on screen.
          note.raw = await readTextFile(`${this.dir}/${note.id}.md`).catch(() => null); note.pending = true;
        }
      } while (note.pending);
    } finally { note.saving = false; cx.notify(); }
  }

  // The note's title and text follow the blocks; saved shortly after the last change.
  touch(cx) {
    const note = this.notes.find((n) => n.id === this.openId);
    if (!note || this.settingValue) return;
    const text = joinBlocks(this.blocks), title = this.titleInput.value();
    if (text === note.text && title === note.title) return;
    note.text = text; note.title = title; note.updated = Date.now();
    const gen = (this.saveGen = (this.saveGen ?? 0) + 1);
    cx.timer.after(SAVE_DELAY_MS, (cx) => { if (gen === this.saveGen) this.persist(note, cx); });
    cx.notify();
  }

  blockChanged(cx) {
    if (this.settingValue || this.active === null) return;
    const before = this.blocks[this.active] ?? "", now = this.editor.value(), caret = this.editor.selected_range().start;
    // A newline typed at the caret is Enter, whichever way the key reached the textarea: undo it and
    // do what Enter does in a block.
    if (now.length === before.length + 1 && now[caret - 1] === "\n" && now.slice(0, caret - 1) + now.slice(caret) === before) {
      this.setEditor(before, caret - 1);
      if (this.handleEnter(before, caret - 1, cx)) return;
      this.setEditor(now, caret);
    }
    this.blocks[this.active] = now;
    this.slashClosed = false; this.slashAt = 0;
    this.touch(cx);
  }

  // ---- actions

  add(cx) {
    const d = new Date(), pad = (n) => String(n).padStart(2, "0");
    const note = { title: "", id: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}-${Math.random().toString(36).slice(2, 6)}`, text: "", created: Date.now(), updated: Date.now() };
    this.notes.push(note);
    this.open(note.id, cx);
  }

  open(id, cx) {
    const note = this.notes.find((n) => n.id === id);
    if (!note) return;
    this.openId = id; this.active = null;
    this.blocks = parseBlocks(note.text);
    this.settingValue = true; this.titleInput.set_value(note.title ?? ""); this.settingValue = false;
    // A new note starts on its title.
    if (!note.text) { this.titleInput.focus(); cx.timer.after(200, () => this.titleInput.focus()); }
    cx.notify();
  }

  close(cx) {
    this.finish(cx);
    const note = this.notes.find((n) => n.id === this.openId);
    // An empty note is not kept.
    if (note && !note.text.trim() && !oneLine(note.title)) this.drop(note.id, cx);
    this.openId = null;
    cx.notify();
  }

  drop(id, cx) {
    this.notes = this.notes.filter((n) => n.id !== id);
    this.saveGen = (this.saveGen ?? 0) + 1;
    if (this.openId === id) this.openId = null;
    exec("rm", ["-f", `${this.dir}/${id}.md`]).catch(() => {});
    cx.notify();
  }

  // Applies a formatting choice to the selection it was made on, inside the block being edited.
  format(id, start, end, cx) {
    if (this.active === null) return;
    const text = this.editor.value(), r = applyFormat(id, text, Math.min(start, text.length), Math.min(end, text.length));
    if (r.text !== text) this.editor.set_value(r.text);
    this.editor.set_selected_range({ start: r.start, end: r.end });
    this.editor.focus();
    cx.notify();
  }

  // ---- blocks

  insertBlock(at, text) { this.blocks.splice(at, 0, text); return at; }

  // Puts the textarea on block `i`, the caret at its end, start, or at a given offset.
  activate(i, cx, where = "end") {
    if (i < 0 || i >= this.blocks.length) return;
    this.active = i; this.slashClosed = false; this.slashAt = 0;
    this.setEditor(this.blocks[i]);
    cx.timer.after(60, (cx) => {
      if (this.active !== i) return;
      const length = this.editor.value().length, at = where === "start" ? 0 : typeof where === "number" ? Math.min(where, length) : length;
      this.editor.focus(); this.editor.set_selected_range({ start: at, end: at }); this.settle(); cx.notify();
    });
    cx.notify();
  }

  setEditor(text, caret) {
    this.settingValue = true; this.editor.set_value(text); this.settingValue = false;
    if (caret !== undefined) this.editor.set_selected_range({ start: caret, end: caret });
  }

  // Leaves editing: empty blocks go, the note is saved, everything shows rendered.
  finish(cx) {
    if (this.active === null) return;
    this.active = null;
    this.blocks = this.blocks.filter((b) => b.trim());
    this.touch(cx);
    this.saveGen = (this.saveGen ?? 0) + 1;
    const note = this.notes.find((n) => n.id === this.openId);
    if (note) this.persist(note, cx);
    cx.notify();
  }

  // A click below the last block: a new empty one, unless the last is already empty.
  appendBlock(cx) {
    const last = this.blocks.length - 1;
    if (last >= 0 && !this.blocks[last].trim()) return this.activate(last, cx);
    this.activate(this.insertBlock(this.blocks.length, ""), cx);
  }

  // Backspace at the start of block `i`: joins it onto the block above. A divider is removed instead,
  // and a code block isn't joined: the caret only moves up.
  joinUp(i, cx) {
    const above = this.blocks[i - 1], text = this.blocks[i];
    if (isDivider(text)) { this.blocks.splice(i, 1); this.activate(i - 1, cx, "end"); }
    else if (isDivider(above)) { this.blocks.splice(i - 1, 1); this.activate(i - 1, cx, "start"); }
    else if (isCode(above) || isCode(text)) this.activate(i - 1, cx, "end");
    else { this.blocks.splice(i - 1, 2, above + text); this.activate(i - 1, cx, above.length); }
    this.touch(cx);
  }

  // Delete at the end of block `i`: joins the block below onto it, with the same exceptions.
  joinDown(i, cx) {
    const text = this.blocks[i], below = this.blocks[i + 1];
    if (isDivider(text)) { this.blocks.splice(i, 1); this.activate(i, cx, "start"); }
    else if (isDivider(below)) { this.blocks.splice(i + 1, 1); this.activate(i, cx, text.length); }
    else if (isCode(text) || isCode(below)) this.activate(i + 1, cx, "start");
    else { this.blocks.splice(i, 2, text + below); this.activate(i, cx, text.length); }
    this.touch(cx);
  }

  slashList() {
    if (this.active === null || this.slashClosed) return [];
    const at = slashAt(this.blocks[this.active] ?? "", this.editor.selected_range().start);
    return at ? slashItems(at.query).slice(0, 8) : [];
  }

  // The `/name` before the caret becomes the choice, wherever it is in the block.
  chooseSlash(id, cx) {
    const i = this.active, text = this.blocks[i] ?? "", caret = this.editor.selected_range().start, at = slashAt(text, caret);
    const r = at ? applySlashAt(id, text, at.from, caret) : applySlash(id);
    this.blocks[i] = r.text; this.setEditor(r.text, r.caret);
    this.editor.focus();
    if (r.insert) {
      this.insertBlock(i + 1, r.insert);
      // Into the new code block, between its fences; after a divider, the caret stays here.
      if (r.insert.startsWith("```")) this.activate(i + 1, cx, 4);
    } else if (r.after) this.activate(this.insertBlock(i + 1, ""), cx, "start");
    this.touch(cx); cx.notify();
  }

  // Enter in the block (`text` before it, caret at `pos`): choose from the / menu, continue or end a
  // list, or split the block. False leaves the textarea's own newline (inside a code fence).
  handleEnter(text, pos, cx) {
    const i = this.active, items = this.slashList();
    if (items.length) { this.chooseSlash(items[Math.min(this.slashAt, items.length - 1)][0], cx); return true; }
    const r = onEnter(text, pos);
    if (r.kind === "default") return false;
    if (r.kind === "split") {
      this.blocks[i] = r.before; this.setEditor(r.before);
      this.activate(this.insertBlock(i + 1, r.after), cx, "start");
    } else {
      this.blocks[i] = r.text; this.setEditor(r.text, r.caret);
      // An empty list item ends the list: the next thing typed is a new block.
      if (r.ended && r.text.trim()) this.activate(this.insertBlock(i + 1, ""), cx);
    }
    this.touch(cx); cx.notify();
    return true;
  }

  // Keys in the block being edited (called from the panel's key handler): the / menu's Tab and
  // Escape, and Enter. True when it took the key.
  onBlockKey(e, cx) {
    if (this.active === null) return false;
    const text = this.editor.value(), { start, end } = this.editor.selected_range();
    const items = this.slashList(), stop = () => { cx.stop_propagation(); return true; };
    if (items.length) {
      if (e.key === "tab") { this.chooseSlash(items[Math.min(this.slashAt, items.length - 1)][0], cx); return stop(); }
      if (e.key === "escape") { this.slashClosed = true; cx.notify(); return stop(); }
    }
    if (e.key === "enter" && !e.modifiers.shift && !e.modifiers.control && start === end) {
      return this.handleEnter(text, start, cx) ? stop() : false;
    }
    return false;
  }

  // Where the caret and text were after the last key, click or block change.
  settle() {
    const { start, end } = this.editor.selected_range();
    this.settled = { block: this.active, text: this.editor.value(), start, end };
  }

  // The arrows, Backspace and Delete, once the textarea has had them (it keeps their key-down for
  // itself). They move through the block's rows as usual; pressed again at its edge, when they
  // changed nothing, they cross into the next block, so the note reads as one text.
  onBlockKeyUp(e, cx) {
    if (this.active === null) return;
    const text = this.editor.value(), { start, end } = this.editor.selected_range(), i = this.active, was = this.settled;
    const unchanged = was && was.block === i && was.text === text && was.start === start && was.end === end;
    this.settle();
    if (e.modifiers.shift || e.modifiers.control || e.modifiers.alt || !BLOCK_KEYS.includes(e.key)) return;
    const items = this.slashList();
    if (items.length) {
      if (e.key !== "up" && e.key !== "down") return;
      this.slashAt = (this.slashAt + (e.key === "down" ? 1 : items.length - 1)) % items.length;
      // ↑ / ↓ moved the caret in "/name": back to its end.
      this.editor.set_selected_range({ start: text.length, end: text.length });
      this.settle();
      cx.notify();
      return;
    }
    if (!unchanged || start !== end) return;
    const first = i === 0, last = i === this.blocks.length - 1;
    if (e.key === "up" && !first) this.activate(i - 1, cx, "end");
    else if (e.key === "down" && !last) this.activate(i + 1, cx, "start");
    else if (e.key === "left" && start === 0 && !first) this.activate(i - 1, cx, "end");
    else if (e.key === "right" && end === text.length && !last) this.activate(i + 1, cx, "start");
    else if (e.key === "backspace" && start === 0 && !first) {
      if (text === "") { this.blocks.splice(i, 1); this.activate(i - 1, cx, "end"); this.touch(cx); }
      else this.joinUp(i, cx);
    } else if (e.key === "delete" && end === text.length && !last) this.joinDown(i, cx);
  }

  openFormatMenu() {
    const { start, end } = this.editor.selected_range();
    openOverlay({ mod: "quick-notes", kind: "popup", at: "pointer", width: 230, height: MENU_HEIGHT, props: { role: "menu", start, end } });
  }

  checkCommand(cx) {
    const c = shared("quick-notes.cmd");
    if (!c || c.at === this.cmdSeen) return;
    this.cmdSeen = c.at;
    // The editor can't be changed during render: apply it right after.
    cx.timer.after(0, (cx) => this.format(c.id, c.start, c.end, cx));
  }

  copy(cx) {
    const note = this.notes.find((n) => n.id === this.openId);
    if (note) cx.write_to_clipboard(note.text);
  }

  // ---- drawing

  iconButton(id, path, onClick, t, tone) {
    return h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(7).cursor_pointer().text_color(tone ?? t.muted)
      .hover((s) => s.bg(t.hover)).on_click(onClick).child(svg(path).size(15));
  }

  // Delete from the list: the first click asks, the second deletes; the question lapses after 3 seconds.
  deleteButton(n, t) {
    const asking = this.askId === n.id;
    return h_flex().id(`note-del-${n.id}`).flex_none().h(26).items_center().justify_center().rounded(6).cursor_pointer()
      .when(asking, (e) => e.px(8).bg(t.ansi1).text_color(t.background).text_size(11).font_medium().child("Delete?"))
      .when(!asking, (e) => e.w(26).text_color(t.dim).hover((s) => s.bg(t.raised).text_color(t.ansi1)).child(svg(GRAPH("trash")).size(14)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (asking) { this.askId = null; this.drop(n.id, cx); return; }
        this.askId = n.id;
        cx.timer.after(3000, (cx) => { if (this.askId === n.id) { this.askId = null; cx.notify(); } });
        cx.notify();
      });
  }

  renderList(t) {
    const list = this.sorted();
    return v_flex().size_full().min_h(0)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Notes"))
        .when(list.length > 0, (e) => e.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(String(list.length))))
        .child(div().flex_1())
        .child(h_flex().id("note-add").h(28).px(10).gap(6).items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium().cursor_pointer()
          .hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.add(cx))
          .child(svg(ICON("plus")).size(13)).child("New")))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("notes-list").absolute().inset_0().overflow_y_scroll().p(8).gap(4)
          .children(list.map((n) => h_flex().id(`note-${n.id}`).flex_none().px(10).py(10).gap(8).items_center().rounded(8).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.open(n.id, cx))
            .child(v_flex().flex_1().min_w(0).gap(2)
              .child(div().truncate().text_size(16).font_medium().text_color(t.foreground).child(nameOf(n) || "Untitled")))
            .child(v_flex().flex_none().items_end().gap(1).pt(1).child(div().text_size(10.5).text_color(t.muted).child(ago(n.updated))).child(div().text_size(10).text_color(t.dim).child(new Date(n.updated).toLocaleDateString(undefined, { day: "numeric", month: "short" }))))
            .child(this.deleteButton(n, t))))
          .when(this.loaded && !list.length, (e) => e.child(div().p(14).text_color(t.dim).child("No notes yet. Press New to write one."))))
        .child(Scrollbar.vertical("notes-list").absolute().inset_0()));
  }

  renderEditor(t) {
    const note = this.notes.find((n) => n.id === this.openId);
    return v_flex().size_full().min_h(0)
      .child(h_flex().h(42).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
        .child(this.iconButton("note-back", GRAPH("back"), (_e, cx) => this.close(cx), t))
        .child(div().id("note-title-box").flex_1().min_w(0)
          .child(Input.new(this.titleInput).w_full().h(30).px(4).text_size(14).font_semibold().text_color(t.foreground)))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).pr(2).child(shortStamp(note?.updated ?? Date.now())))
        .when(this.active !== null, (e) => e.child(h_flex().id("note-done").h(24).px(8).items_center().rounded(6).text_size(11).cursor_pointer().bg(t.solid).text_color(t.solid_foreground).hover((st) => st.opacity(0.88))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.finish(cx)).child("Done")))
        .child(this.iconButton("note-copy", GRAPH("copy"), (_e, cx) => this.copy(cx), t))
        .child(this.iconButton("note-delete", GRAPH("trash"), (_e, cx) => this.drop(this.openId, cx), t, t.ansi1)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("note-blocks").absolute().inset_0().overflow_y_scroll().px(10).py(8)
          .children(this.blocks.map((b, i) => (i === this.active ? this.activeBlock(t) : this.renderedBlock(b, i, note, t))))
          // Empty space under the text: a click starts a new block.
          .child(div().id("note-tail").flex_1().min_h(80).w_full().cursor_text().on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.appendBlock(cx); })
            .when(!this.blocks.length, (e) => e.child(div().px(4).py(2).text_color(t.dim).child("Click to write…  type / for commands")))))
        .child(Scrollbar.vertical("note-blocks").absolute().inset_0()));
  }

  renderedBlock(b, i, note, t) {
    return div().id(`blk-${i}`).flex_none().w_full().px(4).py(3).rounded(6).cursor_text().hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.activate(i, cx); })
      .child(TextView.markdown(`md-${note.id}-${i}-${b.length}`, b).font_family("Liberation Sans").text_size(14).w_full().min_w(0).scrollable(false));
  }

  // The block being edited: its markdown in the textarea, and the / menu under it.
  activeBlock(t) {
    const items = this.slashList();
    return v_flex().id("blk-active").flex_none().w_full().py(2).gap(4)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      // A click moves the caret: a later key compares with where it landed.
      .on_mouse_up("left", () => this.settle())
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openFormatMenu(); })
      .child(Textarea.new(this.editor).id("note-editor").w_full().px(8).py(5).rounded(6).bg(t.hover).text_size(14).text_color(t.foreground))
      .when(items.length > 0, (e) => e.child(v_flex().id("slash-menu").w(280).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover)
        .children(items.map(([id, label, hint], k) => v_flex().id(`slash-${id}`).px(8).py(5).rounded(6).cursor_pointer()
          .when(k === Math.min(this.slashAt, items.length - 1), (r) => r.bg(t.selected)).hover((r) => r.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.chooseSlash(id, cx); })
          .child(div().text_size(13).text_color(t.foreground).child(label))
          .child(div().text_size(11).text_color(t.dim).child(hint))))));
  }

  render(cx) {
    this.checkCommand(cx);
    const t = theme();
    return v_flex().id("quick-notes").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13).track_focus(this.handle)
      // A click outside the text finishes editing (the editor and the Done button stop theirs).
      .on_mouse_down("left", (_e, cx) => this.finish(cx))
      .on_key_down((e, cx) => {
        if (this.onBlockKey(e, cx)) return;
        if (e.key === "escape" && this.openId) { if (this.active !== null) this.finish(cx); else this.close(cx); cx.stop_propagation(); return; }
        const id = e.modifiers.control && !e.modifiers.shift && !e.modifiers.alt ? { b: "bold", i: "italic", k: "link" }[e.key] : null;
        if (id && this.openId && this.active !== null) { const r = this.editor.selected_range(); this.format(id, r.start, r.end, cx); cx.stop_propagation(); }
      })
      .on_key_up((e, cx) => this.onBlockKeyUp(e, cx))
      .child(this.openId ? this.renderEditor(t) : this.renderList(t));
  }
}

// One mod, two roles: the panel, and the formatting popup (props.role).
export default class QuickNotes extends View {
  init(_props, cx) {
    this.part = props()?.role === "menu" ? new FormatMenu() : new Notes();
    this.part.init(cx);
  }

  render(cx) { return this.part.render(cx); }
}
