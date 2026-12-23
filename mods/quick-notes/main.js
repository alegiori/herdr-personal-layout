// Quick Notes: rapid notes in a side panel. The list shows the saved notes, newest first; "+"
// starts a new one and opens it ready to type. Each note is a markdown file in data/quick-notes/,
// with its dates in a frontmatter block, saved as you type. The note is edited as live-styled
// markdown (headings, bold, lists styled as you type) under a TinyMCE-like toolbar and status bar.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, EditorState, Editor, InputState, Input, Scrollbar, TextView } from "gpui-base";
import { theme, appHome, exec, writeTextFile, readTextFile, checking, shared, openOverlay, props, notify } from "herdr";
import { applyFormat, previewText } from "./format.js";
import { onEnter } from "./blocks.js";
import { FormatMenu, MENU_HEIGHT } from "./menu.js";

const ICON = (name) => `mods/sidebar/icons/${name}.svg`;
const GRAPH = (name) => `mods/quick-notes/icons/${name}.svg`;
const SAVE_DELAY_MS = 500;
const NOTE_FONT = "Liberation Sans";

const ago = (ms) => {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return new Date(ms).toLocaleDateString();
};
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

// The toolbar, in groups split by a thin line: [format id, icon, tooltip].
const TOOLBAR = [
  [["bold", "bold", "Bold (Ctrl+B)"], ["italic", "italic", "Italic (Ctrl+I)"], ["underline", "underline", "Underline (Ctrl+U)"], ["strike", "strikethrough", "Strikethrough"]],
  [["highlight", "highlighter", "Highlight"], ["superscript", "superscript", "Superscript"], ["subscript", "subscript", "Subscript"], ["code", "code", "Inline code"]],
  [["link", "link", "Link (Ctrl+K)"]],
  [["bullet", "list", "Bulleted list"], ["numbered", "list-ordered", "Numbered list"], ["task", "list-checks", "Checklist"],
    ["outdent", "list-indent-decrease", "Decrease indent (Shift+Tab)"], ["indent", "list-indent-increase", "Increase indent (Tab)"]],
  [["quote", "quote", "Quote"], ["codeblock", "square-code", "Code block"], ["divider", "minus", "Divider"]],
];
// The block format menu: [format id, label, preview text size, bold].
const BLOCK_FORMATS = [["text", "Paragraph", 13, false], ["h1", "Heading 1", 20, true], ["h2", "Heading 2", 17, true], ["h3", "Heading 3", 15, true], ["quote", "Quote", 13, false], ["codeblock", "Code block", 13, false]];
const BLOCK_LABEL = { text: "Paragraph", h1: "Heading 1", h2: "Heading 2", h3: "Heading 3", h4: "Heading 4", h5: "Heading 5", h6: "Heading 6", quote: "Quote", codeblock: "Code block", bullet: "Bulleted list", numbered: "Numbered list", task: "Checklist" };
// The status bar's element path for each kind of line, as TinyMCE shows it.
const BLOCK_PATH = { text: "p", quote: "blockquote › p", codeblock: "pre", bullet: "ul › li", numbered: "ol › li", task: "ul › li › checkbox" };

