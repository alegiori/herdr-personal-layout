// The Contexts section on top of the panel: one row per hurbie context with its state and
// Up / Start / Stop. A click picks the context the repos below show; the chevron opens its
// stack branch, dev-area checklist, dev-below switch and stack settings.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, terminals, window, checking, run } from "herdr";
import { loadContexts, saveDev, saveNoDev, saveBranch, saveSetting, launch, jobOf, jobMarker, failedJobs, cascade, areaRows } from "./stack-model.js";

const POLL_MS = 5000, FAIL_POLL_MS = 1000, IDLE_REFRESH_MS = 30000, LAUNCH_GRACE_MS = 8000, BRANCH_FIELDS = 24;
const ICON = {
  chevron: (open) => `mods/sidebar/icons/chevron-${open ? "down" : "right"}.svg`,
  check: "mods/file-browser/icons/check.svg",
  reset: "mods/hurbie/icons/reset.svg",
  spinner: "mods/workspace-chrome/spinner.svg",
  up: "mods/hurbie/icons/cloud-download.svg",
  start: "mods/spotify-mpris/play.svg",
  stop: "mods/workspace-chrome/square.svg",
  follow: "mods/hurbie/icons/folder.svg",
};
const JOB_LABEL = { up: "Pulling and starting…", start: "Starting…", stop: "Stopping…" };

const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(`hurbie:stack.${key}`)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`hurbie:stack.${key}`, JSON.stringify(value)); } catch { /* storage may be blocked */ } },
};

const isTrue = (v) => v === true || /^true$/i.test(String(v));
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
// A setting value as hurbie stores it, so "6" and 6 compare equal.
const asStored = (v) => (v == null ? null : String(v));

export class Contexts {
  init(cx) {
    this.contexts = []; this.loaded = false; this.loading = false; this.error = null; this.docker = true;
    this.open = new Set(store.get("open", [])); this.folded = store.get("folded", false);
    this.saving = new Map(); this.errors = new Map(); this.queue = new Map(); this.waiting = new Set();
    // Per context: changes not written to hurbie yet, until Save.
    this.drafts = new Map();
    // Per context: writes not finished yet, and how many were ever asked for.
    this.pending = new Map(); this.edits = new Map();
    this.branchInputs = new Map();
    // Text fields can only be made here, not while drawing or in a task: one per context, taken as they open.
    this.branchPool = Array.from({ length: BRANCH_FIELDS }, () => {
      const slot = { input: InputState.new({ placeholder: "Stack branch" }), value: "", context: null };
      slot.input.on("change", (_e, cx) => { slot.value = slot.input.value(); cx.notify(); });
      slot.input.on("submit", (_e, cx) => { if (slot.context) this.saveBranchOf(slot.context, cx); });
      return slot;
    });
    this.editing = null; this.jobs = new Map(); this.launched = new Map(); this.loadedAt = 0;
    // Ids of jobs whose tab stays open but no longer blocks the context: failed ones waiting
    // for Enter, and Up or Start that entered the running container.
    this.failed = new Set(); this.checkingFailed = false;
    this.editInput = InputState.new({ placeholder: "Value" });
    this.editInput.on("submit", (_e, cx) => this.submitEdit(cx));
    this.handle = cx.focus_handle();
    if (checking()) return;
    this.reload(cx);
    cx.timer.every(POLL_MS, (cx) => this.tick(cx));
    cx.timer.every(FAIL_POLL_MS, (cx) => this.checkFailed(cx));
  }

  // ---- data

