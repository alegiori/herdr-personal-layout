// The design kit: Herdr's own conventions, measured from its shipped mods, as
// tokens and small components, with only what this mod uses. UI only: values in,
// callbacks out. Components return ordinary elements, so callers can chain.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Popover, Input, Textarea, TextView } from "gpui-base";
import { theme, settings } from "herdr";
import { EMOJI, LINEAR_ICONS } from "./project-icons.js";

// Plain px: Herdr scales a mod's sizes by zoom itself.
export const TEXT = { badge: 10, caption: 11, small: 12, tab: 12.8, body: 13 };
// One turn of a spinning icon, the speed of Herdr's own spinner.
export const SPIN_MS = 900;

// A theme colour at half strength, for a background quieter than `raised`. `surface`
// can't serve: in some themes it's the same as the panel's own background.
export const halfTone = (color) => `${color.slice(0, 7)}80`;

// A workflow state's own colour, from Linear.
export const StateDot = (color, size = 10) =>
  div()
    .size(size)
    .flex_none()
    .rounded(size / 2)
    .bg(color ?? theme().dim);

export const codeFont = () => settings().font_family ?? "JetBrains Mono";

export const Icon = (name, size = 14) =>
  svg(`mods/linear-issues/icons/${name}.svg`).size(size).flex_none();

// Linear's state glyphs: dashed for backlog, a ring to start, half full while started.
const STATE_ICONS = { backlog: "state-backlog", triage: "state-backlog", unstarted: "state-unstarted", started: "state-started", completed: "state-completed", canceled: "state-canceled", duplicate: "state-canceled" };
export const StateIcon = (state, size = 14) =>
  Icon(STATE_ICONS[state?.type] ?? "state-unstarted", size).text_color(state?.color ?? theme().dim);

// A project's status: Linear's hexagon, filled in as the project moves on.
// Yellow while started, blue once completed (Linear's Done colour, as on issues), grey otherwise.
const COMPLETED_BLUE = "#5e6ad2";
export function ProjectStateIcon(state, size = 14) {
  const t = theme();
  const color = state === "started" ? t.ansi3 : state === "completed" ? COMPLETED_BLUE : t.dim;
  const name = ["backlog", "planned", "started", "paused", "completed", "canceled"].includes(state) ? state : "planned";
  return Icon(`project-${name}`, size).text_color(color);
}

// Linear's orange for Urgent.
const URGENT_ORANGE = "#F2994A";

// Three bars lit up to the priority (1 urgent … 4 low), as Linear draws it.
export function PriorityIcon(priority, size = 14) {
  const t = theme();
  if (priority === 1) return Icon("priority-urgent", size).text_color(URGENT_ORANGE);
  if (!priority) return Icon("priority-none", size).text_color(t.dim);
  const lit = 5 - priority; // high (2) 3 bars, medium (3) 2, low (4) 1
  const bar = (n, height) =>
    div().w(size * 0.2).h(height).rounded(1).bg(n <= lit ? t.muted : `${t.dim.slice(0, 7)}66`);
  return h_flex()
    .size(size)
    .flex_none()
    .gap(size * 0.1)
    .items_end()
    .justify_center()
    .pb(size * 0.12)
    .child(bar(1, size * 0.35))
    .child(bar(2, size * 0.58))
    .child(bar(3, size * 0.8));
}

export const initials = (name) =>
  (name ?? "")
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

// A person's initials in a round badge.
export function Avatar(name, size = 18) {
  const t = theme();
  return div()
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(size / 2)
    .bg(t.ansi2)
    .text_size(Math.max(7, size * 0.42))
    .font_semibold()
    .text_color(t.accent_foreground)
    .tooltip(name ?? "")
    .child(initials(name) || "?");
}

// A project's icon: its emoji, its Linear icon in the project's colour, or else a
// colour square with its first letter.
export function ProjectIcon(project, size = 16) {
  const color = project?.color ?? theme().accent;
  const emoji = EMOJI[/^:(.+):$/.exec(project?.icon ?? "")?.[1]];
  if (emoji) return div().size(size).flex_none().flex().items_center().justify_center().text_size(size * 0.85).child(emoji);
  const named = LINEAR_ICONS[project?.icon];
  if (named) return svg(`mods/linear-issues/icons/linear/${named}.svg`).size(size).flex_none().text_color(color);
  return div()
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(size / 4)
    .bg(`${color.slice(0, 7)}33`)
    .text_size(size * 0.55)
    .font_semibold()
    .text_color(color)
    .child((project?.name ?? "?")[0].toUpperCase());
}

