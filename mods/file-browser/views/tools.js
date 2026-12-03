// The tree's tools, beside the filter: dotfiles, collapse all and expand all.
import { foldersTo } from "../files/filter.js";
import { TOTAL_ROWS } from "../files/model.js";
import { IconButton } from "./ui.js";

const DOTFILES = "file-browser.dotfiles";
// Expand all reads at most this many folders, one command each.
const EXPAND_LIMIT = 200;
const EXPAND_SKIPPED = [".git", "node_modules", ".venv", "__pycache__", "target", "dist", ".next"];

// Shown unless turned off, and remembered on this computer. Storage can be missing or
// refuse, and then the choice lasts until Herdr restarts.
export function savedDotfiles() {
  try {
    return localStorage.getItem(DOTFILES) !== "false";
  } catch {
    return true;
  }
}

export const toolMethods = {
  toggleDotfiles(cx) {
    this.dotfiles = !this.dotfiles;
    try {
      localStorage.setItem(DOTFILES, String(this.dotfiles));
    } catch {
      // Not remembered, but still applied.
    }
    cx.notify();
  },

  // A marker in a folder that closes moves to the folder at the top.
  collapseAll(cx) {
    this.folders.clear();
    for (const path of this.entries.keys()) if (path) this.entries.delete(path);
    for (const path of this.folderLists.keys()) if (path) this.folderLists.delete(path);
    this.allocateEntries();
    if (this.cursor?.includes("/")) this.cursor = foldersTo(this.cursor, false)[0];
    cx.notify();
  },

  // Opens every folder, level by level, up to a limit; huge generated folders stay closed.
  expandAll(cx) {
    const { root, on, context } = this;
    if (!root || this.expanding === context) return;
    this.expanding = context;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        let level = [""];
        let opened = 0;
        while (level.length && opened < EXPAND_LIMIT) {
          const next = [];
          for (const path of level) {
            if (!this.current(context) || opened >= EXPAND_LIMIT || this.shownRows() >= TOTAL_ROWS) return;
            if (path) this.folders.add(path);
            if (path && !this.folderLists.has(path)) {
              opened++;
              await this.loadFolder(path, root, on, context).catch(() => null);
            }
            for (const entry of this.folderLists.get(path) ?? []) {
              if (!entry.dir || EXPAND_SKIPPED.includes(entry.name) || (!this.dotfiles && entry.name.startsWith("."))) continue;
              next.push(path ? `${path}/${entry.name}` : entry.name);
            }
          }
          level = next;
          cx.notify();
        }
      } finally {
        if (this.expanding === context) this.expanding = null;
        this.allocateEntries();
        cx.notify();
      }
    });
  },

  shownRows() {
    let rows = 0;
    for (const list of this.entries.values()) rows += list.length;
    return rows;
  },

  toolButtons() {
    const filtering = Boolean(this.filterText());
    return [
      IconButton({
        id: "files-tool-dotfiles",
        icon: this.dotfiles ? "eye" : "eye-off",
        label: this.dotfiles ? "Hide dotfiles" : "Show dotfiles",
        small: true,
        onClick: (cx) => this.toggleDotfiles(cx),
      }),
      IconButton({
        id: "files-tool-collapse",
        icon: "chevrons-down-up",
        label: "Collapse all",
        small: true,
        disabled: filtering || this.folders.size === 0,
        onClick: (cx) => this.collapseAll(cx),
      }),
      IconButton({
        id: "files-tool-expand",
        icon: "chevrons-up-down",
        label: "Expand all",
        small: true,
        disabled: filtering || this.expanding === this.context,
        onClick: (cx) => this.expandAll(cx),
      }),
    ];
  },
};