  reload(cx) {
    // Asked during a read: read again after it, since that read may predate what changed (a job that just ended).
    if (this.loading) { this.reloadAgain = true; return; }
    this.loading = true; this.reloadAgain = false;
    const editsBefore = new Map(this.edits);
    cx.spawn(async (cx) => {
      try {
        const data = await loadContexts();
        // A context edited here since this read began, or still saving, keeps its local state:
        // the read may predate the save and would bring back what was just changed.
        const edited = (name) => this.pending.get(name) || this.edits.get(name) !== editsBefore.get(name);
        this.contexts = data.contexts.map((c) => (edited(c.name) && this.contexts.find((old) => old.name === c.name)) || c); this.docker = data.docker; this.error = null;
        // A field the person hasn't touched follows the recorded branch.
        for (const c of this.contexts) {
          const slot = this.branchInputs.get(c.name);
          if (slot && slot.value === slot.shown) { slot.value = slot.shown = c.branch ?? ""; slot.input.set_value(slot.value); }
        }
      } catch (e) { this.error = String(e.message ?? e); }
      finally {
        this.loading = false; this.loaded = true; this.loadedAt = Date.now(); cx.notify();
        if (this.reloadAgain) this.reload(cx);
      }
    });
    cx.notify();
  }

  // Faster while a tab runs Up, Start or Stop; otherwise only now and then, as containers rarely change.
  tick(cx) {
    if (window()?.visible === false || this.loading) return;
    if (this.jobs.size || Date.now() - this.loadedAt >= IDLE_REFRESH_MS) this.reload(cx);
  }

  // Looks each second for a running job that failed, so Up and Start come back at once.
  checkFailed(cx) {
    if (this.checkingFailed) return;
    const ids = terminals().map(jobMarker).filter((job) => job && !this.failed.has(job.id)).map((job) => job.id);
    if (!ids.length) return;
    this.checkingFailed = true;
    cx.spawn(async (cx) => {
      try {
        const failed = await failedJobs(ids);
        if (failed.size) { failed.forEach((id) => this.failed.add(id)); cx.notify(); }
      } finally { this.checkingFailed = false; }
    });
  }

  // The tabs running hurbie for each context; one that ended means the state changed.
  trackJobs(cx) {
    const list = terminals(), now = new Map();
    for (const c of this.contexts) {
      const job = jobOf(list, c.name, this.failed);
      if (!job) continue;
      // Up and Start end in a shell inside the container (hurbie's auto-enter), so their tab stays
      // open: once the container runs, the job is done and the context free again.
      if ((job.kind === "up" || job.kind === "start") && c.running) { this.failed.add(job.id); continue; }
      // Likewise a Stop is done once the container no longer runs, even while its tab is still open.
      if (job.kind === "stop" && !c.running) { this.failed.add(job.id); continue; }
      now.set(c.name, job.kind);
    }
    // A tab just asked for may not be listed yet.
    for (const [name, job] of this.launched) {
      if (now.has(name) || this.failed.has(job.id) || Date.now() - job.at > LAUNCH_GRACE_MS) this.launched.delete(name);
      else now.set(name, job.kind);
    }
    const ended = [...this.jobs.keys()].some((name) => !now.has(name));
    this.jobs = now;
    if (ended) this.reload(cx);
  }

  // A context's dev-below choice: the person's last pick here, else what its last Up used.
  devBelow(c) { return store.get(`devBelow:${c.name}`, c.lastUp ? !c.lastUp.noDevBelow : true); }

  // Stored dev entries can be group names; the checklist works on single areas.
  devAreas(c, dev = c.dev) {
    const out = new Set();
    for (const d of dev) for (const m of c.groups[d] ?? [d]) out.add(m);
    return out;
  }

  // Writes for one context run one after the other, so quick clicks land in order. Each runs in
  // its own task, whose cx stays valid across awaits, and the queue never rejects: one failed
  // write can't skip the next ones and leave the context "saving" for good.
  write(c, label, task, cx) {
    const prev = this.queue.get(c.name) ?? Promise.resolve();
    this.pending.set(c.name, (this.pending.get(c.name) ?? 0) + 1);
    this.edits.set(c.name, (this.edits.get(c.name) ?? 0) + 1);
    let finished;
    this.queue.set(c.name, new Promise((resolve) => { finished = resolve; }));
    cx.spawn(async (cx) => {
      await prev;
      let failed = false;
      try {
        this.saving.set(c.name, label); this.errors.delete(c.name); cx.notify();
        await task();
      }
      catch (e) { this.errors.set(c.name, String(e.message ?? e)); failed = true; }
      finally {
        this.pending.set(c.name, this.pending.get(c.name) - 1);
        this.saving.delete(c.name); finished();
        cx.notify();
        // After a failure, show what hurbie really kept.
        if (failed) this.reload(cx);
      }
    });
  }

