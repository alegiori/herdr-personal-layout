// Teams Chat Notifications, drawn as Teams' chat list, without Microsoft sign-in:
//   Recent   the messages Teams showed as desktop notifications, one row per sender with the
//            picture the notification carried (else initials), collected
//            by bin/watch.py into data/teams-chat-notifications/notifications.jsonl while Herdr runs
//   Pinned   chats you saved with their Teams link, opened in Teams in one click
// A recent sender with a pinned chat of the same name opens that chat; others open Teams.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { exec, theme, appHome, checking, readTextFile, settings } from "herdr";

const READ_MS = 3000;
const TEAMS_URL = "https://teams.microsoft.com/v2/";
// teams.microsoft.com, teams.live.com, or the newer teams.cloud.microsoft (no .com).
const TEAMS_LINK = /^(https:\/\/teams\.((microsoft|live)\.com|cloud\.microsoft)\/|msteams:)/;
const RECENT_SHOWN = 30;
const folder = () => `${appHome()}/data/teams-chat-notifications`;
const Icon = (name, size = 14) => svg(`mods/teams-chat-notifications/icons/${name}.svg`).size(size).flex_none();

// Teams' look: its purple brand colour, and the soft avatar colours it gives people without a photo.
const TEAMS = {
  dark: { brand: "#7f85f5", onBrand: "#ffffff", brandSoft: "#2f2f4a", unread: "#ffffff" },
  light: { brand: "#5b5fc7", onBrand: "#ffffff", brandSoft: "#e8ebfa", unread: "#242424" },
};
const AVATARS = [
  ["#e9c7cd", "#751d1f"],
  ["#f9d9c2", "#8a3707"],
  ["#c9e7f2", "#004e6b"],
  ["#d2ccf8", "#3b2e8e"],
  ["#ccead2", "#0b5a08"],
  ["#f6d1e9", "#6d0e4d"],
  ["#c3e0dc", "#0f5a50"],
  ["#e2d3be", "#5e4519"],
];
const teams = () => TEAMS[settings().dark === false ? "light" : "dark"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// As Teams writes times: today the hour, then Yesterday, the weekday, the date.
const when = (ms) => {
  const at = new Date(ms);
  if (!Number.isFinite(at.getTime())) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (at >= today) return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const days = Math.floor((today - at) / 86400000) + 1;
  if (days === 1) return "Yesterday";
  if (days < 7) return WEEKDAYS[at.getDay()];
  return `${at.getDate()}/${at.getMonth() + 1}`;
};

// Letters only, so "[AIDA] Senior" gives AS.
const initials = (name) =>
  (name || "")
    .split(/[\s,]+/)
    .map((w) => w.match(/[\p{L}\p{N}]/u)?.[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";
const avatarColors = (name) => {
  let hash = 0;
  for (const ch of name || "") hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATARS[hash % AVATARS.length];
};
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

// Remembered on this computer; storage can be missing or refuse.
function saved(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered, still applied.
  }
}

export default class TeamsChats extends View {
  init(_props, cx) {
    this.messages = [];
    this.raw = null;
    this.pins = saved("pins", []); // [{ name, link }]
    this.seen = saved("seen", {}); // sender → last time its row was opened
    this.pinning = false;
    this.pinError = "";
    this.pinName = InputState.new({ placeholder: "Chat name, as Teams shows it" });
    this.pinLink = InputState.new({ placeholder: "Teams link (Copy link in the chat)" });
    this.pinLink.on("submit", (_e, cx) => this.savePin(cx));
    if (checking()) return;
    this.startWatcher();
    this.readMessages(cx);
    cx.timer.every(READ_MS, (cx) => this.readMessages(cx));
  }

  // Detached, so it outlives this read; it stops itself when Herdr quits, and a second copy exits.
  startWatcher() {
    const script = `${appHome()}/mods/teams-chat-notifications/bin/watch.py`;
    exec("sh", ["-c", 'setsid -f python3 -I "$0" "$1" >/dev/null 2>&1 </dev/null', script, folder()], { timeout: 5000 }).catch(() => null);
  }

  readMessages(cx) {
    cx.spawn(async (cx) => {
      const raw = await readTextFile(`${folder()}/notifications.jsonl`).catch(() => "");
      if (raw === this.raw) return;
      this.raw = raw;
      this.messages = raw
        .split("\n")
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter((m) => m?.from);
      cx.notify();
    });
  }

  // One row per sender, newest first, with how many arrived since the row was last opened.
  conversations() {
    const bySender = new Map();
    for (const m of this.messages) {
      const c = bySender.get(m.from) ?? { name: m.from, count: 0, last: null };
      c.last = m;
      if (m.at > (this.seen[m.from] ?? 0)) c.count += 1;
      bySender.set(m.from, c);
    }
    return [...bySender.values()].sort((a, b) => b.last.at - a.last.at).slice(0, RECENT_SHOWN);
  }

  open(url) {
    if (url) exec("xdg-open", [url], { timeout: 5000 }).catch(() => null);
  }

  openConversation(c, cx) {
    this.seen[c.name] = Date.now();
    save("seen", this.seen);
    this.open(this.pins.find((p) => sameName(p.name, c.name))?.link ?? TEAMS_URL);
    cx.notify();
  }

  clearRecent(cx) {
    for (const m of this.messages) this.seen[m.from] = Date.now();
    save("seen", this.seen);
    cx.notify();
  }

  startPin(name, cx) {
    this.pinning = true;
    this.pinError = "";
    this.pinName.set_value(name ?? "");
    this.pinLink.set_value("");
    (name ? this.pinLink : this.pinName).focus();
    cx.notify();
  }

  savePin(cx) {
    const name = this.pinName.value().trim();
    const link = this.pinLink.value().trim();
    if (!name) this.pinError = "Give the chat a name.";
    else if (!TEAMS_LINK.test(link)) this.pinError = "Paste a Teams link: in the chat, open ⋯ and choose Copy link.";
    else {
      this.pins = [...this.pins.filter((p) => !sameName(p.name, name)), { name, link }];
      save("pins", this.pins);
      this.pinning = false;
      this.pinError = "";
    }
    cx.notify();
  }

  removePin(pin, cx) {
    this.pins = this.pins.filter((p) => p !== pin);
    save("pins", this.pins);
    cx.notify();
  }

  // ---- drawing

  // A Teams button: filled brand purple, or outlined.
  button(id, label, onClick, t, primary = false) {
    const c = teams();
    return h_flex()
      .id(id)
      .h(32)
      .px(12)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .text_size(13)
      .font_semibold()
      .when(primary, (el) => el.bg(c.brand).text_color(c.onBrand).hover((s) => s.opacity(0.9)))
      .when(!primary, (el) => el.border_1().border_color(t.input).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => onClick(cx))
      .child(label);
  }

  iconButton(id, icon, label, onClick, t) {
    return div()
      .id(id)
      .size(28)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .text_color(t.muted)
      .tooltip(label)
      .hover((s) => s.bg(t.hover).text_color(teams().brand))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(Icon(icon, 15));
  }

  // The newest picture a notification from this name carried, if any.
  pictureOf(name) {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.avatar && sameName(m.from, name)) return m.avatar;
    }
    return null;
  }

  // The chat's picture from Teams, else Teams' coloured initials.
  avatar(name) {
    const picture = this.pictureOf(name);
    if (picture) return image(picture).size(36).flex_none().rounded(18);
    const [bg, fg] = avatarColors(name);
    return div()
      .size(36)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(18)
      .bg(bg)
      .text_color(fg)
      .text_size(13)
      .font_semibold()
      .child(initials(name));
  }

  sectionTitle(label, t, action = null) {
    return h_flex()
      .h(32)
      .px(12)
      .mt(8)
      .gap(6)
      .flex_none()
      .items_center()
      .child(div().flex_1().text_size(12).font_semibold().text_color(t.muted).child(label))
      .when(Boolean(action), (el) => el.child(action));
  }

  conversationRow(c, t) {
    const colors = teams();
    const unread = c.count > 0;
    const pinned = this.pins.some((p) => sameName(p.name, c.name));
    return h_flex()
      .id(`teams-recent-${c.name}`)
      .h(56)
      .flex_none()
      .gap(12)
      .px(12)
      .items_center()
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(pinned ? "Open this chat in Teams" : "Open Teams")
      .on_click((_e, cx) => this.openConversation(c, cx))
      .child(this.avatar(c.name))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(14)
                  .when(unread, (el) => el.font_bold().text_color(colors.unread))
                  .child(c.name),
              )
              .child(div().flex_none().text_size(12).text_color(unread ? colors.brand : t.dim).child(when(c.last.at))),
          )
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(12)
                  .when(unread, (el) => el.font_semibold().text_color(t.foreground))
                  .when(!unread, (el) => el.text_color(t.muted))
                  .child(c.last.text.split("\n")[0] || " "),
              )
              .when(unread, (el) =>
                el.child(
                  div()
                    .h(18)
                    .min_w(18)
                    .px(5)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(9)
                    .bg(colors.brand)
                    .text_color(colors.onBrand)
                    .text_size(11)
                    .font_bold()
                    .child(String(c.count)),
                ),
              ),
          ),
      )
      .when(!pinned, (el) => el.child(this.iconButton(`teams-pin-from-${c.name}`, "plus", "Pin this chat", (cx) => this.startPin(c.name, cx), t)));
  }

  pinRow(pin, index, t) {
    return h_flex()
      .id(`teams-pin-${index}`)
      .h(48)
      .flex_none()
      .gap(12)
      .px(12)
      .items_center()
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip("Open in Teams")
      .on_click(() => this.open(pin.link))
      .child(this.avatar(pin.name))
      .child(div().flex_1().min_w(0).truncate().text_size(14).child(pin.name))
      .child(this.iconButton(`teams-unpin-${index}`, "x", "Unpin", (cx) => this.removePin(pin, cx), t));
  }

  pinForm(t) {
    const field = (state) =>
      div().h(32).px(8).flex().items_center().rounded(4).bg(t.background).border_b(2).border_color(teams().brand).child(Input.new(state).w_full().text_size(13));
    return v_flex()
      .mx(12)
      .p(12)
      .gap(8)
      .rounded(6)
      .bg(t.raised)
      .child(field(this.pinName))
      .child(field(this.pinLink))
      .when(Boolean(this.pinError), (el) => el.child(div().text_size(12).whitespace_normal().text_color(t.blocked).child(this.pinError)))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(
            this.button("teams-pin-cancel", "Cancel", (cx) => {
              this.pinning = false;
              cx.notify();
            }, t),
          )
          .child(this.button("teams-pin-save", "Pin", (cx) => this.savePin(cx), t, true)),
      );
  }

  render() {
    const t = theme();
    const conversations = this.conversations();
    // Same card header as the other panel mods (Notes, Hurbie).
    const header = h_flex()
      .h(42)
      .flex_none()
      .px(14)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().flex_1().font_semibold().child("Teams"))
      .child(
        h_flex()
          .id("teams-open-app")
          .h(28)
          .px(10)
          .items_center()
          .rounded(7)
          .bg(t.solid)
          .text_color(t.solid_foreground)
          .text_size(12)
          .font_medium()
          .cursor_pointer()
          .hover((s) => s.opacity(0.88))
          .on_click(() => this.open(TEAMS_URL))
          .child("Open Teams"),
      );
    const body = v_flex().id("teams-list").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(8);
    body.child(this.sectionTitle("Pinned", t, this.iconButton("teams-pin-add", "plus", "Pin a chat", (cx) => this.startPin(null, cx), t)));
    if (this.pinning) body.child(this.pinForm(t));
    if (!this.pins.length && !this.pinning)
      body.child(div().px(12).py(4).text_size(12).whitespace_normal().text_color(t.muted).child("Pin chats you use often: + then paste the chat's link from Teams (⋯ → Copy link)."));
    body.children(this.pins.map((pin, i) => this.pinRow(pin, i, t)));
    body.child(
      this.sectionTitle(
        "Recent",
        t,
        conversations.some((c) => c.count) ? this.iconButton("teams-clear", "check", "Mark all as read", (cx) => this.clearRecent(cx), t) : null,
      ),
    );
    if (!conversations.length)
      body.child(
        div()
          .px(12)
          .py(4)
          .text_size(12)
          .whitespace_normal()
          .text_color(t.muted)
          .child("New messages appear here when Teams shows a desktop notification. Keep Teams open, with notifications allowed."),
      );
    body.children(conversations.map((c) => this.conversationRow(c, t)));
    return v_flex()
      .id("teams")
      .size_full()
      .min_h(0)
      .rounded(10)
      .overflow_hidden()
      .bg(t.background)
      .border_1()
      .border_color(t.border)
      .text_color(t.foreground)
      .text_size(13)
      .child(header)
      .child(body);
  }
}
