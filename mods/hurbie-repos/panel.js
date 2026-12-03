// The panel: areas → packages with each repo's branch, sync and changes; a repo with changes
// opens into its commit box and file groups (stage, unstage, discard, inline diff).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, run, theme, settings, window, shared, notify, checking, openOverlay, exec, home } from "herdr";
import { discover, allRepos, loadStatus, loadFiles, loadDiff, refOf, dirty, unsynced, noUpstream, offPin, notable, syncNeeded, tracksBase } from "./model.js";
import { featureGroups, gitlabWebUrl, isProtected } from "./rules.js";
import { perform, slim } from "./ops.js";
import { Pipelines, POLL as PIPE_POLL, ACTIVE } from "./pipelines.js";
import { openDialog, icon, perform_and_report } from "./menu.js";

const POLL_MS = 60000, OPEN_POLL_MS = 5000, CONCURRENCY = 6;
const GRAPH = (name) => `mods/hurbie-repos/icons/${name}.svg`;
const CHEVRON = (open) => `mods/better-sidebar/icons/chevron-${open ? "down" : "right"}.svg`;
// GitLab pipeline status → glyph and colour name of the theme.
const PIPE = { success: ["✓", "ansi2"], failed: ["✕", "ansi1"], running: ["◔", "ansi3"], pending: ["◔", "ansi3"], created: ["○", "dim"], waiting_for_resource: ["○", "dim"],
  preparing: ["◔", "ansi3"], scheduled: ["○", "dim"], canceled: ["⊘", "dim"], canceling: ["⊘", "dim"], skipped: ["⊘", "dim"], manual: ["▷", "dim"] };
const COMMIT_MODES = [["smart", "Commit"], ["staged", "Commit Staged"], ["all", "Commit All"], ["tracked", "Commit All (Tracked)"], ["amend", "Commit (Amend)"]];

const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(`hurbie-repos:${key}`)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`hurbie-repos:${key}`, JSON.stringify(value)); } catch { /* storage may be blocked */ } },
};

export class Panel {
  init(cx) {
    this.w = null; this.state = "loading"; this.error = null;
    // A command left in the shared store by an earlier session must not run again.
    this.cmdSeen = shared("hurbie-repos.cmd")?.at;
    this.groupBy = store.get("groupBy", "area");
    this.attentionOnly = store.get("attentionOnly", false);
    this.closedAreas = new Set(store.get("closedAreas", [])); this.openedAreas = new Set(store.get("openedAreas", []));
    this.foldedDirs = new Set(); this.states = new Map(); this.toggled = new Map();
    // Commit boxes made here, where the placeholder shows; a repo's dialog takes a free one.
    this.inputPool = Array.from({ length: 16 }, () => {
      const slot = { input: InputState.new({ placeholder: "Message (commit)" }), st: null, dir: null };
      slot.input.on("change", (_e, cx) => { if (slot.st) { slot.st.message = slot.input.value(); cx.notify(); } });
      slot.input.on("submit", (_e, cx) => { if (slot.st) this.commit(slot.dir, slot.st.mode, cx); });
      return slot;
    });
    this.busy = new Set(); this.seen = null;
    this.query = "";
    this.stackClosed = store.get("stackClosed", false);
    this.chosen = store.get("context", null); this.running = []; this.runningAt = 0;
    this.filterInput = InputState.new({ placeholder: "Search repos" });
    this.filterInput.on("change", (_e, cx) => { this.query = this.filterInput.value().trim().toLowerCase(); cx.notify(); });
    this.handle = cx.focus_handle();
    if (checking()) return;
    this.reload(cx); this.loadRunning(cx);
    cx.timer.every(OPEN_POLL_MS, (cx) => this.tick(cx));
  }

  // ---- data

  // The folder to look in: the chosen hurbie context, else the active space.
  folder() {
    if (this.chosen) return `${home()}/hurbie_contexts/${this.chosen}`;
    const sp = spaces().find((s) => s.active);
    return sp?.machine ? null : sp?.folder ?? null;
  }

