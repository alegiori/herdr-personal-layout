// The note as blocks, for the block editor. Pure functions, so node can test them.
// A block is the markdown of one paragraph, heading, list, quote or code block; blocks are
// separated by a blank line in the file, so the file stays plain markdown.

// Splits on blank lines, except inside a ``` fence.
export function parseBlocks(text) {
  const blocks = [];
  let current = [], fenced = false;
  const flush = () => { if (current.length) blocks.push(current.join("\n")); current = []; };
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^```/.test(line)) fenced = !fenced;
    if (!fenced && !line.trim() && !/^```/.test(line)) flush();
    else current.push(line);
  }
  flush();
  return blocks;
}

export const joinBlocks = (blocks) => blocks.filter((b) => b.trim()).join("\n\n");

const unclosedFence = (text) => (text.match(/^```/gm) ?? []).length % 2 === 1;
const LINE_PREFIX = /^(\s*)(- \[[ xX]\] |[-*+] |\d+\. |> ?)/;

// What Enter does in a block with the caret at `caret`:
//   { kind: "default" }                  the textarea's own newline (inside a code fence)
//   { kind: "replace", text, caret }     the block changes (a list continues, or ends)
//   { kind: "split", before, after }     the block splits in two
export function onEnter(text, caret) {
  if (unclosedFence(text.slice(0, caret))) return { kind: "default" };
  const from = text.lastIndexOf("\n", caret - 1) + 1, nl = text.indexOf("\n", caret), to = nl < 0 ? text.length : nl;
  const line = text.slice(from, to), m = LINE_PREFIX.exec(line);
  if (!m) return { kind: "split", before: text.slice(0, caret), after: text.slice(caret) };
  if (line.slice(m[0].length).trim() === "") {
    // An empty nested item moves one level out, as in Word or Notion.
    if (m[1].length) {
      const out = m[1].replace(/^( {1,4}|\t)/, ""), shorter = line.replace(m[1], out);
      return { kind: "replace", text: text.slice(0, from) + shorter + text.slice(to), caret: from + shorter.length };
    }
    // An empty top-level item ends the list; the caret stays where the item was.
    const cut = from > 0 ? from - 1 : from, rest = text.slice(0, cut) + text.slice(to);
    return { kind: "replace", text: rest, caret: cut, ended: true };
  }
  const marker = m[2], next = /^\d+\. $/.test(marker) ? `${parseInt(marker, 10) + 1}. ` : marker.startsWith("- [") ? "- [ ] " : marker;
  const insert = `\n${m[1]}${next}`;
  return { kind: "replace", text: text.slice(0, caret) + insert + text.slice(caret), caret: caret + insert.length };
}

// The / menu: [id, label, hint, search words]
export const SLASH = [
  ["text", "Text", "Plain paragraph", "paragraph plain p"],
  ["h1", "Heading 1", "Big section heading", "title header h1"],
  ["h2", "Heading 2", "Medium section heading", "header h2"],
  ["h3", "Heading 3", "Small section heading", "header h3"],
  ["bullet", "Bulleted list", "A simple list", "list ul unordered"],
  ["numbered", "Numbered list", "A list with numbers", "list ol ordered"],
  ["task", "To-do list", "Track tasks with checkboxes", "checklist checkbox todo task"],
  ["quote", "Quote", "Capture a quote", "blockquote"],
  ["code", "Code block", "A fenced code snippet", "snippet pre"],
  ["divider", "Divider", "A horizontal line", "hr line separator"],
];

// The `/` being typed before the caret, at the start of a line or after a space: where it is, and
// the name typed after it so far ("" for `/`, "head" for `/head`). Null when there isn't one.
export function slashAt(text, caret) {
  const m = /(^|\s)\/([\w-]*)$/.exec(text.slice(0, caret));
  return m ? { from: caret - m[2].length - 1, query: m[2].toLowerCase() } : null;
}

export function slashItems(query) {
  const q = (query ?? "").toLowerCase();
  return SLASH.filter(([id, label, , words]) => !q || id.startsWith(q) || label.toLowerCase().includes(q) || words.split(" ").some((w) => w.startsWith(q)));
}

const PREFIX = { h1: "# ", h2: "## ", h3: "### ", bullet: "- ", numbered: "1. ", task: "- [ ] ", quote: "> ", text: "" };

// The block a / choice makes, and where the caret goes in it.
export function applySlash(id) {
  if (id === "code") return { text: "```\n\n```", caret: 4 };
  if (id === "divider") return { text: "---", caret: 3, after: true };
  const text = PREFIX[id] ?? "";
  return { text, caret: text.length };
}

const OLD_PREFIX = /^(#{1,6} |\s*(- \[[ xX]\] |[-*+] |\d+\. |> ?))/;

// A / choice made in a block with text: the `/name` typed from `from` to `caret` goes, then
//   - a heading, list, quote or text choice changes that line's prefix;
//   - a code block or divider comes as a new block after this one (`insert`).
export function applySlashAt(id, text, from, caret) {
  const rest = text.slice(0, from) + text.slice(caret);
  if (!rest.trim()) return applySlash(id);
  if (id === "code") return { text: rest, caret: from, insert: "```\n\n```" };
  if (id === "divider") return { text: rest, caret: from, insert: "---" };
  const lineStart = rest.lastIndexOf("\n", from - 1) + 1, old = OLD_PREFIX.exec(rest.slice(lineStart))?.[0] ?? "", prefix = PREFIX[id] ?? "";
  return {
    text: rest.slice(0, lineStart) + prefix + rest.slice(lineStart + old.length),
    caret: Math.max(lineStart + prefix.length, from - old.length + prefix.length),
  };
}
