#!/usr/bin/env node
// Microsoft Teams chats over Graph, read only. Prints one JSON object per call.
// Commands: status | login-start | login-poll <device_code> | chats | logout
import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const CLIENT_ID = "14d82eec-204b-4c2f-b7e8-296a70dab67e"; // Microsoft Graph Command Line Tools (public client)
const AUTHORITY = "https://login.microsoftonline.com/organizations/oauth2/v2.0";
const SCOPE = "Chat.Read User.Read offline_access";
const HOME = process.env.HERDR_APP_HOME || join(homedir(), ".config/herdr-app");
const TOKEN_FILE = join(HOME, "data/teams-chats/token.json");
const PENDING_FILE = join(HOME, "data/teams-chats/pending.json");

const out = (o) => console.log(JSON.stringify(o));
const readTokens = () => (existsSync(TOKEN_FILE) ? JSON.parse(readFileSync(TOKEN_FILE, "utf8")) : null);
const saveTokens = (t) => {
  mkdirSync(dirname(TOKEN_FILE), { recursive: true });
  writeFileSync(TOKEN_FILE, JSON.stringify(t));
  chmodSync(TOKEN_FILE, 0o600);
};
const form = (o) => new URLSearchParams(o).toString();
const post = async (url, body) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form(body) });
  return r.json();
};

async function accessToken() {
  const t = readTokens();
  if (!t) return null;
  if (t.expires_at > Date.now() + 60000) return t;
  const j = await post(`${AUTHORITY}/token`, { client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: t.refresh_token, scope: SCOPE });
  if (!j.access_token) return null;
  const next = { ...t, access_token: j.access_token, refresh_token: j.refresh_token ?? t.refresh_token, expires_at: Date.now() + j.expires_in * 1000 };
  saveTokens(next);
  return next;
}

const graph = async (t, path) => {
  const r = await fetch(`https://graph.microsoft.com/v1.0${path}`, { headers: { authorization: `Bearer ${t.access_token}` } });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message ?? `HTTP ${r.status}`);
  return j;
};

const text = (html) =>
  (html ?? "").replace(/<attachment[^>]*><\/attachment>/g, "[attachment]").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, " ").trim();

const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === "login-start") {
    const j = await post(`${AUTHORITY}/devicecode`, { client_id: CLIENT_ID, scope: SCOPE });
    if (!j.device_code) throw new Error(j.error_description ?? "device code refused");
    const pending = { code: j.user_code, url: j.verification_uri, device: j.device_code, interval: j.interval, expiresAt: Date.now() + j.expires_in * 1000 };
    mkdirSync(dirname(PENDING_FILE), { recursive: true });
    writeFileSync(PENDING_FILE, JSON.stringify(pending));
    out(pending);
  } else if (cmd === "pending") {
    const p = existsSync(PENDING_FILE) ? JSON.parse(readFileSync(PENDING_FILE, "utf8")) : null;
    out({ pending: p && p.expiresAt > Date.now() ? p : null });
  } else if (cmd === "login-poll") {
    const j = await post(`${AUTHORITY}/token`, { client_id: CLIENT_ID, grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: arg });
    if (j.access_token) {
      const t = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + j.expires_in * 1000 };
      const me = await graph(t, "/me?$select=id,displayName");
      saveTokens({ ...t, me: { id: me.id, name: me.displayName } });
      rmSync(PENDING_FILE, { force: true });
      out({ ok: true });
    } else out({ pending: j.error === "authorization_pending" || j.error === "slow_down", error: j.error === "authorization_pending" ? null : j.error_description ?? j.error });
  } else if (cmd === "logout") {
    rmSync(TOKEN_FILE, { force: true });
    rmSync(PENDING_FILE, { force: true });
    out({ ok: true });
  } else {
    const t = await accessToken();
    if (!t) out({ signedOut: true });
    else if (cmd === "status") out({ signedIn: true, me: t.me });
    else if (cmd === "chats") {
      const j = await graph(t, "/me/chats?$expand=lastMessagePreview,members&$top=50&$orderby=lastMessagePreview/createdDateTime%20desc");
      const chats = j.value.map((c) => {
        const others = (c.members ?? []).filter((m) => m.userId !== t.me?.id).map((m) => m.displayName).filter(Boolean);
        const p = c.lastMessagePreview;
        return {
          id: c.id,
          type: c.chatType,
          name: c.topic || others.join(", ") || "Chat",
          members: (c.members ?? []).length,
          url: c.webUrl,
          from: p?.from?.user?.displayName ?? "",
          mine: p?.from?.user?.id === t.me?.id,
          preview: p && p.messageType === "message" ? text(p.body?.content) : "",
          at: p?.createdDateTime ?? c.lastUpdatedDateTime ?? "",
        };
      });
      out({ me: t.me, chats });
    } else throw new Error(`unknown command ${cmd}`);
  }
} catch (e) {
  out({ error: String(e.message ?? e) });
}