// A write's outcome, floating at the bottom of the panel: a green check and "Saved",
// or a red cross and "Error" with the reason as its tooltip.
export function SaveToast({ id, ok, detail }) {
  const t = theme();
  return h_flex()
    .absolute()
    .left(0)
    .right(0)
    .bottom(14)
    .justify_center()
    .child(
      h_flex()
        .id(`issue-save-toast-${id}`)
        .h(30)
        .px(12)
        .gap(7)
        .items_center()
        .rounded(15)
        .border_1()
        .border_color(t.border)
        .bg(t.popover)
        .text_size(TEXT.small)
        .font_medium()
        .text_color(t.foreground)
        .when(Boolean(detail), (el) => el.tooltip(detail))
        .child(Icon(ok ? "state-completed" : "state-canceled", 14).text_color(ok ? t.ansi2 : t.ansi1))
        .child(ok ? "Saved" : "Error"),
    );
}

// A bordered property pill, as on Linear's issue and project pages.
export function Chip({ id, lead, label, tooltip, dim = false, onClick }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(28)
    .flex_none()
    .px(9)
    .gap(6)
    .items_center()
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.small)
    .font_medium()
    .text_color(dim ? t.dim : t.foreground)
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .when(Boolean(onClick), (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => onClick(cx)),
    )
    .when(Boolean(lead), (el) => el.child(lead))
    .when(Boolean(label), (el) => el.child(div().max_w(180).truncate().child(label)));
}

// A small count badge on an issue row: blocked, blocking or sub-issues done.
export function RowBadge({ icon, color, label, tooltip }) {
  const t = theme();
  return h_flex()
    .h(20)
    .flex_none()
    .px(6)
    .gap(4)
    .items_center()
    .rounded(10)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.caption)
    .text_color(t.muted)
    .tooltip(tooltip)
    .when(Boolean(icon), (el) => el.child(Icon(icon, 11).text_color(color ?? t.dim)))
    .child(label);
}

// A round tab, as Linear's project tabs.
export function PillTab({ id, label, active, onClick }) {
  const t = theme();
  return div()
    .id(id)
    .h(28)
    .flex_none()
    .px(12)
    .flex()
    .items_center()
    .rounded(14)
    .bg(active ? t.raised : t.background)
    .text_size(TEXT.small)
    .font_medium()
    .text_color(active ? t.foreground : t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .role("tab")
    .aria_selected(Boolean(active))
    .on_click((_e, cx) => onClick(cx))
    .child(label);
}

// A sidebar panel's frame.
export function Panel({ id }) {
  const t = theme();
  return v_flex()
    .id(id)
    .size_full()
    .min_w(0)
    .min_h(0)
    .overflow_hidden()
    .bg(t.background)
    .text_color(t.foreground)
    .text_size(TEXT.body)
    .rounded(10)
    .border_1()
    .border_color(t.border);
}

export function PanelHeader() {
  const t = theme();
  return h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border);
}

function Badge(text) {
  const t = theme();
  return div()
    .flex_none()
    .px(5)
    .py(1)
    .rounded(4)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.badge)
    .text_color(t.muted)
    .child(String(text));
}

// A panel title that doubles as a tab, the same pill as Herdr's tab bar.
export function HeaderTab({
  id,
  label,
  count,
  icon,
  active,
  loading = false,
  onClick,
  disabled = false,
}) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(29)
    .flex_none()
    .px(10)
    .gap(7)
    .items_center()
    .rounded(7)
    .border(1)
    .border_color(active ? t.border : t.background)
    .bg(active ? t.raised : t.background)
    .text_size(TEXT.tab)
    .text_color(active ? t.foreground : disabled ? t.dim : t.muted)
    .role("tab")
    .aria_selected(Boolean(active))
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => onClick(cx)),
    )
    .when(Boolean(icon), (el) => el.child(icon))
    .child(label)
    .when(loading, (el) =>
      el.child(Icon("refresh", 12).spin(SPIN_MS).accessibility_label("Loading")),
    )
    .when(!loading && count !== undefined && count !== null, (el) => el.child(Badge(count)));
}

// A tab within a view, quieter than the pills above it: its weight is a line
// that sits on the rule under the row.
export function SubTab({ id, label, count, icon, active, onClick }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(32)
    .flex_none()
    .mb(-1)
    .gap(6)
    .items_center()
    .border_b(2)
    .border_color(active ? t.foreground : t.background)
    .text_size(TEXT.small)
    .text_color(active ? t.foreground : t.muted)
    .cursor_pointer()
    .hover((s) => s.text_color(t.foreground))
    .role("tab")
    .aria_selected(Boolean(active))
    .on_click((_e, cx) => onClick(cx))
    .when(Boolean(icon), (el) => el.child(icon))
    .child(label)
    .when(count !== undefined && count !== null, (el) => el.child(Badge(count)));
}