  // The context the shown workspace belongs to: hurbie_contexts/<name>/…
  contextName() { return /\/hurbie_contexts\/([^/]+)\//.exec(`${this.w?.ws ?? ""}/`)?.[1] ?? null; }

  // Contexts whose container is up: their names are hurbie_<context>_<id>_<stack>-1.
  loadRunning(cx) {
    if (this.runningBusy) return;
    this.runningBusy = true;
    exec("bash", ["-c", "docker ps --format '{{.Names}}'"], { timeout: 15000 }).then((r) => {
      const names = r.code === 0 ? r.stdout.split("\n").map((n) => /^hurbie_(.+?)_[0-9a-f]{12}_/.exec(n)?.[1]).filter(Boolean) : [];
      this.running = [...new Set(names)].sort();
    }).catch(() => {}).finally(() => { this.runningBusy = false; this.runningAt = Date.now(); cx.notify(); });
  }

  contextMenu(cx) {
    this.loadRunning(cx);
    const current = this.contextName(), names = [...new Set([...this.running, ...(current ? [current] : [])])].sort();
    const items = names.map((n) => ({ label: `${n}${this.running.includes(n) ? "" : "  (not running)"}`, icon: n === current ? GRAPH("check") : "repos", run: { type: "context", name: n } }));
    if (!items.length) items.push({ label: "No hurbie container is running", icon: "repos", run: { type: "context", name: current } });
    items.push({ separator: true }, { label: "Follow the active space", icon: GRAPH("refresh"), run: { type: "context", name: null } });
    this.openMenu(items);
  }
  own() { return shared("hurbie-repos.own") || this.w?.manifestOwn?.own || null; }
  ctx() {
    return { own: this.own(), ws: this.w.ws, stackDir: this.w.stack?.dir ?? null,
      areas: this.w.areas.map((a) => ({ name: a.name, metaDir: a.dir, pinned: a.pinned })) };
  }

  reload(cx) {
    const folder = this.folder();
    if (!folder) { this.state = "none"; this.error = "Open a space on this machine."; cx.notify(); return; }
    const gen = (this.gen = (this.gen ?? 0) + 1);
    this.folderAt = folder; this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const w = await discover(folder);
        if (gen !== this.gen) return;
        if (!w) { this.w = null; this.state = "none"; this.error = "No hurbie workspace here (no dev/ folder with storage/ or data/)."; return; }
        this.w = w; this.state = "ready"; cx.notify();
        if (this.pipes?.ws !== w.ws) { this.pipes = new Pipelines(w.ws); this.pipesAt = 0; }
        await this.refreshAll(cx, gen, true);
      } catch (e) { this.state = "none"; this.error = String(e.message ?? e); }
      finally { if (gen === this.gen) { this.loading = false; this.lastAll = Date.now(); } cx.notify(); }
    });
    cx.notify();
  }

  async refreshAll(cx, gen = this.gen, force = false) {
    const queue = allRepos(this.w), own = this.own();
    let n = 0;
    const worker = async () => {
      while (queue.length && gen === this.gen) {
        const r = queue.shift();
        await loadStatus(r, own);
        if (++n % 8 === 0) cx.notify();
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    this.loadPipes(cx, force);
    for (const a of this.w.areas) for (const r of a.stackPinned ? [a.meta] : a.packages) if (r) r.pinFromLine = a.stackPinned || a.meta?.status?.branch === a.pinned;
    cx.notify();
  }

  loadPipes(cx, force = false) {
    if (!this.pipes || !this.w) return;
    this.pipesAt = Date.now();
    this.pipes.refresh(allRepos(this.w), { force }).then((changed) => { if (changed) cx.notify(); }).catch(() => {});
  }

  refreshRepos(dirs, cx) {
    if (!this.w) return;
    const repos = dirs === "all" ? allRepos(this.w) : allRepos(this.w).filter((r) => dirs.includes(r.dir));
    cx.spawn(async (cx) => {
      await Promise.all(repos.map((r) => loadStatus(r, this.own())));
      await Promise.all(repos.filter((r) => this.isOpen(r)).map((r) => this.loadOpen(r, cx, true)));
      cx.notify();
    });
  }

  tick(cx) {
    if (!this.w || window()?.active === false) return;
    const folder = this.folder();
    if (folder && folder !== this.folderAt) { this.resetStates(); this.reload(cx); return; }
    if (Date.now() - this.runningAt > 15000) this.loadRunning(cx);
    if (this.pipes && this.pipes.anyActive() && Date.now() - this.pipesAt >= PIPE_POLL) this.loadPipes(cx);
    const openDirs = allRepos(this.w).filter((r) => this.isOpen(r)).map((r) => r.dir);
    if (openDirs.length && !this.busy.size) this.refreshRepos(openDirs, cx);
    if (!this.loading && Date.now() - (this.lastAll ?? 0) >= POLL_MS) { this.lastAll = Date.now(); this.refreshAll(cx).catch(() => {}); }
  }

  // Another copy of the panel, a menu or a dialog changed a repo.
  checkShared(cx) {
    const c = shared("hurbie-repos.changed");
    if (!c || c.at === this.seen) return;
    this.seen = c.at;
    if (this.w) this.refreshRepos(c.dirs === "all" ? "all" : (c.dirs ?? []).filter(Boolean), cx);
  }

  // A choice made in a menu popup: it can only reach the panel through a shared value.
  checkCommand(cx) {
    const c = shared("hurbie-repos.cmd");
    if (!c || c.at === this.cmdSeen) return;
    this.cmdSeen = c.at;
    if (c.type === "context") {
      this.chosen = c.name ?? null; store.set("context", this.chosen);
      this.resetStates(); this.w = null; this.state = "loading"; this.reload(cx);
    } else if (c.type === "group") {
      this.groupBy = c.value; store.set("groupBy", this.groupBy);
    } else if (c.type === "mode") {
      if (c.mode === "push") this.commit(c.dir, "smart", cx, true);
      else { this.repoState(c.dir).mode = c.mode; this.commit(c.dir, c.mode, cx); }
    }
  }

  find(dir) { return allRepos(this.w).find((r) => r.dir === dir); }

  // ---- the open repo

  resetStates() {
    for (const slot of this.inputPool) if (slot.st) { slot.st = null; slot.input.set_value(""); }
    this.states.clear(); this.toggled.clear();
  }

  // The state of one repo's changes dialog: its files, open diff and commit box.
  repoState(dir) {
    let st = this.states.get(dir);
    if (!st) {
      st = { groups: null, loading: false, again: false, openFile: null, diff: [], message: "", error: null, mode: "smart", input: null, making: false };
      const slot = this.inputPool.find((x) => !x.st);
      if (slot) { slot.st = st; slot.dir = dir; st.input = slot.input; }
      this.states.set(dir, st);
    }
    return st;
  }

  // The commit box's text state can't be made while rendering, so a task makes it.
  ensureInput(dir, cx) {
    const st = this.repoState(dir);
    if (st.input || st.making) return;
    st.making = true;
    cx.spawn(async (cx) => {
      st.input = InputState.new({ placeholder: "Message (commit)" });
      st.input.on("change", (_e, cx) => { st.message = st.input.value(); cx.notify(); });
      st.input.on("submit", (_e, cx) => this.commit(dir, st.mode, cx));
      cx.notify();
    });
  }

  // A repo with changes (or a git operation) shows its dialog until the person closes it.
  isOpen(r) {
    if (r.cloned === false) return false;
    // With nothing left to commit the dialog closes, and the next change opens it again.
    if (!dirty(r) && !r.status?.operation) { this.toggled.delete(r.dir); return false; }
    return this.toggled.get(r.dir) ?? true;
  }

  toggleRepo(r, cx) {
    const open = !this.isOpen(r);
    this.toggled.set(r.dir, open);
    if (open) {
      const st = this.repoState(r.dir);
      st.groups = null; st.openFile = null; st.diff = []; st.error = null;
      this.loadOpen(r, cx);
    }
    cx.notify();
  }

  async loadOpen(r, cx, keepFile = false) {
    const st = this.repoState(r.dir);
    if (st.loading) { st.again = true; return; }
    st.loading = true;
    do {
      st.again = false;
      try {
        const groups = await loadFiles(r);
        st.groups = groups;
        const still = st.openFile && [...groups.merge, ...groups.staged, ...groups.working].find((f) => f.path === st.openFile.path && f.group === st.openFile.group);
        if (!still) { st.openFile = null; st.diff = []; }
        else if (keepFile) await this.loadDiffOf(r, still, cx);
      } catch (e) { st.groups = { merge: [], staged: [], working: [] }; st.error = String(e.message ?? e); }
    } while (st.again);
    st.loading = false;
    cx.notify();
  }

  async loadDiffOf(r, file, cx) {
    const st = this.repoState(r.dir);
    try { st.diff = await loadDiff(r, file); } catch (e) { st.diff = [`Cannot preview this diff: ${e.message ?? e}`]; }
    cx.notify();
  }

  // Opens the file in a file-browser viewer tab of the active space.
  openInViewer(r, file) {
    const space = spaces().find((x) => x.active)?.id;
    if (!space) return;
    run("tab.new", { space, name: file.name, mod: "file-browser", props: { mode: "viewer", space, file: { path: `${r.dir}/${file.path}`, root: r.dir, on: null } } });
  }

  pickFile(r, file, cx) {
    const st = this.repoState(r.dir);
    if (st.openFile && st.openFile.path === file.path && st.openFile.group === file.group) { st.openFile = null; st.diff = []; cx.notify(); return; }
    st.openFile = file; st.diff = ["Loading…"];
    this.loadDiffOf(r, file, cx);
    cx.notify();
  }

  async act(action, cx, { reopen = true } = {}) {
    const r = this.find(action.repo.dir);
    this.busy.add(action.repo.dir); cx.notify();
    const result = await perform_and_report({ ...action, ctx: this.ctx() });
    this.busy.delete(action.repo.dir);
    if (r) await loadStatus(r, this.own());
    if (reopen && r && this.isOpen(r)) await this.loadOpen(r, cx, true);
    if (result.confirm || result.input) openDialog({ ...(result.confirm ?? result.input), kind: result.confirm ? "confirm" : "input", values: result.confirm?.values });
    else if (!result.ok) notify({ title: "Couldn't do that", body: result.message, level: "error" });
    else if (result.message) notify({ title: result.message, level: "success", timeout: 3000 });
    cx.notify();
    return result;
  }

  filesOp(r, op, files, cx) {
    if (!r || !files.length) return;
    const action = { type: "files", op, repo: slim(r), paths: files.map((f) => f.path), untracked: files.filter((f) => f.untracked).map((f) => f.path) };
    if (op === "discard") {
      openDialog({ kind: "confirm", title: files.length === 1 ? `Discard ${files[0].name}?` : `Discard ${files.length} files?`, detail: "This cannot be undone.", label: "Discard", danger: true, action });
      return;
    }
    this.act(action, cx);
  }

  commit(dir, mode, cx, thenPush = false) {
    const r = this.find(dir), st = this.repoState(dir);
    if (!r || this.busy.has(r.dir)) return;
    const message = st.message.trim();
    if (!message && mode !== "amend") { st.error = "Write a commit message first"; cx.notify(); return; }
    st.error = null;
    cx.spawn(async (cx) => {
      const amendMessage = message || (await this.lastMessage(r));
      const result = await this.act({ type: "commit", repo: slim(r), message: amendMessage, mode }, cx);
      if (!result.ok) { st.error = result.message; return; }
      st.message = ""; st.input?.set_value("");
      if (thenPush) await this.act({ type: "push", repo: slim(r) }, cx);
    });
  }

  async lastMessage(r) {
    const { exec } = await import("herdr");
    return (await exec("git", ["log", "-1", "--format=%s"], { cwd: r.dir })).stdout.trim();
  }

  // ---- menus

  repoItems(r, area) {
    const s = r.status ?? {}, repo = slim(r), ctx = this.ctx(), items = [];
    const a = (label, icon, action, danger) => items.push({ label, icon, action: { ...action, repo, ctx, ...(action.type === "promote" || action.type === "align" ? { refresh: "all" } : {}) }, danger });
    const branch = s.branch;
    a("Switch / create branch…", GRAPH("branch"), { type: "branches" });
    items.at(-1).run = { type: "dialog", spec: { kind: "branches", title: `${r.name} · ${refOf(r)}`, repo, ctx: this.ctx(), current: branch } };
    delete items.at(-1).action;
    items.push({ label: "Merge branch into current…", icon: GRAPH("merge"), run: { type: "dialog", spec: { kind: "branches", pick: "merge", title: `Merge into ${branch ?? r.name}`, repo, ctx: this.ctx(), current: branch } } });
    items.push({ separator: true });
    a("Fetch", GRAPH("fetch"), { type: "fetch" });
    a("Pull", GRAPH("cloud"), { type: "pull" });
    a("Push", GRAPH("push"), { type: "push" });
    a("Sync (pull + push)", GRAPH("refresh"), { type: "sync" });
    a("Sync, push without pipeline (ci.skip)", GRAPH("refresh"), { type: "sync", ciSkip: true });
    a("Push without pipeline (ci.skip)", GRAPH("push"), { type: "push", ciSkip: true });
    items.push({ separator: true });
    if (r.pinned && offPin(r)) a(`Back to the pinned ref (${r.pinned})`, GRAPH("back"), { type: "backToPin" });
    if (s.behindTarget && s.target) a(`Align with origin/${s.target}…`, GRAPH("merge"), { type: "align" });
    if (r.role === "package") a("Update meta: same branch one level up, pin this package", GRAPH("commit"), { type: "promote", level: "meta" });
    if (r.role === "meta" && area) a("Update stack: stack branch, pin this meta", GRAPH("commit"), { type: "promote", level: "stack" });
    if (r.role === "stack") { /* the stack is the top: nothing above it */ }
    items.push({ separator: true });
    const web = gitlabWebUrl(r.remote);
    if (web && branch) items.push({ label: "Open branch on GitLab", icon: GRAPH("cloud"), run: { type: "url", url: `${web}/-/tree/${branch}` } });
    items.push({ label: "Open terminal here", icon: GRAPH("folder"), run: { type: "terminal", folder: r.dir } });
    if (branch) items.push({ label: "Copy branch name", icon: GRAPH("copy"), run: { type: "copy", text: branch } });
    items.push({ label: "Copy path", icon: GRAPH("copy"), run: { type: "copy", text: r.dir } });
    return items;
  }

  openMenu(items) { openOverlay({ mod: "hurbie-repos", kind: "popup", at: "pointer", width: 330, height: items.reduce((n, i) => n + (i.separator ? 9 : 30), 10), props: { role: "menu", items } }); }

  titleMenu() {
    const items = [
      { label: `Own area: ${this.own() ?? "not set"}…`, icon: GRAPH("settings"), run: { type: "dialog", spec: { kind: "input", title: "Own area", detail: "The area whose line you work on (planning, perception, control, estimation). Branch prefixes depend on it.", label: "Save", fields: [{ id: "own", label: "Own area", value: this.own() ?? "" }], action: { type: "setOwn", refresh: "all" } } } },
    ];
    return items;
  }

  fetchAll(cx) {
    if (this.fetching) return;
    this.fetching = { done: 0, total: 0 };
    const queue = allRepos(this.w).map((r) => r.dir);
    this.fetching.total = queue.length;
    cx.spawn(async (cx) => {
      const { exec } = await import("herdr");
      const worker = async () => {
        while (queue.length) { await exec("git", ["fetch", "--quiet", "origin"], { cwd: queue.shift(), timeout: 120000 }).catch(() => null); this.fetching.done++; cx.notify(); }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      this.fetching = null;
      notify({ title: "Fetched all repos", level: "success", timeout: 3000 });
      await this.refreshAll(cx);
      cx.notify();
    });
    cx.notify();
  }

  // ---- drawing

  // The "needs attention" filter belongs to the area view.
  attentionActive() { return this.attentionOnly && this.groupBy === "area"; }

  filtering() { return Boolean(this.query) || this.attentionActive(); }

  visible(r) {
    if (this.attentionActive() && !notable(r)) return false;
    if (this.query && !`${r.area ?? ""}/${r.name} ${refOf(r)}`.toLowerCase().includes(this.query)) return false;
    return true;
  }

  badge(t, text, color, tip) { return div().px(4).rounded(4).text_size(10.5).text_color(color).flex_none().child(text); }

  // The open merge request's pipeline (else the branch's latest), and its !iid; a click opens it on GitLab.
  pipeBadge(r, t) {
    const hit = this.pipes.of(r), p = hit.pipeline, [glyph, tone] = PIPE[p?.status] ?? ["?", "dim"];
    return h_flex().id(`pipe-${r.dir}`).h(20).px(5).gap(4).flex_none().items_center().rounded(5).cursor_pointer().text_size(10.5).hover((st) => st.bg(t.raised))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); const url = hit.mr?.url ?? p?.url; if (url) cx.open_url(url); })
      .when(Boolean(p), (e) => e.child(div().text_color(t[tone]).child(glyph)))
      .when(Boolean(hit.mr), (e) => e.child(div().text_color(hit.mr.draft ? t.dim : t.muted).child(`!${hit.mr.iid}`)));
  }

  repoRow(r, indent, label, t, cx, area, opts = {}) {
    // Pinned by the meta but not cloned: no git state, grey.
    if (r.cloned === false) {
      return h_flex().id(`repo-${r.dir}`).h(28).flex_none().pl(indent).pr(6).gap(7).items_center().rounded(7)
        .child(div().w(12).flex_none())
        .child(svg(icon("package")).size(14).flex_none().text_color(t.dim))
        .child(div().min_w(0).truncate().flex_1().text_color(t.dim).child(label ?? r.name))
        .when(Boolean(r.pinned), (e) => e.child(div().max_w(150).min_w(0).truncate().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.dim).child(r.pinned)))
        .child(div().text_size(10.5).text_color(t.dim).flex_none().child("not cloned"));
    }
    const s = r.status, open = this.toggled.get(r.dir) === true, canOpen = dirty(r) || s?.operation;
    const ref = refOf(r), expandable = Boolean(opts.chevron);
    // A single repo that is not in dev mode is grey, the others white.
    const iconColor = s?.changes ? t.ansi3 : r.role !== "stack" && r.role !== "meta" && r.dev === false ? t.dim : t.foreground;
    const sync = syncNeeded(r);
    return h_flex().id(`repo-${r.dir}`).h(28).flex_none().pl(indent).pr(6).gap(7).items_center().rounded(7).cursor_pointer()
      .when(open, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { if (canOpen) this.toggleRepo(r, cx); else if (opts.onToggle) opts.onToggle(cx); else cx.notify(); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(this.repoItems(r, area)); })
      .child(div().id(`chev-${r.dir}`).w(12).h(20).flex_none().flex().items_center().justify_center()
        .when(expandable, (e) => e.on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); opts.onToggle(cx); }).child(svg(CHEVRON(opts.chevron === "open")).size(12).text_color(t.muted))))
      .child(div().id(`icon-${r.dir}`).flex_none().flex().items_center()
        .when(Boolean(s?.changes), (e) => e.tooltip(`${s.changes} change${s.changes === 1 ? "" : "s"}`))
        .child(svg(icon(r.role === "stack" ? "stack" : r.role === "meta" ? "meta" : "package")).size(14).flex_none().text_color(iconColor)))
      .child(div().min_w(0).truncate().flex_1().text_color(t.foreground).child(label ?? r.name))
      .when(Boolean(s?.error), (e) => e.child(this.badge(t, "git error", t.ansi1)))
      .when(Boolean(s?.operation), (e) => e.child(this.badge(t, s.operation, t.ansi3)))
      .when(Boolean(s?.nameIssue), (e) => e.child(div().flex_none().text_size(10.5).text_color(t.ansi3).child("⚠")))
      .child(div().max_w(150).min_w(0).truncate().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(isProtected(r.role, s?.branch) ? t.muted : t.accent).child(ref))
      .when(Boolean(this.pipes?.of(r)), (e) => e.child(this.pipeBadge(r, t)))
      .when(Boolean(opts.extra), (e) => e.child(opts.extra))
      .when(Boolean(s?.behindTarget), (e) => e.child(this.badge(t, `${s.behindTarget} behind ${s.target}`, t.ansi3)))
      .when(offPin(r), (e) => e.child(this.badge(t, `≠ pin ${r.pinned}`, t.ansi3)))
      .when(noUpstream(r) && !isProtected(r.role, s?.branch), (e) => e.child(this.badge(t, "no upstream", t.dim)))
      .when(tracksBase(r), (e) => e.child(this.badge(t, `tracks ${s.upstream}`, t.ansi1)))
      .when((sync || s?.ahead || s?.behind) && !this.busy.has(r.dir), (e) => e.child(h_flex().id(`sync-${r.dir}`).h(20).px(6).gap(4).items_center().rounded(5).text_size(11).text_color(t.foreground).cursor_pointer().hover((st) => st.bg(t.raised)).tooltip(`Sync with the remote: pull ${s?.behind ?? 0}, push ${s?.ahead ?? 0}`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.act({ type: "sync", repo: slim(r) }, cx, { reopen: false }); }).child(svg("mods/hurbie-repos/icons/refresh.svg").size(13).flex_none())
        .when(Boolean(s?.ahead || s?.behind), (e2) => e2.child(div().child(`${s.behind ?? 0}↓ ${s.ahead ?? 0}↑`)))))
      .when(this.busy.has(r.dir), (e) => e.child(div().text_size(10.5).text_color(t.dim).child("working…")))
      .child(h_flex().id(`more-${r.dir}`).size(22).flex_none().items_center().justify_center().rounded(5).cursor_pointer().text_color(t.muted).hover((st) => st.bg(t.raised)).tooltip("More actions")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.openMenu(this.repoItems(r, area)); }).child(h_flex().gap(2).items_center().children([0, 1, 2].map(() => div().size(3).rounded(2).bg(t.muted)))));
  }

  changesBox(r, t, cx, indent = 0) {
    const st = this.repoState(r.dir), g = st.groups, size = settings().font_size;
    if (!g && !st.loading) this.loadOpen(r, cx);
    this.ensureInput(r.dir, cx);
    const s = r.status ?? {};
    const btn = (id, text, onClick, tone, tip) => h_flex().id(id).h(22).px(8).items_center().rounded(6).bg(t.raised).text_size(11).text_color(tone ?? t.foreground).cursor_pointer().hover((st) => st.bg(t.hover)).when(Boolean(tip), (e) => e.tooltip(tip)).on_click(onClick).child(text);
    const tiny = (id, text, tip, onClick, big = false) => div().id(id).w(big ? 24 : 20).h(big ? 24 : 20).flex().items_center().justify_center().rounded(5).text_size(big ? 20 : 13).text_color(t.muted).cursor_pointer().hover((st) => st.bg(t.hover)).tooltip(tip).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(text);
    const STEP = 12, BASE = 0;
    // A file in the tree: name, status letter, then open / discard / stage buttons.
    const fileRow = (f, depth) => {
      const on = st.openFile?.path === f.path && st.openFile?.group === f.group;
      const tone = f.kind === "added" || f.kind === "untracked" ? t.ansi2 : f.kind === "deleted" || f.kind === "conflict" ? t.ansi1 : t.ansi3;
      return h_flex().id(`file-${f.group}-${f.path}`).h(24).flex_none().pl(BASE + 12 + depth * STEP).pr(6).gap(4).items_center().rounded(6).cursor_pointer()
        .when(on, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover)).on_click((_e, cx) => this.pickFile(r, f, cx))
        .child(div().min_w(0).truncate().flex_1().text_color(t.foreground).child(f.name))
        .when(f.kind !== "deleted", (e) => e.child(tiny(`fo-${f.group}-${f.path}`, svg(icon("go-to-file")).size(14).flex_none(), "Open file", () => this.openInViewer(r, f))))
        .when(f.group !== "staged", (e) => e.child(tiny(`fd-${f.group}-${f.path}`, svg("mods/hurbie-repos/icons/reset.svg").size(14).flex_none(), "Discard changes", (cx) => this.filesOp(r, "discard", [f], cx))))
        .child(tiny(`fs-${f.group}-${f.path}`, svg(f.group === "staged" ? "mods/workspace-chrome/minus.svg" : "mods/better-sidebar/icons/plus.svg").size(18).flex_none(), f.group === "staged" ? "Unstage" : "Stage", (cx) => this.filesOp(r, f.group === "staged" ? "unstage" : "stage", [f], cx), true))
        .child(div().w(16).h(24).flex_none().flex().items_center().justify_center().text_size(13).font_semibold().text_color(tone).child(f.letter));
    };
    // Folders first, then files, each level sorted by name. A folder folds on click.
    const treeRows = (list, key) => {
      const root = { dirs: new Map(), files: [] };
      for (const f of list) {
        let node = root;
        for (const part of f.dir ? f.dir.split("/") : []) {
          if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
          node = node.dirs.get(part);
        }
        node.files.push(f);
      }
      const out = [];
      const walk = (node, depth, path) => {
        for (const [first, firstNode] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
          // A folder holding only one folder joins it: a/b/c shows as one row.
          let name = first, child = firstNode;
          while (!child.files.length && child.dirs.size === 1) {
            const [next, nextNode] = [...child.dirs][0];
            name += `/${next}`; child = nextNode;
          }
          const id = `${r.dir}|${key}|${path}${name}`, folded = this.foldedDirs.has(id);
          out.push(h_flex().id(`dir-${id}`).h(24).flex_none().pl(BASE + depth * STEP).pr(6).gap(4).items_center().rounded(6).cursor_pointer()
            .hover((st) => st.bg(t.hover)).tooltip(folded ? "Expand folder" : "Collapse folder")
            .on_click((_e, cx) => { if (folded) this.foldedDirs.delete(id); else this.foldedDirs.add(id); cx.notify(); })
            .child(svg(CHEVRON(!folded)).size(12).flex_none().text_color(t.muted))
            .child(svg("mods/file-browser/icons/folder.svg").size(14).flex_none().text_color(t.muted))
            .child(div().min_w(0).truncate().flex_1().text_color(t.muted).child(name)));
          if (!folded) walk(child, depth + 1, `${path}${name}/`);
        }
        for (const f of node.files.sort((a, b) => a.name.localeCompare(b.name))) out.push(fileRow(f, depth));
      };
      walk(root, 0, "");
      return out;
    };
    const groupBlock = (label, list, key) => !list.length && key !== "working" ? null : v_flex().flex_none()
      .child(h_flex().h(24).pr(6).gap(6).items_center().text_size(10.5).text_color(t.dim)
        .child(div().flex_1().font_semibold().child(`${label} (${list.length})`))
        .when(list.length > 0 && key === "staged", (e) => e.child(btn(`ua-${r.dir}`, "Unstage all", (_e, cx) => this.filesOp(r, "unstage", list, cx), null, "Unstage all files in this group")))
        .when(list.length > 0 && key !== "staged", (e) => e.child(btn(`da-${r.dir}-${key}`, "Discard all", (_e, cx) => this.filesOp(r, "discard", list, cx), t.ansi1, "Discard all changes in this group")))
        .when(list.length > 0 && key !== "staged", (e) => e.child(btn(`sa-${r.dir}-${key}`, "Stage all", (_e, cx) => this.filesOp(r, "stage", list, cx), null, "Stage all files in this group"))))
      .children(treeRows(list, key));
    const mode = COMMIT_MODES.find((m) => m[0] === st.mode)[1];
    return v_flex().flex_none().ml(indent + 40).mr(35).my(6).pl(14).pr(8).pt(10).pb(14).rounded(8).border_1().border_color(t.input).bg(t.background)
      .when(Boolean(s.operation), (e) => e.child(h_flex().ml(0).mr(8).my(4).px(10).h(30).gap(8).items_center().rounded(7).bg(t.raised).text_size(11.5)
        .child(div().flex_1().text_color(t.ansi3).child(`${s.operation} in progress`))
        .child(btn(`op-continue-${r.dir}`, "Continue", (_e, cx) => this.act({ type: "operation", op: s.operation, verb: "continue", repo: slim(r) }, cx), null, `Continue the ${s.operation}`))
        .child(btn(`op-abort-${r.dir}`, "Abort", (_e, cx) => this.act({ type: "operation", op: s.operation, verb: "abort", repo: slim(r) }, cx), t.ansi1, `Abort the ${s.operation}`))))
      .child(v_flex().pl(0).pr(10).py(6).gap(6)
        .child(div().id(`commit-box-${r.dir}`).w_full().min_w(0).h(30).px(9).flex().items_center().rounded(8).border_1().border_color(t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .when(Boolean(st.input), (e) => e.child(Input.new(st.input).h_full().text_size(12).text_color(t.foreground))))
        // A full-width commit button with the mode menu in a segment on its right.
        .child(h_flex().w_full().h(30).rounded(6).bg(t.raised).overflow_hidden()
          .child(h_flex().id(`commit-go-${r.dir}`).flex_1().h_full().gap(6).items_center().justify_center().cursor_pointer().text_size(12).text_color(t.foreground)
            .hover((st2) => st2.bg(t.hover)).tooltip("Commit the changes")
            .on_click((_e, cx) => this.commit(r.dir, st.mode, cx))
            .child(svg("mods/file-browser/icons/check.svg").size(14).flex_none())
            .child(div().child(this.busy.has(r.dir) ? "…" : mode)))
          .child(h_flex().id(`commit-mode-${r.dir}`).w(30).h_full().flex_none().items_center().justify_center().cursor_pointer().border_l(1).border_color(t.border).text_color(t.muted)
            .hover((st2) => st2.bg(t.hover)).tooltip("Choose the commit mode")
            .on_click((_e, cx) => {
              this.openMenu(COMMIT_MODES.map(([m, label]) => ({ label, icon: GRAPH("commit"), run: { type: "mode", mode: m, dir: r.dir } })).concat([{ separator: true }, { label: "Commit & Push", icon: GRAPH("push"), run: { type: "mode", mode: "push", dir: r.dir } }]));
            })
            .child(svg("mods/better-sidebar/icons/chevron-down.svg").size(14).flex_none()))))
      .when(Boolean(st.error), (e) => e.child(div().pr(12).pb(4).text_size(11).text_color(t.ansi1).child(String(st.error))))
      .children(!g ? [div().py(6).text_size(11).text_color(t.dim).child("Loading changes…")]
        : [groupBlock("Merge Changes", g.merge, "merge"), groupBlock("Staged Changes", g.staged, "staged"), groupBlock("Changes", g.working, "working")].filter(Boolean))
      .when(st.diff.length > 0, (e) => e.child(v_flex().id(`hr-diff-${r.dir}`).ml(0).mr(8).mt(6).h(220).flex_none().rounded(6).border_1().border_color(t.border).overflow_y_scroll().font_family(settings().font_family ?? "JetBrains Mono").text_size(Math.max(10, size - 1.5))
        .children(st.diff.slice(0, 600).map((line) => {
          const k = line[0];
          return div().w_full().px(8).flex_none().truncate().whitespace_nowrap().when(line.startsWith("@@"), (d) => d.bg(t.raised).text_color(t.dim)).when(k === "+" && !line.startsWith("+++"), (d) => d.bg(t.ansi2 + "18")).when(k === "-" && !line.startsWith("---"), (d) => d.bg(t.ansi1 + "18")).child(line || " ");
        }))));
  }

  // The area's pipelines in one glyph: any failed, else any running, else all passed; with the count of open merge requests.
  areaPipeline(repos) {
    if (!this.pipes) return null;
    const hits = repos.map((r) => this.pipes.of(r)).filter(Boolean), states = hits.map((h) => h.pipeline?.status).filter(Boolean), mrs = hits.filter((h) => h.mr).length;
    if (!states.length && !mrs) return null;
    const worst = states.includes("failed") ? "failed" : states.some((x) => ACTIVE.has(x)) ? "running" : states.every((x) => x === "success") ? "success" : states.find((x) => x !== "success" && x !== "skipped") ?? "skipped";
    const [glyph, tone] = PIPE[worst] ?? ["?", "dim"];
    return (t) => h_flex().flex_none().gap(4).items_center().text_size(10.5)
      .when(states.length > 0, (e) => e.child(div().text_color(t[tone]).child(glyph)))
      .when(mrs > 0, (e) => e.child(div().text_color(t.muted).child(`${mrs} MR${mrs === 1 ? "" : "s"}`)));
  }

  // What a closed meta shows of its packages: pipelines, changes, unsynced.
  closedSummary(packages, t) {
    const pipe = this.areaPipeline(packages), changes = packages.reduce((n, r) => n + (r.status?.changes ?? 0), 0);
    if (!pipe && !changes && !packages.some(unsynced)) return null;
    return h_flex().flex_none().gap(6).items_center()
      .when(Boolean(pipe), (e) => e.child(pipe(t)))
      .when(changes > 0, (e) => e.child(this.badge(t, `●${changes}`, t.blocked)))
      .when(packages.some(unsynced), (e) => e.child(this.badge(t, "↕", t.ansi2)));
  }

  // One area: its meta repo, expandable into the single repos.
  areaBlock(a, indent, t, cx) {
    if (!a.meta) {
      if (this.attentionActive()) return [];
      return [h_flex().id(`area-${a.name}`).h(28).flex_none().pl(indent + 12 + 7).pr(6).gap(7).items_center()
        .child(svg(icon("meta")).size(14).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(a.name))
        .child(div().text_size(10.5).text_color(t.dim).child(a.dev ? "not materialized" : "cached"))];
    }
    const packages = a.packages.filter((r) => this.visible(r));
    if (this.filtering() && !this.visible(a.meta) && !packages.length) return [];
    const open = Boolean(this.query) || this.openedAreas.has(a.name) || (this.attentionActive() && !this.closedAreas.has(a.name)) || ([a.meta, ...a.packages].some(notable) && !this.closedAreas.has(a.name));
    const rows = this.withBody(a.meta, indent, a.name, t, cx, a, { chevron: open ? "open" : "closed", onToggle: (cx) => this.toggleArea(a.name, open, cx), extra: open ? null : this.closedSummary(a.packages, t) });
    if (open) for (const r of packages) rows.push(...this.withBody(r, indent + 14, r.name, t, cx, a));
    return rows;
  }

  withBody(r, indent, label, t, cx, area, opts) {
    const out = [this.repoRow(r, indent, label, t, cx, area, opts)];
    if (this.isOpen(r)) out.push(this.changesBox(r, t, cx, indent));
    return out;
  }

  toggleArea(name, wasOpen, cx) {
    for (const set of [this.openedAreas, this.closedAreas]) set.delete(name);
    (wasOpen ? this.closedAreas : this.openedAreas).add(name);
    store.set("closedAreas", [...this.closedAreas]); store.set("openedAreas", [...this.openedAreas]);
    cx.notify();
  }

  body(t, cx) {
    const w = this.w;
    if (this.state === "loading") return [div().p(14).text_color(t.dim).child("Looking for the workspace…")];
    if (this.state === "none") return [div().p(14).text_color(t.dim).child(this.error)];
    const rows = [];
    if (this.groupBy === "feature") {
      const groups = featureGroups(w.areas);
      if (!groups.length) rows.push(div().p(14).text_color(t.dim).child("No feature branch checked out in any package."));
      for (const g of groups) {
        rows.push(div().h(26).flex_none().px(8).items_center().flex().text_size(11).font_semibold().text_color(t.muted).child(`${g.key}${g.kind === "legacy" ? " (pre-model)" : g.kind === "other" ? " (off convention)" : ""}`));
        for (const r of g.repos.filter((x) => this.visible(x))) rows.push(...this.withBody(r, 18, r.role === "meta" ? `${r.area} (meta)` : `${r.area}/${r.name}`, t, cx, w.areas.find((a) => a.name === r.area)));
      }
    } else {
      const metas = (indent) => w.areas.flatMap((a) => this.areaBlock(a, indent, t, cx));
      rows.push(div().h(26).flex_none().px(8).items_center().flex().text_size(11).font_semibold().text_color(t.muted).child("dev repos"));
      if (w.stack && (!this.attentionActive() || this.visible(w.stack))) {
        const open = Boolean(this.query) || !this.stackClosed;
        rows.push(...this.withBody(w.stack, 4, "stack", t, cx, null, { chevron: open ? "open" : "closed", onToggle: (cx) => { this.stackClosed = !this.stackClosed; store.set("stackClosed", this.stackClosed); cx.notify(); } }));
        if (open) rows.push(...metas(16));
      } else rows.push(...metas(4));
    }
    const section = (title, list) => {
      const shown = list.filter((r) => this.visible(r));
      if (!shown.length) return;
      rows.push(div().h(26).flex_none().px(8).items_center().flex().text_size(11).font_semibold().text_color(t.muted).child(title));
      for (const r of shown) rows.push(...this.withBody(r, 4, r.name, t, cx, null));
    };
    if (this.groupBy !== "feature") section("data repos", w.data);
    if (this.attentionActive() && rows.length <= 1) rows.push(div().p(14).text_color(t.dim).child("No repo needs attention."));
    return rows;
  }

  render(cx) {
    this.checkShared(cx);
    this.checkCommand(cx);
    const t = theme(), repos = this.w ? allRepos(this.w) : [];
    const changed = repos.filter(dirty).length;
    const iconBtn = (id, name, onClick, active, label) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(active ? t.accent : t.muted)
      .when(active, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover)).on_click(onClick).child(svg(name).size(14));
    return v_flex().id("hurbie-repos").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(12.5).track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape" && this.w) { for (const r of allRepos(this.w)) if (this.isOpen(r)) this.toggled.set(r.dir, false); cx.notify(); } })
      .child(h_flex().h(42).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Hurbie repos"))
        .when(changed > 0, (e) => e.child(div().text_size(10.5).text_color(t.blocked).child(`●${changed} with changes`)))
        .when(this.pipes?.state === "notoken", (e) => e.child(div().text_size(10.5).text_color(t.dim).child("no GitLab token")))
        .when(this.pipes?.state === "refused", (e) => e.child(div().text_size(10.5).text_color(t.ansi3).child("GitLab token refused")))
        .when(Boolean(this.fetching), (e) => e.child(div().text_size(10.5).text_color(t.dim).child(`fetching ${this.fetching.done}/${this.fetching.total}`)))
        .child(div().flex_1())
        .child(iconBtn("hr-fetch", icon("cloud-download"), (_e, cx) => this.fetchAll(cx), !!this.fetching))
        .child(iconBtn("hr-refresh", GRAPH("refresh"), (_e, cx) => this.reload(cx), this.loading))
        .child(iconBtn("hr-settings", GRAPH("settings"), () => this.openMenu(this.titleMenu()), false)))
      .child(h_flex().flex_none().mx(10).mt(6).gap(8).items_center()
        .child(h_flex().id("hr-context").flex_1().min_w(0).h(30).px(9).gap(7).items_center().rounded(8).border_1().border_color(t.border).cursor_pointer().hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => this.contextMenu(cx))
        .child(div().text_size(10.5).text_color(t.dim).child("Context"))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(this.contextName() ?? (this.state === "loading" ? "…" : "none")))
        .when(!this.chosen, (e) => e.child(div().text_size(10.5).text_color(t.dim).child("follows space")))
        .when(Boolean(this.contextName()) && this.runningAt > 0 && !this.running.includes(this.contextName()), (e) => e.child(div().text_size(10.5).text_color(t.ansi3).child("not running")))
        .child(svg(CHEVRON(true)).size(12).flex_none().text_color(t.muted)))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Group by:"))
        .child(h_flex().id("hr-group").flex_none().h(30).px(9).gap(6).items_center().rounded(8).border_1().border_color(t.border).cursor_pointer().hover((st) => st.bg(t.hover)).text_size(12)
          .on_click(() => this.openMenu([["area", "Area"], ["feature", "Feature"]].map(([value, label]) => ({ label, icon: null, selected: this.groupBy === value, run: { type: "group", value } }))))
          .child(div().child(this.groupBy === "feature" ? "feature" : "area"))
          .child(svg(CHEVRON(true)).size(12).flex_none().text_color(t.muted))))
      .child(h_flex().flex_none().px(10).py(6).gap(8).items_center()
        .child(div().id("hr-filter").flex_1().min_w(0).h(28).px(9).flex().items_center().rounded(8).border_1().border_color(t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.filterInput).h_full().text_size(12).text_color(t.foreground)))
        .when(this.groupBy !== "feature", (e) => e.child(h_flex().id("hr-attention").flex_none().h(28).px(9).gap(6).items_center().rounded(8).border_1().border_color(this.attentionOnly ? t.accent : t.border).cursor_pointer().text_size(12)
          .text_color(this.attentionOnly ? t.accent : t.muted).when(this.attentionOnly, (x) => x.bg(t.selected)).hover((st) => st.bg(t.hover)).tooltip("Show only repos needing attention")
          .on_click((_e, cx) => { this.attentionOnly = !this.attentionOnly; store.set("attentionOnly", this.attentionOnly); cx.notify(); })
          .child(div().child("Needs attention")))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("hr-list").absolute().inset_0().overflow_y_scroll().px(6).pb(8).children(this.body(t, cx)))
        .child(Scrollbar.vertical("hr-list").absolute().inset_0()));
  }
}