  // The areas in dev mode: the stored dev list plus the default-dev areas not in no_dev.
  chosenOf(c) {
    const chosen = this.devAreas(c, this.devOf(c)), noDev = new Set(this.noDevOf(c));
    for (const a of c.areas) if (a.defaultDev && !noDev.has(a.name)) chosen.add(a.name);
    return chosen;
  }

  toggleAreas(c, names, on, cx) {
    const chosen = this.devAreas(c, this.devOf(c));
    // A default-dev area is switched through no_dev and left out of the dev list.
    const defaults = new Set(c.areas.filter((a) => a.defaultDev).map((a) => a.name));
    const noDev = new Set(this.noDevOf(c));
    for (const n of names) {
      if (defaults.has(n)) { on ? noDev.delete(n) : noDev.add(n); chosen.delete(n); }
      else on ? chosen.add(n) : chosen.delete(n);
    }
    if (names.some((n) => defaults.has(n))) this.draftOf(c).noDev = [...noDev];
    // A group stored as a whole stays a group while all its areas are on; other entries stay as they were.
    const known = new Set([...c.areas.map((a) => a.name), ...c.repos, ...c.platform]);
    const dev = [];
    for (const d of this.devOf(c)) {
      if (c.groups[d]) { const members = c.groups[d].filter((m) => known.has(m)); if (members.every((m) => chosen.has(m))) { dev.push(d); members.forEach((m) => chosen.delete(m)); } }
      else if (!known.has(d)) dev.push(d);
    }
    for (const n of [...known]) if (chosen.has(n) && !(defaults.has(n) && !this.devOf(c).includes(n))) dev.push(n);
    this.draftOf(c).dev = dev;
    cx.notify();
  }

  // ---- unsaved changes

  draftOf(c) {
    if (!this.drafts.has(c.name)) this.drafts.set(c.name, { dev: null, noDev: null, settings: new Map() });
    return this.drafts.get(c.name);
  }

  devOf(c) { return this.drafts.get(c.name)?.dev ?? c.dev; }

  noDevOf(c) { return this.drafts.get(c.name)?.noDev ?? c.noDev; }

  overrideOf(c, s) {
    const draft = this.drafts.get(c.name);
    return draft?.settings.has(s.key) ? draft.settings.get(s.key) : s.override;
  }

  // The draft's entries that differ from what hurbie has stored.
  changesOf(c) {
    const draft = this.drafts.get(c.name);
    if (!draft) return { dev: null, noDev: null, settings: [] };
    const dev = draft.dev && !sameSet(this.devAreas(c, draft.dev), this.devAreas(c)) ? draft.dev : null;
    const noDev = draft.noDev && !sameSet(new Set(draft.noDev), new Set(c.noDev)) ? draft.noDev : null;
    const settings = [...draft.settings].map(([key, value]) => ({ s: c.settings.find((x) => x.key === key), value }))
      .filter(({ s, value }) => s && asStored(s.override) !== asStored(value));
    return { dev, noDev, settings };
  }

  unsavedCount(c) { const { dev, noDev, settings } = this.changesOf(c); return (dev ? 1 : 0) + (noDev ? 1 : 0) + settings.length; }

  saveDraft(c, cx) {
    const { dev, noDev, settings } = this.changesOf(c);
    this.drafts.delete(c.name);
    if (dev) { c.dev = dev; this.write(c, "Saving dev areas…", () => saveDev(c.name, dev), cx); }
    if (noDev) { c.noDev = noDev; this.write(c, "Saving compiled areas…", () => saveNoDev(c.name, noDev), cx); }
    for (const { s, value } of settings) {
      s.override = value;
      this.write(c, value === null ? `Resetting ${s.key}…` : `Saving ${s.key}…`, () => saveSetting(c.name, s.key, value), cx);
    }
    cx.notify();
  }

