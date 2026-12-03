// Frequent folders, above the tree: the ones it showed most, to show one again in a click.
// A picked folder stays in the tree until another pane takes focus or "Follow terminal".
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, home, readTextFile, setShared, shared } from "herdr";
import { baseName } from "../files/model.js";
import { TEXT, Icon, TextButton } from "./ui.js";

const RECENT = "file-browser.recent";
// More are counted than shown, so a folder can climb into the list.
const RECENT_LIMIT = 30;
const RECENT_SHOWN = 5;

// Shared state, so every copy of this mod (the panel, the sidebar) counts into one list.
function savedRecent() {
  const list = shared(RECENT);
  return Array.isArray(list) ? list.filter((f) => typeof f?.path === "string") : [];
}

// The counts kept before, in the panel copy's own storage, added to the shared list once.
async function oldRecent() {
  try {
    const store = JSON.parse(await readTextFile(`${appHome()}/data/file-browser/store.json`));
    const list = JSON.parse(store[RECENT] ?? "[]");
    return Array.isArray(list) ? list.filter((f) => typeof f?.path === "string") : [];
  } catch {
    return [];
  }
}

// Most visited first; between equal counts, the latest visit.
const byVisits = (a, b) => (b.visits ?? 1) - (a.visits ?? 1) || (b.last ?? 0) - (a.last ?? 0);

const sameFolder = (a, b) => a.path === b.path && (a.on ?? null) === (b.on ?? null);

// The folder holding it, with the home folder as ~.
function parentLabel(path) {
  const parent = path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
  const own = home();
  return own && (parent === own || parent.startsWith(`${own}/`)) ? `~${parent.slice(own.length)}` : parent;
}

export const recentMethods = {
  // Each visit adds one to the folder's count; the least visited go first when the list is full.
  rememberFolder(path, on) {
    const saved = savedRecent();
    const before = saved.find((f) => sameFolder(f, { path, on: on ?? null }));
    const folder = { path, on: on ?? null, visits: (before?.visits ?? 0) + 1, last: Date.now() };
    const list = [folder, ...saved.filter((f) => f !== before)].sort(byVisits).slice(0, RECENT_LIMIT);
    setShared(RECENT, list);
  },

  importOldRecent(cx) {
    if (shared(`${RECENT}.imported`)) return;
    setShared(`${RECENT}.imported`, true);
    cx.spawn(async (cx) => {
      const list = savedRecent();
      for (const old of await oldRecent()) {
        const same = list.find((f) => sameFolder(f, old));
        if (same) same.visits = (same.visits ?? 1) + (old.visits ?? 1);
        else list.push(old);
      }
      setShared(RECENT, list.sort(byVisits).slice(0, RECENT_LIMIT));
      cx.notify();
    });
  },

  // Shows the folder in the tree until the followed place changes.
  openRecent(folder, cx) {
    const followed = this.followedLocation();
    this.pinned = { from: JSON.stringify(followed), place: { cwd: folder.path, on: folder.on ?? null, space: followed.space } };
    this.refresh(cx);
    cx.notify();
  },

  followTerminal(cx) {
    this.pinned = null;
    this.refresh(cx);
    cx.notify();
  },

  recentRow(folder, index, t) {
    return h_flex()
      .id(`files-recent-${index}`)
      .h(24)
      .flex_none()
      .px(8)
      .gap(6)
      .min_w(0)
      .items_center()
      .rounded(7)
      .text_size(TEXT.small)
      .cursor_pointer()
      .tooltip(folder.on ? `${folder.on}: ${folder.path}` : folder.path)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.openRecent(folder, cx))
      .child(Icon("folder", 14).text_color(t.muted))
      .child(div().flex_none().max_w(140).truncate().child(baseName(folder.path) || folder.path))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(parentLabel(folder.path)));
  },

  recentView(t) {
    const shown = { path: this.root, on: this.on ?? null };
    const folders = savedRecent().filter((f) => !sameFolder(f, shown)).sort(byVisits).slice(0, RECENT_SHOWN);
    if (!folders.length && !this.pinned) return null;
    return v_flex()
      .id("files-recent")
      .flex_none()
      .px(6)
      .py(6)
      .gap(1)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .h(22)
          .px(8)
          .items_center()
          .justify_between()
          .child(div().text_size(TEXT.caption).font_medium().text_color(t.dim).child("Frequent"))
          .when(Boolean(this.pinned), (el) =>
            el.child(TextButton({ id: "files-recent-follow", label: "Follow terminal", onClick: (cx) => this.followTerminal(cx) })),
          ),
      )
      .children(folders.map((f, i) => this.recentRow(f, i, t)));
  },
};
