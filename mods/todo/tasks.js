// Google Tasks: the access token from google.py, and the few API calls the view needs.
// https://developers.google.com/tasks/reference/rest
import { appHome, exec } from "herdr";

const API = "https://tasks.googleapis.com/tasks/v1";
const PAGE = 100;
const SIGN_IN_TIMEOUT_MS = 310000;
// google.py's exit codes.
export const NO_CLIENT = 2;
export const NOT_SIGNED_IN = 3;

export class TasksError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

const script = () => `${appHome()}/mods/todo/google.py`;

async function runScript(command, timeout) {
  const result = await exec("python3", [script(), command], timeout ? { timeout } : {});
  if (result.code !== 0) throw new TasksError(result.stderr.trim() || `google.py ${command} failed`, result.code);
  return JSON.parse(result.stdout || "{}");
}

export class Google {
  constructor() {
    this.cached = null;
  }

  // Opens the browser and waits up to five minutes for the person to sign in.
  async signIn() {
    this.cached = await runScript("auth", SIGN_IN_TIMEOUT_MS);
  }

  async signOut() {
    this.cached = null;
    await runScript("signout");
  }

  async token() {
    if (!this.cached || this.cached.expires_at * 1000 < Date.now() + 60000) this.cached = await runScript("token");
    return this.cached.access_token;
  }

  // A refused token is fetched again once: it may have been revoked or expired early.
  async call(path, { method = "GET", body } = {}, retry = true) {
    const headers = { Authorization: `Bearer ${await this.token()}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (response.status === 401 && retry) {
      this.cached = null;
      return this.call(path, { method, body }, false);
    }
    const text = await response.text();
    if (!response.ok) {
      let message = text;
      try {
        message = JSON.parse(text).error?.message ?? text;
      } catch {
        // Not JSON: the text as it came.
      }
      throw new TasksError(`Google Tasks: ${message}`.slice(0, 300));
    }
    return text ? JSON.parse(text) : null;
  }

  async pages(path) {
    const items = [];
    let pageToken = null;
    do {
      const sep = path.includes("?") ? "&" : "?";
      const page = await this.call(`${path}${sep}maxResults=${PAGE}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`);
      items.push(...(page?.items ?? []));
      pageToken = page?.nextPageToken ?? null;
    } while (pageToken);
    return items;
  }

  lists() {
    return this.pages("/users/@me/lists");
  }

  // A new task list, which the app shows after the existing ones.
  createList(title) {
    return this.call("/users/@me/lists", { method: "POST", body: { title } });
  }

  // Completed and hidden (cleared) ones too, as the app's Completed section shows them.
  tasks(listId) {
    return this.pages(`/lists/${encodeURIComponent(listId)}/tasks?showCompleted=true&showHidden=true`);
  }

  setDone(listId, taskId, done) {
    return this.call(`/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: done ? { status: "completed" } : { status: "needsAction", completed: null },
    });
  }

  // A new task goes first in its list, as in the app; with `parent`, first among its subtasks.
  add(listId, title, parent = null) {
    const under = parent ? `?parent=${encodeURIComponent(parent)}` : "";
    return this.call(`/lists/${encodeURIComponent(listId)}/tasks${under}`, { method: "POST", body: { title } });
  }

  // Only the fields given change: title, notes, due ("YYYY-MM-DDT00:00:00.000Z" or null).
  update(listId, taskId, fields) {
    return this.call(`/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body: fields });
  }

  remove(listId, taskId) {
    return this.call(`/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
  }

  // To the top of another list.
  move(listId, taskId, destination) {
    return this.call(
      `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}/move?destinationTasklist=${encodeURIComponent(destination)}`,
      { method: "POST" },
    );
  }
}