  discardDraft(c, cx) {
    this.drafts.delete(c.name);
    if (this.editing?.context === c.name) this.editing = null;
    cx.notify();
  }

  // ---- branch and settings

  ensureBranchInput(c) {
    if (this.branchInputs.has(c.name)) return;
    const slot = this.branchPool.find((s) => !s.context);
    if (!slot) return;
    slot.context = c.name; slot.value = slot.shown = c.branch ?? "";
    slot.input.set_value(slot.value);
    this.branchInputs.set(c.name, slot);
  }

  saveBranchOf(name, cx) {
    const c = this.contexts.find((x) => x.name === name), slot = this.branchInputs.get(name);
    const branch = slot?.input.value().trim();
    if (!c || !branch || branch === c.branch) return;
    c.branch = slot.value = slot.shown = branch;
    this.write(c, "Recording the stack branch…", () => saveBranch(c.name, branch), cx);
  }

  startEdit(c, s, cx) {
    this.editing = { context: c.name, key: s.key };
    this.editInput.set_value(String(this.overrideOf(c, s) ?? s.default ?? ""));
    this.editInput.focus();
    cx.notify();
  }

  submitEdit(cx) {
    const e = this.editing, c = this.contexts.find((x) => x.name === e?.context), s = c?.settings.find((x) => x.key === e?.key);
    this.editing = null;
    if (!s) { cx.notify(); return; }
    this.setSetting(c, s, this.editInput.value().trim(), cx);
  }

  setSetting(c, s, value, cx) {
    // Set back to what hurbie has stored, the setting is no longer a change ("True" and "true" alike).
    const bool = typeof s.default === "boolean";
    const same = bool ? isTrue(value) === isTrue(s.override ?? s.default) : asStored(value) === asStored(s.override);
    if (same) this.draftOf(c).settings.delete(s.key);
    else this.draftOf(c).settings.set(s.key, value);
    cx.notify();
  }

  resetSetting(c, s, cx) {
    this.draftOf(c).settings.set(s.key, null);
    cx.notify();
  }

  // ---- actions

  // Waits for this context's saves first: hurbie must read the settings just chosen.
  act(kind, c, cx) {
    if (this.jobs.has(c.name) || this.waiting.has(c.name)) return;
    if (this.pending.get(c.name)) {
      // Waits in a task: the click's cx isn't valid after an await.
      this.waiting.add(c.name); cx.notify();
      cx.spawn(async (cx) => {
        await this.queue.get(c.name);
        this.waiting.delete(c.name);
        // A failed save is shown in the card; don't start on what hurbie kept instead.
        if (this.errors.has(c.name)) { cx.notify(); return; }
        this.act(kind, c, cx);
      });
      return;
    }
    const id = launch(kind, c.name, { devBelow: this.devBelow(c) });
    this.launched.set(c.name, { kind, id, at: Date.now() });
    this.jobs.set(c.name, kind);
    cx.notify();
  }

  showJob(c) {
    const t = terminals().find((x) => { const job = jobMarker(x); return job?.context === c.name && !this.failed.has(job.id); });
    if (t?.address) run("pane.focus", { terminal: t.address });
  }

  toggleOpen(name, cx) {
    this.open.has(name) ? this.open.delete(name) : this.open.add(name);
    store.set("open", [...this.open]);
    cx.notify();
  }

  // ---- drawing

