// Markdown formatting of a text selection, as a rich-text editor's menu does it. Pure functions,
// so node can test them: (id, text, start, end) → { text, start, end } with the new selection.

// The menu: [id, label, hint]; a null is a separator.
export const FORMATS = [
  ["bold", "Bold", "Ctrl+B"], ["italic", "Italic", "Ctrl+I"], ["underline", "Underline", "Ctrl+U"], ["strike", "Strikethrough", ""],
  ["highlight", "Highlight", ""], ["superscript", "Superscript", ""], ["subscript", "Subscript", ""], ["code", "Inline code", ""], ["link", "Link", "Ctrl+K"],
  null,
  ["h1", "Heading 1", "#"], ["h2", "Heading 2", "##"], ["h3", "Heading 3", "###"],
  null,
  ["bullet", "Bulleted list", "-"], ["numbered", "Numbered list", "1."], ["task", "Checklist", "[ ]"], ["quote", "Quote", ">"],
  null,
  ["codeblock", "Code block", "```"], ["divider", "Divider", "---"],
];

// Inline marks: [opening, closing]. Markdown has no underline, highlight or sub/superscript:
// those are written as HTML tags, which the preview renders.
const MARKERS = {
  bold: ["**", "**"], italic: ["*", "*"], strike: ["~~", "~~"], code: ["`", "`"],
  underline: ["<u>", "</u>"], highlight: ["<mark>", "</mark>"], superscript: ["<sup>", "</sup>"], subscript: ["<sub>", "</sub>"],
};
export const INDENT = "    ";
const LIST_PREFIX = /^(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s?)/;
const PREFIXES = { h1: "# ", h2: "## ", h3: "### ", bullet: "- ", task: "- [ ] ", quote: "> " };

function wrap(text, start, end, [open, close]) {
  const before = text.slice(0, start), sel = text.slice(start, end), after = text.slice(end), o = open.length, c = close.length;
  if (sel && before.endsWith(open) && after.startsWith(close)) return { text: before.slice(0, -o) + sel + after.slice(c), start: start - o, end: end - o };
  if (sel.length >= o + c && sel.startsWith(open) && sel.endsWith(close)) return { text: before + sel.slice(o, -c) + after, start, end: end - o - c };
  return { text: before + open + sel + close + after, start: start + o, end: end + o };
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

// Tab and Shift+Tab, as in Word or Notion: the touched lines move one level (4 spaces) in or out,
// wherever the caret is in them. A numbered item that moves renumbers for its new level.
export function indentLines(text, start, end, outdent = false) {
  const { from, to } = lineRange(text, start, end);
  const before = text.slice(0, from).split("\n");
  let caretShift = 0, firstShift = null;
  const out = text.slice(from, to).split("\n").map((line) => {
    let next = line;
    if (outdent) next = line.replace(/^( {1,4}|\t)/, "");
    else if (line.trim() || from === to) next = INDENT + line;
    const num = /^(\s*)\d+\.\s/.exec(next);
    if (num && next !== line) {
      // Numbered from the item above at the same depth, else from 1.
      const above = [...before].reverse().find((l) => l.trim() && /^\s*/.exec(l)[0].length <= num[1].length);
      const prev = above && new RegExp(`^${num[1]}(\\d+)\\.\\s`).exec(above);
      next = next.replace(/\d+/, String(prev ? parseInt(prev[1], 10) + 1 : 1));
    }
    before.push(next);
    const shift = next.length - line.length;
    if (firstShift === null) firstShift = shift;
    caretShift += shift;
    return next;
  }).join("\n");
  const result = text.slice(0, from) + out + text.slice(to);
  // A plain caret moves with its line; a selection grows or shrinks with the lines.
  if (start === end) { const at = Math.max(from, start + firstShift); return { text: result, start: at, end: at }; }
  return { text: result, start: Math.max(from, start + firstShift), end: Math.max(from, end + caretShift) };
}

// The preview renderer ignores <sup> and <sub>: they show as Unicode small characters, where
// one exists (digits, signs and most letters); the others stay as typed.
const SUP = { 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹", "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
  a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", f: "ᶠ", g: "ᵍ", h: "ʰ", i: "ⁱ", j: "ʲ", k: "ᵏ", l: "ˡ", m: "ᵐ", n: "ⁿ", o: "ᵒ", p: "ᵖ", r: "ʳ", s: "ˢ", t: "ᵗ", u: "ᵘ", v: "ᵛ", w: "ʷ", x: "ˣ", y: "ʸ", z: "ᶻ" };
const SUB = { 0: "₀", 1: "₁", 2: "₂", 3: "₃", 4: "₄", 5: "₅", 6: "₆", 7: "₇", 8: "₈", 9: "₉", "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎",
  a: "ₐ", e: "ₑ", h: "ₕ", i: "ᵢ", j: "ⱼ", k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ", o: "ₒ", p: "ₚ", r: "ᵣ", s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ", x: "ₓ" };
const smallChars = (text) => text
  .replace(/<sup>(.*?)<\/sup>/g, (_m, inner) => [...inner].map((ch) => SUP[ch] ?? ch).join(""))
  .replace(/<sub>(.*?)<\/sub>/g, (_m, inner) => [...inner].map((ch) => SUB[ch] ?? ch).join(""));

// The text the preview renders: spacing kept as typed, as a rich-text editor shows it. Extra blank
// lines stay as gaps, and an indented line that isn't part of a list stays indented instead of
// becoming a code block. The note itself is not changed.
export function previewText(text) {
  const out = [];
  let fence = false, blanks = 0, inList = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence || /^\s*```/.test(line)) { out.push(line); blanks = 0; continue; }
    if (!line.trim()) {
      blanks++;
      // The first blank line ends a paragraph; each one more adds a gap.
      out.push(blanks === 1 ? "" : "&nbsp;\n");
      continue;
    }
    const isItem = /^\s*([-*+]|\d+\.)\s/.test(line), indent = /^[ \t]*/.exec(line)[0];
    if (isItem) inList = true;
    else if (!indent) inList = false;
    if (!isItem && indent && !(inList && blanks === 0)) out.push(indent.replace(/\t/g, INDENT).replace(/ /g, "&nbsp;") + line.slice(indent.length));
    else out.push(line);
    out[out.length - 1] = smallChars(out[out.length - 1]);
    blanks = 0;
  }
  // Each Enter is a new line, as typed: a text line followed by another text line ends in a hard break.
  const block = /^\s*([-*+]\s|\d+\.\s|#{1,6}\s|>|```|---|\||&nbsp;$)/;
  fence = false;
  return out.map((line, i) => {
    if (/^\s*```/.test(line)) { fence = !fence; return line; }
    const next = out[i + 1];
    if (fence || !line.trim() || /^\s*(#{1,6}\s|\||---)/.test(line) || line === "&nbsp;\n" || !next?.trim() || block.test(next)) return line;
    return `${line}  `;
  }).join("\n");
}

export function applyFormat(id, text, start, end) {
  if (id === "indent" || id === "outdent") return indentLines(text, start, end, id === "outdent");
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