export function IconButton({
  id,
  icon,
  label,
  onClick,
  disabled = false,
  spinning = false,
  small = false,
}) {
  const t = theme();
  return div()
    .id(id)
    .size(small ? 22 : 26)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .text_color(t.dim)
    .accessibility_label(label)
    .tooltip(label)
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onClick(cx);
        }),
    )
    .child(spinning ? Icon(icon, 15).spin(SPIN_MS) : Icon(icon, small ? 13 : 15));
}

// A small labelled action, for a row with room to say what it does.
export function TextButton({ id, icon, label, onClick, disabled = false, active = false }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(22)
    .flex_none()
    .px(6)
    .gap(4)
    .items_center()
    .rounded(4)
    .text_size(TEXT.caption)
    .text_color(active ? t.foreground : t.dim)
    .when(active, (el) => el.bg(t.selected))
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onClick(cx);
        }),
    )
    .when(Boolean(icon), (el) => el.child(Icon(icon, 12)))
    .child(label);
}

// A full-size action. `primary` is the solid one; a view has at most one.
export function Button({ id, icon, label, onClick, primary = false, disabled = false }) {
  const t = theme();
  const solid = primary && !disabled;
  return h_flex()
    .id(id)
    .h(32)
    .flex_none()
    .px(14)
    .gap(7)
    .items_center()
    .justify_center()
    .rounded(8)
    .text_size(TEXT.small)
    .bg(solid ? t.solid : t.raised)
    .text_color(solid ? t.solid_foreground : disabled ? t.dim : t.foreground)
    .accessibility_label(label)
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => (solid ? s.opacity(0.88) : s.bg(t.hover)))
        .on_click((_e, cx) => onClick(cx)),
    )
    .when(Boolean(icon), (el) => el.child(Icon(icon, 14)))
    .child(label);
}

// A small bordered action, for a row with other things in it.
export function SmallButton({ id, icon, label, onClick, disabled = false }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(26)
    .flex_none()
    .px(8)
    .gap(5)
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.small)
    .text_color(disabled ? t.dim : t.foreground)
    .accessibility_label(label)
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onClick(cx);
        }),
    )
    .when(Boolean(icon), (el) => el.child(Icon(icon, 13)))
    .child(label);
}

// The same, as the trigger of a menu.
export function MenuButton({ id, label }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(26)
    .flex_none()
    .px(8)
    .gap(5)
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.small)
    .cursor_pointer()
    .accessibility_label(label)
    .hover((s) => s.bg(t.hover))
    .child(div().min_w(0).truncate().child(label))
    .child(Icon("chevron-down", 11).text_color(t.dim));
}

// A section heading in a list, as in Herdr's agents list. With `onClick` it
// collapses its section; `divided` draws the rule that separates it from the last.
export function GroupHeader({
  id,
  label,
  count,
  icon,
  collapsed = false,
  divided = false,
  action,
  onClick,
}) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(30)
    .flex_none()
    .px(8)
    .gap(6)
    .items_center()
    .text_size(TEXT.caption)
    .text_color(t.muted)
    .when(divided, (el) => el.mt(6).pt(2).h(34).border_t(1).border_color(t.border))
    .when(Boolean(onClick), (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => onClick(cx))
        .child(Chevron(!collapsed)),
    )
    .when(Boolean(icon), (el) => el.child(icon))
    .child(div().flex_none().font_medium().child(label))
    .when(count !== undefined && count !== null, (el) => el.child(Badge(count)))
    .child(div().flex_1())
    .when(Boolean(action), (el) => el.child(action));
}

export function Chevron(open) {
  const t = theme();
  return div()
    .w(14)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .text_color(t.dim)
    .child(Icon(open ? "chevron-down" : "chevron-right", 12));
}

// A one-line list row.
export function Row({ id, onClick }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(28)
    .flex_none()
    .px(8)
    .gap(6)
    .items_center()
    .rounded(7)
    .when(Boolean(onClick), (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => onClick(cx)),
    );
}

// An issue in a list: a title, then details with its identifier on the right, so
// titles, details and identifiers each line up down the list.
export function IssueRow({ id, icon, title, meta, identifier, onClick }) {
  const t = theme();
  return v_flex()
    .id(id)
    .flex_none()
    .px(8)
    .py(7)
    .gap(3)
    .rounded(7)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => onClick(cx))
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(icon)
        .child(div().flex_1().min_w(0).truncate().child(title)),
    )
    .child(
      h_flex()
        .pl(18)
        .gap(8)
        .items_center()
        .text_size(TEXT.caption)
        .text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(meta))
        .child(div().flex_none().font_family(codeFont()).child(identifier)),
    );
}