// What kind of line the caret is on: a heading level, list, quote, code block or paragraph.
function lineKind(text, caret) {
  const before = text.slice(0, caret);
  if ((before.match(/^```/gm) ?? []).length % 2 === 1) return "codeblock";
  const from = before.lastIndexOf("\n") + 1, nl = text.indexOf("\n", caret), line = text.slice(from, nl < 0 ? text.length : nl);
  const heading = /^(#{1,6})\s/.exec(line);
  if (heading) return `h${heading[1].length}`;
  if (/^\s*[-*+]\s+\[[ xX]\]\s/.test(line)) return "task";
  if (/^\s*[-*+]\s/.test(line)) return "bullet";
  if (/^\s*\d+\.\s/.test(line)) return "numbered";
  if (/^>/.test(line)) return "quote";
  return "text";
}

// Writes the text to the Downloads folder (XDG's, else ~/Downloads) as <name>.md, adding " (2)" and
// so on instead of overwriting; prints the path it wrote.
const SAVE_DOWNLOAD = String.raw`
import os, subprocess, sys
name, text = sys.argv[1], sys.argv[2]
try: folder = subprocess.run(["xdg-user-dir", "DOWNLOAD"], capture_output=True, text=True).stdout.strip()
except OSError: folder = ""
if not folder or folder == os.path.expanduser("~"): folder = os.path.expanduser("~/Downloads")
os.makedirs(folder, exist_ok=True)
path, n = os.path.join(folder, name + ".md"), 2
while os.path.exists(path): path, n = os.path.join(folder, f"{name} ({n}).md"), n + 1
open(path, "w").write(text)
print(path)
`;

const wordCount = (text) => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

class Notes {
  init(cx) {
    this.cmdSeen = shared("quick-notes.cmd")?.at;
    this.notes = []; this.openId = null; this.loaded = false;
    this.blockMenu = false;
    // Preview shows the note rendered as markdown instead of the editor; kept between notes.
    this.preview = localStorage.getItem("preview") === "1";
    this.dir = `${appHome()}/data/quick-notes`;
    // One editor for the open note: its markdown, styled as it is typed.
    const t = theme();
    this.editor = EditorState.new({
      language: "markdown", line_numbers: false, folding: false, soft_wrap: true, tab_size: 4,
      font_family: NOTE_FONT, font_size: 14,
      syntax: { heading: t.foreground, strong: t.foreground, code: t.ansi2, quote: t.muted, list: t.accent, link: t.ansi4, punctuation: t.dim },
    });
    this.editor.on("change", (_e, cx) => this.editorChanged(cx));
    this.titleInput = InputState.new({ placeholder: "Title" });
    this.titleInput.on("change", (_e, cx) => this.touch(cx));
    this.titleInput.on("submit", () => this.editor.focus());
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

  // The note's title and text follow the editor; saved shortly after the last change.
  touch(cx) {
    const note = this.notes.find((n) => n.id === this.openId);
    if (!note || this.settingValue) return;
    const text = this.editor.value(), title = this.titleInput.value();
    if (text === note.text && title === note.title) return;
    note.text = text; note.title = title; note.updated = Date.now();
    const gen = (this.saveGen = (this.saveGen ?? 0) + 1);
    cx.timer.after(SAVE_DELAY_MS, (cx) => { if (gen === this.saveGen) this.persist(note, cx); });
    cx.notify();
  }

  editorChanged(cx) {
    if (this.settingValue) return;
    const before = this.lastValue ?? "", now = this.editor.value(), caret = this.editor.selected_range().start;
    this.lastValue = now;
    // Enter on a list line (a newline, maybe with the editor's indent, typed at the caret): the list
    // continues, or an empty item ends it.
    const typed = now.length - before.length, at = caret - typed;
    if (typed >= 1 && at >= 0 && /^\n[ \t]*$/.test(now.slice(at, caret)) && now.slice(0, at) === before.slice(0, at) && now.slice(caret) === before.slice(at)) {
      const r = onEnter(before, at);
      if (r.kind === "replace") this.applyText(r.text, r.caret, r.caret);
    }
    this.touch(cx);
  }

  // Turns the editor's text into `next` with one replace of the part that differs (one undo step),
  // then selects start..end.
  applyText(next, start, end) {
    const now = this.editor.value();
    if (next !== now) {
      let head = 0, tail = 0;
      while (head < now.length && head < next.length && now[head] === next[head]) head++;
      while (tail < now.length - head && tail < next.length - head && now[now.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
      this.lastValue = next;
      this.editor.set_selected_range({ start: head, end: now.length - tail });
      this.editor.replace(next.slice(head, next.length - tail));
    }
    this.editor.set_selected_range({ start, end });
  }

  setEditor(text) {
    this.settingValue = true; this.editor.set_value(text); this.settingValue = false;
    this.lastValue = text;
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
    this.openId = id; this.blockMenu = false;
    this.setEditor(note.text);
    this.settingValue = true; this.titleInput.set_value(note.title ?? ""); this.settingValue = false;
    // A new note starts on its title, an old one in its text.
    const field = !note.text ? this.titleInput : this.preview ? null : this.editor;
    if (field) { field.focus(); cx.timer.after(200, () => field.focus()); }
    cx.notify();
  }

  close(cx) {
    const note = this.notes.find((n) => n.id === this.openId);
    this.editor.blur();
    // An empty note is not kept; any other is saved now rather than after the delay.
    if (note && !note.text.trim() && !oneLine(note.title)) this.drop(note.id, cx);
    else if (note) { this.saveGen = (this.saveGen ?? 0) + 1; this.persist(note, cx); }
    this.openId = null; this.blockMenu = false;
    cx.notify();
  }

  drop(id, cx) {
    this.notes = this.notes.filter((n) => n.id !== id);
    this.saveGen = (this.saveGen ?? 0) + 1;
    if (this.openId === id) this.openId = null;
    exec("rm", ["-f", `${this.dir}/${id}.md`]).catch(() => {});
    cx.notify();
  }

  // Applies a toolbar, menu or key choice to the given selection of the note.
  format(id, start, end, cx) {
    if (!this.openId) return;
    const text = this.editor.value(), r = applyFormat(id, text, Math.min(start, text.length), Math.min(end, text.length));
    this.applyText(r.text, r.start, r.end);
    this.editor.focus();
    this.touch(cx);
    cx.notify();
  }

  formatSelection(id, cx) {
    const { start, end } = this.editor.selected_range();
    this.format(id, start, end, cx);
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

  togglePreview(cx) {
    this.preview = !this.preview; this.blockMenu = false;
    try { localStorage.setItem("preview", this.preview ? "1" : "0"); } catch { /* storage may be blocked */ }
    if (this.preview) this.editor.blur(); else this.editor.focus();
    cx.notify();
  }

  // The note as a markdown file in Downloads: its title as a heading, then its text.
  download() {
    const note = this.notes.find((n) => n.id === this.openId);
    if (!note) return;
    const title = oneLine(note.title), name = (nameOf(note) || "note").replace(/[\/\\:*?"<>|]/g, "-").trim().slice(0, 80) || "note";
    const text = title && titleOf(note.text) !== title ? `# ${title}\n\n${note.text}` : note.text;
    exec("python3", ["-c", SAVE_DOWNLOAD, name, text])
      .then((r) => notify(r.code === 0 ? { title: "Note downloaded", body: r.stdout.trim(), level: "success" } : { title: "Download failed", body: r.stderr.trim().split("\n").at(-1), level: "error" }))
      .catch((error) => notify({ title: "Download failed", body: String(error), level: "error" }));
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

  // A toolbar button; `active` when the caret's line already has that format.
  toolButton(id, icon, tip, active, t) {
    return h_flex().id(`tb-${id}`).size(28).flex_none().items_center().justify_center().rounded(4).cursor_pointer()
      .text_color(active ? t.foreground : t.muted).when(active, (e) => e.bg(t.selected))
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => this.formatSelection(id, cx))
      .child(svg(GRAPH(icon)).size(16));
  }

  toolbar(t, kind) {
    const group = (buttons) => h_flex().flex_none().gap(1).children(buttons);
    const separator = () => div().flex_none().w(1).h(20).mx(4).bg(t.border);
    const blocks = h_flex().id("tb-blocks").flex_none().w(124).h(28).px(8).gap(6).items_center().justify_between().rounded(4).cursor_pointer()
      .when(this.blockMenu, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.blockMenu = !this.blockMenu; cx.notify(); })
      .child(div().truncate().text_size(12.5).child(BLOCK_LABEL[kind] ?? "Paragraph"))
      .child(svg(GRAPH("chevron-down")).size(13).text_color(t.muted));
    const row = h_flex().flex_none().flex_wrap().px(6).py(5).gap_y(2).items_center().bg(t.chrome).border_b(1).border_color(t.border).child(blocks);
    for (const buttons of TOOLBAR) row.child(separator()).child(group(buttons.map(([id, icon, tip]) => this.toolButton(id, icon, tip, id === kind, t))));
    return row;
  }

  // The block format menu under its toolbar button; each choice shows in its own style.
  blockMenuView(t, kind) {
    return v_flex().id("block-menu").absolute().top(42 + 38).left(6).w(200).p(4).rounded(6).border_1().border_color(t.border).bg(t.popover).shadow_md()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .children(BLOCK_FORMATS.map(([id, label, size, bold]) => h_flex().id(`bm-${id}`).px(10).py(5).gap(8).items_center().rounded(4).cursor_pointer()
        .when(id === kind || (id === "text" && !BLOCK_FORMATS.some(([k]) => k === kind)), (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.blockMenu = false; this.formatSelection(id, cx); })
        .child(div().text_size(size).when(bold, (e) => e.font_semibold()).when(id === "quote", (e) => e.text_color(t.muted))
          .when(id === "codeblock", (e) => e.font_family("JetBrains Mono").text_size(12)).child(label))));
  }

  statusBar(t, text, kind) {
    const words = wordCount(text);
    return h_flex().h(24).flex_none().px(10).items_center().justify_between().bg(t.chrome).border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
      .child(div().child(this.preview ? "preview" : BLOCK_PATH[kind] ?? kind))
      .child(div().child(`${words} ${words === 1 ? "word" : "words"}`));
  }

  renderEditor(t) {
    const note = this.notes.find((n) => n.id === this.openId);
    const text = this.editor.value(), kind = lineKind(text, this.editor.selected_range().start);
    return v_flex().size_full().min_h(0).relative()
      .child(h_flex().h(42).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
        .child(this.iconButton("note-back", GRAPH("back"), (_e, cx) => this.close(cx), t))
        .child(div().id("note-title-box").flex_1().min_w(0)
          .child(Input.new(this.titleInput).w_full().h(30).px(4).text_size(14).font_semibold().text_color(t.foreground)))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).pr(2).child(shortStamp(note?.updated ?? Date.now())))
        .child(this.iconButton("note-preview", GRAPH(this.preview ? "pencil" : "eye"), (_e, cx) => this.togglePreview(cx), t, this.preview ? t.accent : null)
          .tooltip(this.preview ? "Edit markdown" : "Preview"))
        .child(this.iconButton("note-download", GRAPH("download"), () => this.download(), t).tooltip("Download as .md"))
        .child(this.iconButton("note-copy", GRAPH("copy"), (_e, cx) => this.copy(cx), t))
        .child(this.iconButton("note-delete", GRAPH("trash"), (_e, cx) => this.drop(this.openId, cx), t, t.ansi1)))
      .when(!this.preview, (e) => e.child(this.toolbar(t, kind)))
      .when(this.preview, (e) => e.child(div().flex_1().min_h(0).relative()
        .child(div().id("note-preview").absolute().inset_0().overflow_y_scroll().px(14).py(10)
          .child(text.trim()
            ? TextView.markdown(`note-md-${note?.id}-${text.length}`, previewText(text)).font_family(NOTE_FONT).text_size(14).w_full().min_w(0).scrollable(false)
            : div().text_color(t.dim).child("Nothing written yet.")))
        .child(Scrollbar.vertical("note-preview").absolute().inset_0())))
      // The caret moving doesn't change the text: redraw so the toolbar and status bar follow it.
      .when(!this.preview, (e) => e.child(div().id("note-editor-box").flex_1().min_h(0).px(10).py(8)
        // Tab and Shift+Tab move the whole line in or out, wherever the caret is, as in Notion.
        .on_key_down((e, cx) => {
          if (e.key !== "tab" || e.modifiers.control || e.modifiers.alt) return;
          cx.stop_propagation();
          this.formatSelection(e.modifiers.shift ? "outdent" : "indent", cx);
        })
        .on_key_up((_e, cx) => cx.notify())
        .on_mouse_up("left", (_e, cx) => cx.notify())
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openFormatMenu(); })
        .child(Editor.new(this.editor).size_full())))
      .child(this.statusBar(t, text, kind))
      .when(this.blockMenu, (e) => e.child(this.blockMenuView(t, kind)));
  }

  render(cx) {
    this.checkCommand(cx);
    const t = theme();
    return v_flex().id("quick-notes").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13).track_focus(this.handle)
      // A click elsewhere closes the block format menu (its button and the menu stop theirs).
      .on_mouse_down("left", (_e, cx) => { if (this.blockMenu) { this.blockMenu = false; cx.notify(); } })
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.blockMenu) { this.blockMenu = false; cx.notify(); cx.stop_propagation(); return; }
        if (e.key === "escape" && this.openId) { this.close(cx); cx.stop_propagation(); return; }
        const id = e.modifiers.control && !e.modifiers.shift && !e.modifiers.alt ? { b: "bold", i: "italic", u: "underline", k: "link" }[e.key] : null;
        if (id && this.openId && !this.preview) { this.formatSelection(id, cx); cx.stop_propagation(); }
      })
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
