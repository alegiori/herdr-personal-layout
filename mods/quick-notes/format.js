// Markdown formatting of a text selection, as a rich-text editor's menu does it. Pure functions,
// so node can test them: (id, text, start, end) → { text, start, end } with the new selection.

// The menu: [id, label, hint]; a null is a separator.
export const FORMATS = [
  ["bold", "Bold", "Ctrl+B"], ["italic", "Italic", "Ctrl+I"], ["strike", "Strikethrough", ""], ["code", "Inline code", ""], ["link", "Link", "Ctrl+K"],
  null,
  ["h1", "Heading 1", "#"], ["h2", "Heading 2", "##"], ["h3", "Heading 3", "###"],
  null,
  ["bullet", "Bulleted list", "-"], ["numbered", "Numbered list", "1."], ["task", "Checklist", "[ ]"], ["quote", "Quote", ">"],
  null,
  ["codeblock", "Code block", "```"], ["divider", "Divider", "---"],
];

const MARKERS = { bold: "**", italic: "*", strike: "~~", code: "`" };
const LIST_PREFIX = /^(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s?)/;
const PREFIXES = { h1: "# ", h2: "## ", h3: "### ", bullet: "- ", task: "- [ ] ", quote: "> " };

function wrap(text, start, end, marker) {
  const before = text.slice(0, start), sel = text.slice(start, end), after = text.slice(end), m = marker.length;
  if (sel && before.endsWith(marker) && after.startsWith(marker)) return { text: before.slice(0, -m) + sel + after.slice(m), start: start - m, end: end - m };
  if (sel.length >= 2 * m && sel.startsWith(marker) && sel.endsWith(marker)) return { text: before + sel.slice(m, -m) + after, start, end: end - 2 * m };
  return { text: before + marker + sel + marker + after, start: start + m, end: end + m };
}

// The lines the selection touches, whole.
function lineRange(text, start, end) {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const last = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const nl = text.indexOf("\n", last);
  return { from, to: nl < 0 ? text.length : nl };
}

function prefixLines(text, start, end, id) {
  const { from, to } = lineRange(text, start, end);
  const lines = text.slice(from, to).split("\n"), filled = lines.filter((l) => l.trim());
  const has = (l) => (id === "numbered" ? /^\d+\.\s/.test(l) : l.startsWith(PREFIXES[id]) && !(id === "bullet" && l.startsWith(PREFIXES.task)));
  const remove = filled.length > 0 && filled.every(has);
  let n = 0;
  const out = lines.map((l) => {
    if (!l.trim()) return l;
    const bare = l.replace(LIST_PREFIX, "");
    if (remove) return bare;
    return (id === "numbered" ? `${++n}. ` : PREFIXES[id]) + bare;
  }).join("\n");
  return { text: text.slice(0, from) + out + text.slice(to), start: from, end: from + out.length };
}

export function applyFormat(id, text, start, end) {
  if (MARKERS[id]) return wrap(text, start, end, MARKERS[id]);
  if (PREFIXES[id] || id === "numbered") return prefixLines(text, start, end, id);
  // Paragraph: the touched lines lose their heading, list or quote prefix.
  if (id === "text") {
    const { from, to } = lineRange(text, start, end), out = text.slice(from, to).split("\n").map((l) => l.replace(LIST_PREFIX, "")).join("\n");
    return { text: text.slice(0, from) + out + text.slice(to), start: from, end: from + out.length };
  }
  if (id === "link") {
    const sel = text.slice(start, end), label = sel || "text", insert = `[${label}](url)`;
    const at = start + label.length + 3;
    return { text: text.slice(0, start) + insert + text.slice(end), start: sel ? at : start + 1, end: sel ? at + 3 : start + 1 + label.length };
  }
  if (id === "codeblock") {
    const { from, to } = lineRange(text, start, end), body = text.slice(from, to);
    if (/^```\n[\s\S]*\n```$/.test(body)) { const inner = body.slice(4, -4); return { text: text.slice(0, from) + inner + text.slice(to), start: from, end: from + inner.length }; }
    const out = "```\n" + body + "\n```";
    return { text: text.slice(0, from) + out + text.slice(to), start: from + 4, end: from + 4 + body.length };
  }
  if (id === "divider") {
    const { to } = lineRange(text, start, end), insert = "\n\n---\n";
    return { text: text.slice(0, to) + insert + text.slice(to), start: to + insert.length, end: to + insert.length };
  }
  return { text, start, end };
}