// A name and its value on one line, the value carrying the colour.
export function Stat({ id, value, label, color, detail }) {
  const t = theme();
  return h_flex()
    .id(id)
    .flex_none()
    .gap(4)
    .items_center()
    .text_size(TEXT.small)
    .tooltip(detail)
    .child(div().text_color(t.dim).child(label))
    .child(div().font_medium().text_color(color).child(value));
}

// Waiting for a whole view: fills the content below the header.
export function Busy(label) {
  const t = theme();
  return v_flex()
    .id("issue-busy")
    .flex_1()
    .min_h(0)
    .gap(10)
    .items_center()
    .justify_center()
    .text_size(TEXT.small)
    .text_color(t.dim)
    .child(Icon("refresh", 20).spin(SPIN_MS))
    .child(label);
}

export function Message(text, error = false) {
  const t = theme();
  return div()
    .flex_none()
    .p(8)
    .text_size(TEXT.small)
    .whitespace_normal()
    .text_color(error ? t.ansi1 : t.dim)
    .child(text);
}

// Linear writes line breaks inside table cells as &#10;, which TextView shows as a space.
const NEWLINE_ENTITY = /&#(?:10|13|x0?[aAdD]);|&NewLine;/g;
// The app's default font has no bold or italic face, so **bold**, *italic* and headings would
// all draw plain. A family that has them is set on the text.
const MARKDOWN_FONT = "Liberation Sans";
// A page title: bold, in the font that has a bold face.
export const Title = (text, size) =>
  div().min_w(0).text_size(size).font_family(MARKDOWN_FONT).font_bold().whitespace_normal().child(text);
export const Markdown = (id, text, size = TEXT.body) =>
  TextView.markdown(id, text.replace(NEWLINE_ENTITY, "<br>"))
    .font_family(MARKDOWN_FONT)
    .text_size(size)
    .w_full()
    .min_w(0)
    .scrollable(false)
    .selectable(true);

export function CodeBlock(text) {
  const t = theme();
  return div()
    .flex_none()
    .p(8)
    .rounded(6)
    .bg(t.canvas)
    .text_size(TEXT.small)
    .font_family(codeFont())
    .text_color(t.muted)
    .child(text);
}

export function TextField({ id, state, height = 32 }) {
  const t = theme();
  return Input.new(state)
    .id(id)
    .flex_1()
    .min_w(0)
    .h(height)
    .px(10)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(t.input)
    .text_size(TEXT.small)
    .text_color(t.foreground);
}

export function TextBox({ id, state, label, height = 96 }) {
  const t = theme();
  return Textarea.new(state)
    .id(id)
    .w_full()
    .h(height)
    .px(10)
    .py(7)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(t.input)
    .text_size(TEXT.small)
    .text_color(t.foreground)
    .accessibility_label(label);
}

function MenuBody({ id, width, focus, children, onKey, onWheel }) {
  const t = theme();
  return v_flex()
    .id(`${id}-menu`)
    .w(width)
    .max_h(300)
    .when(Boolean(onWheel), (el) => el.overflow_hidden().on_scroll_wheel(onWheel))
    .when(!onWheel, (el) => el.overflow_y_scrollbar())
    .p(5)
    .gap(1)
    .rounded(7)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .text_color(t.foreground)
    .track_focus(focus)
    .on_key_down(onKey)
    .children(children);
}

const rowOffsets = new Map(); // first visible row of each long chooser
const lastHighlight = new Map();
let wheelRemainder = 0;

