// Teams Chats: a read-only list of your Microsoft Teams chats. A row opens the chat in the web.
// Graph is called by bin/teams.mjs (device-code sign-in, token kept in data/teams-chats/token.json).
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, appHome, checking } from "herdr";

const NODE = "/usr/bin/node";
const POLL_MS = 60000;
const TIMEOUT_MS = 30000;
const helper = () => `${appHome()}/mods/teams-chats/bin/teams.mjs`;

const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

export default class TeamsChats extends View {
  init(props, cx) {
    this.state = "loading"; // loading | out | login | list | error
    this.chats = [];
    this.me = null;
    this.login = null;
    this.error = "";
    this.filter = "all"; // all | direct | groups
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(POLL_MS, () => { if (this.state === "list") this.refresh(cx); });
  }

  async run(args) {
    const r = await exec(NODE, [helper(), ...args], { timeout: TIMEOUT_MS }).catch((e) => ({ stdout: JSON.stringify({ error: String(e) }) }));
    try { return JSON.parse(r.stdout.trim().split("\n").pop()); } catch { return { error: (r.stderr || r.stdout || "no answer").slice(0, 200) }; }
  }

  async refresh(cx) {
    const j = await this.run(["chats"]);
    if (j.signedOut) {
      const saved = this.login ? null : (await this.run(["pending"])).pending;
      if (saved) return this.waitLogin(saved, cx);
      this.state = this.login ? "login" : "out";
    }
    else if (j.error) { this.error = j.error; if (this.state !== "list") this.state = "error"; }
    else { this.chats = j.chats; this.me = j.me; this.state = "list"; this.error = ""; }
    cx.notify();
  }

  async startLogin(cx) {
    const j = await this.run(["login-start"]);
    if (j.error) { this.error = j.error; this.state = "error"; return cx.notify(); }
    exec("xdg-open", [j.url], { timeout: 5000 }).catch(() => null);
    this.waitLogin(j, cx);
  }

  // Shows the code and polls until the sign-in is approved; the code is saved by the helper, so a reload resumes it.
  waitLogin(j, cx) {
    this.login = j;
    this.state = "login";
    cx.notify();
    const until = j.expiresAt;
    const poll = () => cx.timer.after((j.interval || 5) * 1000, async () => {
      if (this.login !== j) return;
      if (Date.now() > until) { this.login = null; this.state = "out"; return cx.notify(); }
      const p = await this.run(["login-poll", j.device]);
      if (this.login !== j) return;
      if (p.ok) { this.login = null; this.state = "loading"; cx.notify(); return this.refresh(cx); }
      if (!p.pending) { this.login = null; this.error = p.error ?? "sign-in failed"; this.state = "error"; return cx.notify(); }
      poll();
    });
    poll();
  }

  open(url) {
    if (url) exec("xdg-open", [url], { timeout: 5000 }).catch(() => null);
  }

  button(id, label, onClick, t, primary = false) {
    return div().id(id).px(12).h(28).flex().items_center().rounded(6).cursor_pointer().text_size(12)
      .bg(primary ? t.accent : t.raised).text_color(primary ? t.accent_foreground : t.foreground)
      .hover((s) => s.opacity(0.85)).on_click((_e, cx) => onClick(cx)).child(label);
  }

  message(t, ...children) {
    return v_flex().flex_1().items_center().justify_center().gap(10).px(16).text_size(12).text_color(t.muted).children(children);
  }

  row(c, t) {
    const initial = (c.name || "?").trim().charAt(0).toUpperCase();
    const preview = c.preview ? `${c.mine ? "You: " : c.type !== "oneOnOne" && c.from ? `${c.from.split(" ")[0]}: ` : ""}${c.preview}` : "";
    return h_flex().id(`chat-${c.id}`).gap(10).px(10).py(8).items_center().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip("Open in Teams (web)").on_click(() => this.open(c.url))
      .child(div().size(32).flex_none().flex().items_center().justify_center().rounded(16).bg(c.type === "oneOnOne" ? t.selected : t.raised)
        .text_size(13).text_color(t.foreground).child(c.type === "oneOnOne" ? initial : c.type === "meeting" ? "M" : "G"))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(c.name))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(ago(c.at))))
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(preview || " ")));
  }

  render() {
    const t = theme();
    const root = v_flex().size_full().bg(t.surface);
    const header = h_flex().px(12).h(40).flex_none().items_center().gap(8).border_b(1).border_color(t.border)
      .child(div().flex_1().text_size(13).font_medium().text_color(t.foreground).child("Teams chats"))
      .when(this.state === "list", (el) => el
        .child(this.button("teams-filter", this.filter === "all" ? "All" : this.filter === "direct" ? "Direct" : "Groups",
          (cx) => { this.filter = this.filter === "all" ? "direct" : this.filter === "direct" ? "groups" : "all"; cx.notify(); }, t))
        .child(this.button("teams-refresh", "↻", (cx) => this.refresh(cx), t)));
    root.child(header);

    if (this.state === "loading") return root.child(this.message(t, "Loading chats…"));
    if (this.state === "out")
      return root.child(this.message(t, "Sign in with Microsoft to see your chats.", this.button("teams-login", "Sign in", (cx) => this.startLogin(cx), t, true)));
    if (this.state === "login")
      return root.child(this.message(t,
        "Enter this code at microsoft.com/devicelogin:",
        div().text_size(22).font_semibold().text_color(t.foreground).child(this.login?.code ?? ""),
        this.button("teams-open", "Open sign-in page", () => this.open(this.login?.url), t, true),
        this.button("teams-cancel", "Cancel", (cx) => { this.login = null; this.state = "out"; this.run(["logout"]); cx.notify(); }, t)));
    if (this.state === "error")
      return root.child(this.message(t, div().text_color(t.blocked).child(this.error),
        this.button("teams-retry", "Retry", (cx) => { this.state = "loading"; cx.notify(); this.refresh(cx); }, t),
        this.button("teams-relogin", "Sign in again", (cx) => this.startLogin(cx), t)));

    const shown = this.chats.filter((c) => this.filter === "all" || (this.filter === "direct" ? c.type === "oneOnOne" : c.type !== "oneOnOne"));
    return root.child(v_flex().id("teams-list").flex_1().min_h(0).overflow_y_scroll().p(6).gap(1)
      .children(shown.length ? shown.map((c) => this.row(c, t)) : [div().p(12).text_size(12).text_color(t.muted).child("No chats.")]));
  }
}