  button(t, id, label, onClick, { icon, primary = false, danger = false, disabled = false, tip, grow = false } = {}) {
    const fg = disabled ? t.dim : primary ? t.solid_foreground : danger ? t.ansi1 : t.foreground;
    return h_flex().id(id).h(28).px(10).gap(6).flex_none().items_center().justify_center().rounded(6).text_size(12)
      .when(grow, (e) => e.flex_1()).bg(primary && !disabled ? t.solid : t.raised).text_color(fg)
      .when(!disabled, (e) => e.cursor_pointer().hover((st) => st.bg(primary ? t.accent : t.hover)).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .when(Boolean(tip), (e) => e.tooltip(tip))
      .when(Boolean(icon), (e) => e.child(svg(icon).size(13).flex_none()))
      .child(div().child(label));
  }

  toggle(t, id, on, onClick, tip) {
    return div().id(id).w(30).h(18).flex_none().rounded(9).p(2).flex().items_center().cursor_pointer()
      .bg(on ? t.accent : t.raised).border_1().border_color(on ? t.accent : t.input)
      .when(Boolean(tip), (e) => e.tooltip(tip))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .when(on, (e) => e.justify_end())
      .child(div().size(12).rounded(6).bg(on ? t.accent_foreground : t.muted));
  }

  heading(t, text, extra) {
    return h_flex().h(24).flex_none().gap(8).items_center()
      .child(div().flex_1().text_size(11).font_semibold().text_color(t.muted).child(text))
      .when(Boolean(extra), (e) => e.child(extra));
  }

  statusDot(t, c) {
    const job = this.jobs.get(c.name);
    if (job) return svg(ICON.spinner).size(12).flex_none().text_color(t.working).spin(900);
    return div().size(8).mx(2).flex_none().rounded(4).when(c.running, (e) => e.bg(t.ansi2)).when(!c.running, (e) => e.border_1().border_color(t.dim));
  }

  contextRow(c, t, view) {
    const open = this.open.has(c.name), job = this.jobs.get(c.name), selected = c.name === view.selected;
    // Up and Start wait while a save for this context is still running.
    const busy = Boolean(this.pending.get(c.name)) || this.waiting.has(c.name);
    const state = job ? JOB_LABEL[job] : c.running ? "Running" : "Stopped";
    return h_flex().id(`ctx-${c.name}`).h(44).flex_none().pl(2).pr(6).gap(6).items_center().rounded(7).cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .tooltip(selected ? `Repos below are ${c.name}'s` : `Show ${c.name}'s repos below`)
      .on_click((_e, cx) => view.onSelect(c.name, cx))
      .child(div().id(`ctx-open-${c.name}`).size(20).flex_none().flex().items_center().justify_center().rounded(5).hover((st) => st.bg(t.raised))
        .tooltip(open ? "Hide the settings" : "Settings: branch, dev areas, stack settings")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.toggleOpen(c.name, cx); })
        .child(svg(ICON.chevron(open)).size(12).text_color(t.muted)))
      .child(this.statusDot(t, c))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(c.name))
          .child(div().flex_none().text_size(10.5).text_color(job ? t.working : c.running ? t.ansi2 : t.dim).child(state)))
        .child(div().min_w(0).truncate().text_size(11).text_color(c.branch ? t.accent : t.dim).child(c.branch ?? "no stack branch recorded")))
      .when(!job && c.running, (e) => e.child(this.button(t, `stop-${c.name}`, "Stop", (cx) => this.act("stop", c, cx), { icon: ICON.stop, danger: true, tip: `hurbie stop --context ${c.name}` })))
      .when(!job && !c.running, (e) => e
        .child(this.button(t, `start-${c.name}`, "Start", (cx) => this.act("start", c, cx), { icon: ICON.start, disabled: !c.lastUp || busy, tip: busy ? "Saving the settings…" : c.lastUp ? "Start the stack pulled by the last Up" : "Nothing pulled yet in this context: use Up" }))
        .child(this.button(t, `up-${c.name}`, busy ? "Saving…" : "Up", (cx) => this.act("up", c, cx), { icon: ICON.up, primary: true, disabled: busy, tip: busy ? "Saving the settings…" : "Pull the stack and start it with these settings" })))
      .when(Boolean(job), (e) => e.child(this.button(t, `show-${c.name}`, "Show", () => this.showJob(c), { tip: "Go to the tab running hurbie" })));
  }

  checklist(c, t) {
    const chosen = this.chosenOf(c), below = this.devBelow(c);
    const implied = below ? cascade(c.areas, [...chosen]) : new Set();
    const pill = (item) => {
      const on = chosen.has(item.name), forced = !on && implied.has(item.name);
      return h_flex().id(`dev-${c.name}-${item.name}`).h(22).px(7).gap(4).flex_none().items_center().rounded(6).border_1().text_size(11.5).cursor_pointer()
        .border_color(on ? t.accent : forced ? `${t.accent}55` : t.border).when(on, (e) => e.bg(t.selected))
        .text_color(on ? t.foreground : forced ? t.accent : t.muted)
        .hover((st) => st.bg(t.hover))
        .tooltip(forced ? `${item.name}: dev mode through dev-below (it depends on a dev area)` : item.name)
        .on_click((_e, cx) => { cx.stop_propagation(); this.toggleAreas(c, [item.name], !on, cx); })
        .when(on, (e) => e.child(svg(ICON.check).size(11).flex_none().text_color(t.accent)))
        .child(div().child(item.label));
    };
    const rows = areaRows(c).map((row) => {
      const all = row.items.every((i) => chosen.has(i.name));
      return h_flex().flex_none().gap(8).items_start().py(2)
        .child(div().id(`grp-${c.name}-${row.label}`).w(70).h(22).flex_none().flex().items_center().text_size(11).text_color(t.dim).cursor_pointer()
          .hover((st) => st.text_color(t.foreground)).tooltip(all ? `Leave dev mode for all ${row.label} areas` : `Put all ${row.label} areas in dev mode`)
          .on_click((_e, cx) => { cx.stop_propagation(); this.toggleAreas(c, row.items.map((i) => i.name), !all, cx); })
          .child(row.label))
        .child(h_flex().flex_1().min_w(0).flex_wrap().gap(4).children(row.items.map(pill)));
    });
    const count = chosen.size + implied.size;
    return v_flex().flex_none()
      .child(this.heading(t, "Dev mode", div().text_size(10.5).text_color(t.dim).child(count ? `${count} in dev mode${implied.size ? `, ${implied.size} through dev-below` : ""}` : "all prebuilt")))
      .children(rows)
      .child(h_flex().mt(6).gap(10).items_center()
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12).text_color(t.foreground).child("Dev below"))
          .child(div().text_size(11).text_color(t.dim).child(below ? "Areas depending on a dev area build in dev mode too." : "Only the checked areas: --no-dev-below.")))
        .child(this.toggle(t, `below-${c.name}`, below, (cx) => { store.set(`devBelow:${c.name}`, !below); cx.notify(); }, "Passed to the next Up")));
  }

  branchBlock(c, t, cx) {
    this.ensureBranchInput(c);
    const slot = this.branchInputs.get(c.name), changed = slot && slot.value.trim() && slot.value.trim() !== (c.branch ?? "");
    return v_flex().flex_none()
      .child(this.heading(t, "Stack branch"))
      .child(h_flex().gap(6).items_center()
        .child(div().id(`branch-${c.name}`).flex_1().min_w(0).h(30).px(9).flex().items_center().rounded(8).border_1().border_color(changed ? t.accent : t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => cx.stop_propagation())
          .when(Boolean(slot), (e) => e.child(Input.new(slot.input).h_full().text_size(12).text_color(t.foreground))))
        .when(Boolean(changed), (e) => e.child(this.button(t, `branch-save-${c.name}`, "Record", (cx) => this.saveBranchOf(c.name, cx), { primary: true, tip: `hurbie stack --stack-branch ${slot.value.trim()}` }))));
  }

  // navigation_mode's description lists "4=SIM_URBAN, …": the value shows with its name.
  valueName(s, value) {
    const hit = new RegExp(`(?:^|[\\s:,])${String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=([A-Z_]+)`).exec(s.description);
    return hit ? `${value} · ${hit[1]}` : String(value);
  }

  settingsBlock(c, t) {
    const shown = c.settings.filter((s) => s.display !== false || s.override != null || this.overrideOf(c, s) != null);
    if (!shown.length) return null;
    const row = (s) => {
      const override = this.overrideOf(c, s), changed = asStored(override) !== asStored(s.override);
      const value = override ?? s.default, editing = this.editing?.context === c.name && this.editing?.key === s.key;
      const bool = typeof s.default === "boolean";
      const control = bool
        ? this.toggle(t, `set-${c.name}-${s.key}`, isTrue(value), (cx) => this.setSetting(c, s, String(!isTrue(value)), cx), s.description)
        : editing
          ? div().id(`edit-${c.name}-${s.key}`).w(150).h(24).px(7).flex().items_center().rounded(6).border_1().border_color(t.accent).cursor_text()
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_key_down((e, cx) => { if (e.key === "escape") { this.editing = null; cx.notify(); } })
            .child(Input.new(this.editInput).h_full().text_size(12).text_color(t.foreground))
          : div().id(`val-${c.name}-${s.key}`).max_w(170).min_w(0).h(24).px(7).flex().items_center().rounded(6).cursor_pointer().truncate().text_size(12)
            .text_color(value === "" || value == null ? t.dim : t.foreground).hover((st) => st.bg(t.hover)).tooltip("Click to change")
            .on_click((_e, cx) => { cx.stop_propagation(); this.startEdit(c, s, cx); })
            .child(value === "" || value == null ? "empty" : this.valueName(s, value));
      return h_flex().id(`setting-${c.name}-${s.key}`).h(30).flex_none().gap(6).items_center()
        .child(div().id(`key-${c.name}-${s.key}`).flex_1().min_w(0).truncate().text_size(12).text_color(changed ? t.accent : override != null ? t.foreground : t.muted).tooltip(changed ? `${s.description || s.key}\n(not saved yet)` : s.description || s.key).child(s.key))
        .child(control)
        .child(div().id(`reset-${c.name}-${s.key}`).size(22).flex_none().flex().items_center().justify_center().rounded(5)
          .when(override != null, (e) => e.cursor_pointer().text_color(t.muted).hover((st) => st.bg(t.hover)).tooltip(`Back to the stack default (${s.default === "" ? "empty" : s.default})`)
            .on_click((_e, cx) => { cx.stop_propagation(); this.resetSetting(c, s, cx); })
            .child(svg(ICON.reset).size(13))));
    };
    return v_flex().flex_none()
      .child(this.heading(t, "Stack settings", div().text_size(10.5).text_color(t.dim).child("bright = set for this context")))
      .children(shown.map(row));
  }

  // What Start would not pick up: dev areas or dev-below changed since the last Up.
  staleNote(c) {
    if (!c.lastUp || c.running) return null;
    const devChanged = !sameSet(this.devAreas(c), this.devAreas(c, c.lastUp.dev));
    const belowChanged = this.devBelow(c) === c.lastUp.noDevBelow;
    if (!devChanged && !belowChanged) return null;
    return `${devChanged ? "Dev areas" : "Dev below"} changed since the last Up: Start replays the old ones, Up applies them.`;
  }

  // Changes stay here until Save writes them; Up and Start keep using what hurbie has stored.
  saveBar(c, t, unsaved) {
    return h_flex().flex_none().gap(6).items_center().px(10).py(6).rounded(8).border_1().border_color(t.accent).bg(t.selected)
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12).text_color(t.foreground).child(`${unsaved} unsaved change${unsaved === 1 ? "" : "s"}`))
        .child(div().text_size(11).text_color(t.dim).child("Up and Start use the saved settings.")))
      .child(this.button(t, `discard-${c.name}`, "Discard", (cx) => this.discardDraft(c, cx), { tip: "Go back to the saved settings" }))
      .child(this.button(t, `save-${c.name}`, "Save", (cx) => this.saveDraft(c, cx), { primary: true, tip: "Write these settings to hurbie; the next Up uses them" }));
  }

  detail(c, t, cx) {
    const saving = this.saving.get(c.name), error = this.errors.get(c.name), stale = this.staleNote(c), unsaved = this.unsavedCount(c);
    const started = c.running && c.instance?.startedAt ? new Date(c.instance.startedAt) : null;
    return v_flex().flex_none().ml(20).mr(6).mt(2).mb(8).px(12).pt(8).pb(12).gap(10).rounded(8).border_1().border_color(t.input).bg(t.background)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(this.branchBlock(c, t, cx))
      .child(this.checklist(c, t))
      .when(Boolean(this.settingsBlock(c, t)), (e) => e.child(this.settingsBlock(c, t)))
      .when(unsaved > 0, (e) => e.child(this.saveBar(c, t, unsaved)))
      .when(Boolean(saving), (e) => e.child(div().text_size(11).text_color(t.dim).child(saving)))
      .when(Boolean(error), (e) => e.child(div().text_size(11).text_color(t.ansi1).child(error)))
      .when(Boolean(stale), (e) => e.child(div().text_size(11).text_color(t.ansi3).child(stale)))
      .when(Boolean(started), (e) => e.child(div().text_size(11).text_color(t.dim)
        .child(`Running since ${started.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}${c.instance.target ? ` · ${c.instance.target}` : ""}. Settings apply at the next Up.`)));
  }

  body(t, cx, view) {
    if (!this.loaded) return [div().px(8).py(8).text_color(t.dim).child("Reading the hurbie contexts…")];
    if (this.error && !this.contexts.length) return [div().px(8).py(8).text_color(t.ansi1).child(this.error)];
    if (!this.contexts.length) return [div().px(8).py(8).text_color(t.dim).child("No hurbie context on this machine. Create one with hurbie context create <name>.")];
    const rows = [];
    if (!this.docker) rows.push(div().px(8).py(6).text_size(11).text_color(t.ansi3).child("Docker didn't answer: running states may be wrong."));
    // Folded, the section is only its header.
    if (this.folded) return [];
    for (const c of this.contexts) {
      rows.push(this.contextRow(c, t, view));
      if (this.open.has(c.name)) rows.push(this.detail(c, t, cx));
    }
    return rows;
  }

  // view: { selected, onSelect(name, cx), following, onFollow(cx), maxHeight }.
  section(cx, view) {
    this.trackJobs(cx);
    const t = theme(), running = this.contexts.filter((c) => c.running).length;
    const iconBtn = (id, icon, tip, onClick, active = false, spin = false) => h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(active ? t.accent : t.muted).when(active, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover)).tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(spin ? svg(icon).size(14).spin(900) : svg(icon).size(14));
    return v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().id("hs-head").h(36).flex_none().pl(8).pr(8).gap(6).items_center().cursor_pointer().bg(t.chrome).hover((st) => st.bg(t.hover))
        .tooltip(this.folded ? "Show the contexts" : "Hide the contexts")
        .on_click((_e, cx) => { this.folded = !this.folded; store.set("folded", this.folded); cx.notify(); })
        .child(svg(ICON.chevron(!this.folded)).size(12).flex_none().text_color(t.muted))
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Contexts"))
        .when(running > 0, (e) => e.child(div().text_size(10.5).text_color(t.ansi2).child(`${running} running`)))
        .child(div().flex_1())
        .child(iconBtn("hs-follow", ICON.follow, view.following ? "Following the active space's context" : "Follow the active space's context", (cx) => view.onFollow(cx), view.following)))
      .when(!this.folded, (e) => e.child(v_flex().id("hs-list").max_h(view.maxHeight).overflow_y_scroll().px(6).pt(6).pb(8).border_t(1).border_color(t.border).gap(2).children(this.body(t, cx, view))));
  }
}