// A chooser: a trigger and a popup of `choices`, with arrow keys, Enter and Esc.
// `quiet` drops the border, for sitting inside a strip.
// Each choice is {id, label, icon?, detail?, disabled?, divided?}; `icon` is an element before the label.
// `value` marks the current one.
export function Select({
  id,
  label,
  prefix,
  trigger,
  choices,
  value,
  open,
  index,
  focus,
  triggerFocus,
  width = 200,
  maxRows,
  anchor = "top_right",
  accessibilityLabel,
  small = false,
  quiet = false,
  pill = false,
  lead,
  color,
  icon,
  onOpenChange,
  onMove,
  onChoose,
}) {
  const t = theme();
  const enabled = choices.filter((c) => !c.disabled);
  const button =
    trigger ??
    h_flex()
      .id(`${id}-trigger`)
      .h(pill ? 28 : quiet ? 24 : small ? 26 : 32)
      .flex_none()
      .px(pill ? 9 : quiet ? 4 : small ? 8 : 10)
      .gap(quiet || pill ? 6 : 6)
      .items_center()
      .rounded(pill || !(small || quiet) ? 8 : 6)
      .when(!quiet, (el) => el.border_1().border_color(t.border))
      .when(quiet || pill, (el) =>
        el
          .font_medium()
          .text_color(color ?? (pill ? t.foreground : t.muted))
          .tooltip(accessibilityLabel),
      )
      .text_size(TEXT.small)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(Boolean(triggerFocus), (el) =>
        el.track_focus(triggerFocus).on_key_down((event, cx) => {
          if (!["enter", "space", "down", "up"].includes(event.key)) return;
          cx.stop_propagation();
          onOpenChange(!open, cx);
        }),
      )
      .when(Boolean(prefix), (el) => el.child(div().text_color(t.dim).child(prefix)))
      .when(Boolean(lead), (el) => el.child(lead))
      .when(Boolean(icon) && !lead, (el) => el.child(Icon(icon, 13).text_color(color ?? t.dim)))
      .child(div().truncate().child(label))
      .when(!pill, (el) => el.child(Icon("chevron-down", 11).text_color(t.dim)));
  const onKey = (event, cx) => {
    if (event.key === "escape") {
      cx.stop_propagation();
      onOpenChange(false, cx);
    } else if ((event.key === "up" || event.key === "down") && enabled.length) {
      cx.stop_propagation();
      onMove((index + (event.key === "down" ? 1 : enabled.length - 1)) % enabled.length, cx);
    } else if (event.key === "enter" && enabled[index]) {
      cx.stop_propagation();
      onChoose(enabled[index], cx);
    }
  };
  const highlighted = enabled[index]?.id;
  // Built only while open: a long list holds a closed menu on every row.
  const options = (open ? choices : []).flatMap((choice) => [
    ...(choice.divided ? [div().h(1).my(4).flex_none().bg(t.border)] : []),
    v_flex()
      .id(`${id}-option-${choice.id}`)
      .flex_none()
      .min_h(31)
      .px(8)
      .py(5)
      .gap(1)
      .justify_center()
      .rounded(7)
      .text_size(TEXT.tab)
      .text_color(choice.disabled ? t.dim : t.foreground)
      .role("list_box_option")
      .aria_selected(choice.id === value)
      .when(choice.id === highlighted, (el) => el.aria_active_descendant().bg(t.selected))
      .when(!choice.disabled, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => onChoose(choice, cx)),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .min_w(0)
          .when(Boolean(choice.icon), (el) => el.child(choice.icon))
          .child(div().truncate().child(choice.label)),
      )
      .when(Boolean(choice.detail), (el) =>
        el.child(
          div()
            .truncate()
            .when(Boolean(choice.icon), (el) => el.pl(22))
            .text_size(TEXT.caption)
            .text_color(t.dim)
            .child(choice.detail),
        ),
      ),
  ]);
  // A long list shows `maxRows` rows and the wheel moves the window, since the popup can't scroll by itself.
  let shown = options;
  let onWheel;
  if (!open) {
    rowOffsets.delete(id);
    lastHighlight.delete(id);
  }
  if (maxRows && options.length > maxRows) {
    const last = options.length - maxRows;
    const at = Math.max(0, choices.findIndex((c) => c.id === highlighted));
    let top = Math.min(rowOffsets.get(id) ?? 0, last);
    // Follow the highlight only when it moved, so the wheel can leave it behind.
    if (lastHighlight.get(id) !== at) {
      if (at < top) top = at;
      else if (at >= top + maxRows) top = at - maxRows + 1;
      lastHighlight.set(id, at);
    }
    rowOffsets.set(id, top);
    shown = options.slice(top, top + maxRows);
    onWheel = (e, cx) => {
      wheelRemainder += e.delta_lines ? e.delta_lines.y : e.delta.y / 40;
      const steps = Math.trunc(wheelRemainder);
      if (!steps) return;
      wheelRemainder -= steps;
      rowOffsets.set(id, Math.max(0, Math.min(top - steps, last)));
      cx.notify();
    };
  }
  return Popover.new(id)
    .accessibility_label(accessibilityLabel ?? label)
    .open(open)
    .anchor(anchor)
    .track_focus(focus)
    .on_open_change((value, cx) => onOpenChange(value, cx))
    .trigger(button)
    .when(open, (el) => el.content(MenuBody({ id, width, focus, children: shown, onKey, onWheel })));
}

