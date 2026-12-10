// What the panel does to a repo: every action is a plain object ({ type, repo, … }) so it can
// travel to a dialog window, and `perform` runs it. A step that needs an answer first returns
// { input } or { confirm } (a dialog spec carrying the next action) instead of acting.
// Rules come from the hurbie-repos VS Code extension: pushes are plain pushes (ci.skip only when
// named), protected branches are never pushed, a feature branch never tracks its base.
import { exec, readTextFile, writeTextFile, setShared } from "herdr";
import { areaClass, baseOfBranch, isProtected, lineBaseFor, branchNameIssue, parseBranch, validRefName,
  SKIP_MARKER, setVersion, BASE_BRANCHES } from "./rules.js";
import { loadStatus, tracksBase, dirty } from "./model.js";

// One write operation at a time per repository.
const tails = new Map();
export async function withLock(dirs, fn) {
  const sorted = [...new Set(dirs)].sort();
  const run = (i) => (i === sorted.length ? fn() : lockOne(sorted[i], () => run(i + 1)));
  return run(0);
}
async function lockOne(dir, fn) {
  const prev = tails.get(dir) ?? Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const chained = prev.then(() => mine);
  tails.set(dir, chained);
  await prev;
  try { return await fn(); } finally { release(); if (tails.get(dir) === chained) tails.delete(dir); }
}

export async function git(dir, args, timeout = 300000) {
  const r = await exec("git", args, { cwd: dir, timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`);
  return r.stdout;
}
const gitOk = (dir, args) => git(dir, args).then(() => true, () => false);
const gitRead = (dir, args) => git(dir, args).catch(() => null);
const currentBranch = async (dir) => (await git(dir, ["branch", "--show-current"])).trim();

// A repo as an action carries it: no cycles, so it survives the trip into a dialog.
export const slim = (r) => ({ dir: r.dir, name: r.name, area: r.area, role: r.role, pinned: r.pinned, importRoots: r.importRoots,
  areaRef: r.areaRef ? { name: r.areaRef.name, pinned: r.areaRef.pinned } : null, pinFromLine: r.pinFromLine });

class StepError extends Error {
  constructor(message, done) { super(message); this.done = done; }
}

const fresh = async (repo, ctx) => { await loadStatus(repo, ctx.own); return repo.status; };

// ---- push / sync

async function skipMarked(repo, s) {
  const from = s.upstream ?? `origin/${baseOfBranch(s.branch)}`;
  const out = await gitRead(repo.dir, ["log", "--format=%h %s", `${from}..HEAD`]);
  return (out ?? "").split("\n").filter((l) => SKIP_MARKER.test(l));
}

async function pushRepo(action) {
  const { repo, ctx, ciSkip = false, pull = true, ok = {} } = action;
  const opt = ciSkip ? ["-o", "ci.skip"] : [];
  return withLock([repo.dir], async () => {
    const s = await fresh(repo, ctx);
    if (!s || s.error) throw new Error(`${repo.name}: cannot read git state`);
    if (!s.branch) throw new Error(`${repo.name}: detached HEAD, nothing to push`);
    const branch = s.branch;
    if (isProtected(repo.role, branch) && !s.upstream) throw new Error(`${repo.name}: ${branch} has no upstream; base branches are only pulled, never published.`);
    if (tracksBase(repo)) throw new Error(`${repo.name}: ${branch} tracks ${s.upstream}. Fix it first: git branch --unset-upstream, then publish the branch.`);
    const stillOn = async () => {
      const now = await currentBranch(repo.dir);
      if (now !== branch) throw new Error(`${repo.name} moved from ${branch} to ${now || "a detached HEAD"}: nothing pushed.`);
    };
    const askSkip = async (st) => {
      if (ok.skip) return null;
      const list = await skipMarked(repo, st);
      if (!list.length) return null;
      return { confirm: { title: `${list.length} commit${list.length === 1 ? "" : "s"} carr${list.length === 1 ? "ies" : "y"} a [skip ci] marker`,
        detail: `${list.slice(0, 12).join("\n")}\n\nOn a branch with an open merge request GitLab leaves an empty skipped pipeline that blocks the merge for good. Reword the commit, or push without a pipeline instead.`,
        label: "Push anyway", danger: true, action: { ...action, ok: { ...ok, skip: true } } } };
    };
    if (!s.upstream) {
      if (!ok.publish) return { confirm: { title: `Publish ${branch}?`, detail: `${repo.name}: ${branch} is not on origin${ciSkip ? ". It goes without a pipeline" : ""}.`, label: "Publish", action: { ...action, ok: { ...ok, publish: true } } } };
      const ask = await askSkip(s);
      if (ask) return ask;
      await stillOn();
      await git(repo.dir, ["push", ...opt, "-u", "origin", branch]);
      return { ok: true, message: `${repo.name}: published ${branch}` };
    }
    await git(repo.dir, ["fetch", "origin"]);
    const t = await fresh(repo, ctx);
    if (t.branch !== branch) throw new Error(`${repo.name} moved off ${branch}: nothing pushed.`);
    if (t.behind) {
      if (!pull) throw new Error(`${repo.name}: origin/${branch} has ${t.behind} commit(s) you do not have: sync first.`);
      await git(repo.dir, ["pull", "--ff-only"]);
    }
    if (!t.ahead) return { ok: true, message: `${repo.name}: ${t.behind ? "pulled" : "up to date"}` };
    if (isProtected(repo.role, branch)) throw new Error(`${repo.name}: ${branch} is protected on origin and moves only by merge request. Move the commits to a feature branch.`);
    const ask = await askSkip(t);
    if (ask) return ask;
    await stillOn();
    await git(repo.dir, ["push", ...opt, "origin", branch]);
    return { ok: true, message: `${repo.name}: pushed ${branch}` };
  });
}

// ---- branches

// Each branch with its last commit, newest first: name, when, author, short hash, subject; local ones also ahead/behind their upstream.
const BRANCH_FORMAT = ["%(refname:short)", "%(committerdate:relative)", "%(authorname)", "%(objectname:short)", "%(subject)", "%(upstream:track,nobracket)"].join("%1f");
const count = (track, word) => Number(new RegExp(`${word} (\\d+)`).exec(track)?.[1] ?? 0);

export const branchList = async (dir) => {
  const refs = async (ref) => (await git(dir, ["for-each-ref", "--sort=-committerdate", `--format=${BRANCH_FORMAT}`, ref])).split("\n").filter(Boolean).map((line) => {
    const [name, when, author, hash, subject, track = ""] = line.split("\x1f");
    return { name, when, author, hash, subject, ahead: count(track, "ahead"), behind: count(track, "behind"), tracked: track !== "" };
  });
  const local = await refs("refs/heads");
  const remote = (await refs("refs/remotes/origin")).filter((b) => b.name !== "origin/HEAD" && b.name !== "origin").map((b) => ({ ...b, name: b.name.slice(7) }));
  const localNames = new Set(local.map((b) => b.name));
  return { local, remote: remote.filter((b) => !localNames.has(b.name)) };
};

// The prefix and base a new branch of this repo follows.
function branchPlan(repo, ctx) {
  const areaMeta = ctx.areas?.find((a) => a.name === repo.area);
  if (repo.role === "other" || repo.role === "data") return { free: true };
  if (!ctx.own) throw new Error("Own area unknown: set it from the panel menu, the branch prefix depends on it.");
  const cls = repo.role === "stack" ? "own" : areaClass(repo.area, ctx.own);
  const lineBase = repo.role === "stack" ? "develop" : lineBaseFor(repo, areaMeta ?? repo.areaRef, cls);
  return { cls, lineBase, prefix: lineBase === "integration" ? "int" : "dev", base: repo.role === "stack" ? `${ctx.own}/develop` : lineBase };
}

function newBranchInput(action) {
  const { repo, ctx } = action, p = branchPlan(repo, ctx);
  if (p.free) return { input: { title: `${repo.name}: new branch`, detail: "Starts from where it is.", label: "Create", fields: [{ id: "name", label: "Branch name", value: "" }], action: { ...action, type: "newBranchRun" } } };
  return { input: { title: `${repo.name}: new branch`, detail: `${p.cls === "own" ? "Own area" : "Common repo"}, cut from ${p.base}: ${p.prefix}/<feat|fix>/<name>, the same <feat|fix>/<name> in every repo of the group.`, label: "Create",
    fields: [{ id: "name", label: "Branch name", value: `${p.prefix}/feat/`, check: { lineBase: p.lineBase, role: repo.role } }],
    checks: [{ id: "fromHead", label: `Start from the current HEAD (${repo.ref ?? "now"}) instead of origin/${p.base}`, value: !!repo.dirty }],
    action: { ...action, type: "newBranchRun" } } };
}

async function newBranchRun(action, values) {
  const { repo, ctx } = action, name = (values.name ?? "").trim(), p = branchPlan(repo, ctx);
  if (!validRefName(name)) throw new Error("Not a valid branch name");
  return withLock([repo.dir], async () => {
    const s = await fresh(repo, ctx);
    if (p.free || values.fromHead) {
      if (!p.free && isProtected(repo.role, s.branch) && s.branch !== p.base && !action.ok?.history) {
        return { confirm: { title: `${name} from ${s.branch}?`, detail: `Branches of ${repo.name} start from ${p.base}; this one would carry the history of ${s.branch}.`, label: "Create anyway", danger: true,
          action: { ...action, ok: { history: true } }, values } };
      }
      await git(repo.dir, ["switch", "--no-track", "-c", name]);
    } else {
      await git(repo.dir, ["fetch", "origin", p.base]);
      await git(repo.dir, ["switch", "--no-track", "-c", name, `origin/${p.base}`]);
    }
    return { ok: true, message: `${repo.name}: ${name} created` };
  });
}

export const nameWarning = (role, lineBase, name) => (validRefName(name) ? branchNameIssue(role, name, lineBase) : "Not a valid branch name");

async function backToPin(action) {
  const { repo, ctx } = action;
  if (!repo.pinned) return { ok: false, message: "Nothing is pinned for this repo." };
  return withLock([repo.dir], async () => {
    const s = await fresh(repo, ctx);
    if (dirty(repo) || s.operation) throw new Error(`${repo.name} has uncommitted changes: commit or stash them first.`);
    if (s.ahead || (!s.upstream && s.aheadOfBase)) throw new Error(`${repo.name}: ${s.branch} has commits not on origin: push them first.`);
    await git(repo.dir, ["fetch", "--quiet", "origin"]).catch(() => {});
    const has = async (ref) => !!(await gitRead(repo.dir, ["rev-parse", "--verify", "--quiet", ref]));
    const isBranch = (await has(`refs/heads/${repo.pinned}`)) || (await has(`refs/remotes/origin/${repo.pinned}`));
    await git(repo.dir, isBranch ? ["switch", repo.pinned] : ["switch", "--detach", repo.pinned]);
    return { ok: true, message: `${repo.name}: back on ${repo.pinned}` };
  });
}

// Takes in what the merge request's target gained: a merge left uncommitted, to build and check before Continue.
async function align(action) {
  const { repo, ctx } = action;
  return withLock([repo.dir], async () => {
    const s = await fresh(repo, ctx);
    if (!s.target) throw new Error(`${repo.name}: no merge request target for ${s.branch ?? "a detached HEAD"}.`);
    if (dirty(repo) || s.operation) throw new Error(`${repo.name} has uncommitted changes: commit or stash them first.`);
    if (!action.ok) return { confirm: { title: `Merge origin/${s.target} into ${s.branch}?`, detail: `${s.behindTarget ?? "Some"} commit(s) of ${s.target} are not in ${repo.name}. The merge is left uncommitted: build, then Continue (or Abort) in the panel.`, label: "Merge", action: { ...action, ok: true } } };
    await git(repo.dir, ["fetch", "origin", s.target]);
    try { await git(repo.dir, ["merge", "--no-ff", "--no-commit", `origin/${s.target}`]); } catch (e) {
      if (!/CONFLICT|Automatic merge failed/.test(e.message)) throw e;
      return { ok: true, message: `${repo.name}: conflicts to resolve, then Continue.` };
    }
    return { ok: true, message: `${repo.name}: merged origin/${s.target}, not committed` };
  });
}

// Merges a picked branch into the current one: left uncommitted, to check before Continue.
async function mergeBranch(action) {
  const { repo, ctx, branch } = action;
  return withLock([repo.dir], async () => {
    const s = await fresh(repo, ctx);
    if (!s.branch) throw new Error(`${repo.name}: no branch checked out to merge into.`);
    if (branch === s.branch || branch === `origin/${s.branch}`) throw new Error(`${repo.name}: ${branch} is the current branch.`);
    if (s.changes || s.operation) throw new Error(`${repo.name} has uncommitted changes or an operation in progress: commit or stash them first.`);
    if (!action.ok) return { confirm: { title: `Merge ${branch} into ${s.branch}?`, detail: "The merge is left uncommitted: build, then Continue (or Abort) in the panel.", label: "Merge", action: { ...action, ok: true } } };
    try { await git(repo.dir, ["merge", "--no-ff", "--no-commit", branch]); } catch (e) {
      if (!/CONFLICT|Automatic merge failed/.test(e.message)) throw e;
      return { ok: true, message: `${repo.name}: conflicts to resolve, then Continue.` };
    }
    return { ok: true, message: `${repo.name}: merged ${branch}, not committed` };
  });
}

// Finishes or abandons a merge, rebase or cherry-pick stopped half-way.
async function operation(action) {
  const { repo, verb } = action;
  const cmd = { merge: verb === "abort" ? ["merge", "--abort"] : ["commit", "--no-edit"], rebase: ["rebase", `--${verb}`], "cherry-pick": ["cherry-pick", `--${verb}`] }[action.op];
  return withLock([repo.dir], async () => {
    const r = await exec("git", cmd, { cwd: repo.dir, timeout: 120000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
    return { ok: true, message: `${repo.name}: ${action.op} ${verb === "abort" ? "aborted" : "continued"}` };
  });
}

// ---- files, commit

const ADD = { stage: ["add", "-A", "--"], unstage: ["reset", "-q", "HEAD", "--"], discardTracked: ["checkout", "--"] };

async function files(action) {
  const { repo, op, paths, untracked = [] } = action;
  return withLock([repo.dir], async () => {
    if (op === "stage") await git(repo.dir, [...ADD.stage, ...paths]);
    else if (op === "unstage") await git(repo.dir, ["reset", "-q", "--", ...paths]);
    else if (op === "discard") {
      const tracked = paths.filter((p) => !untracked.includes(p));
      if (tracked.length) await git(repo.dir, ["checkout", "--", ...tracked]);
      if (untracked.length) await git(repo.dir, ["clean", "-fq", "--", ...untracked]);
    } else if (op === "ignore") {
      const file = `${repo.dir}/.gitignore`, existing = await readTextFile(file).catch(() => null), text = existing ?? "";
      await writeTextFile(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${paths.map((p) => `/${p}`).join("\n")}\n`, existing);
    }
    return { ok: true };
  });
}

async function commit(action) {
  const { repo, message, mode } = action;
  return withLock([repo.dir], async () => {
    const staged = (await git(repo.dir, ["diff", "--cached", "--name-only"])).trim();
    if (mode === "all") await git(repo.dir, ["add", "-A"]);
    else if (mode === "tracked") await git(repo.dir, ["add", "-u"]);
    else if (!staged && mode === "smart") await git(repo.dir, ["add", "-A"]);
    const args = ["commit", "-m", message, ...(mode === "amend" ? ["--amend"] : [])];
    await git(repo.dir, args);
    return { ok: true, message: `${repo.name}: committed` };
  });
}

// ---- Update meta / Update stack: one level up, one pin at a time. Nothing is pushed.

async function trackedClean(dir) {
  const list = (await git(dir, ["status", "--porcelain", "--untracked-files=no"])).split("\n").filter(Boolean);
  if (list.length) throw new Error(`${dir.split("/").pop()} has uncommitted tracked changes (${list[0].slice(3)}${list.length > 1 ? ", …" : ""}): commit or stash them first.`);
}

const refOid = async (dir, ref) => ((await gitRead(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) ?? "").trim() || null;

// The pin must be rewritable in the file of the ref the repo will be on, not in today's checkout.
async function checkTargetPin(dir, file, key, branch, baseName) {
  const name = dir.split("/").pop();
  if ((await currentBranch(dir)) === branch) {
    const text = await readTextFile(`${dir}/${file}`);
    if (text === null) throw new Error(`${name} has no ${file}.`);
    setVersion(text, key, "x");
    return { kind: "current", ref: `refs/heads/${branch}`, oid: await refOid(dir, "HEAD") };
  }
  await git(dir, ["fetch", "--quiet", "origin"]).catch(() => {});
  for (const [kind, ref] of [["local", `refs/heads/${branch}`], ["remote", `refs/remotes/origin/${branch}`], ["base", `refs/remotes/origin/${baseName}`]]) {
    const oid = await refOid(dir, ref);
    if (!oid) continue;
    let text;
    try { text = await git(dir, ["show", `${oid}:${file}`]); } catch { throw new Error(`${name}: ${ref} has no ${file}.`); }
    try { setVersion(text, key, "x"); } catch (e) { throw new Error(`${name} ${ref.replace("refs/", "")}: ${file} ${e.message}`); }
    return { kind, ref, oid };
  }
  throw new Error(`${name}: neither ${branch} nor origin/${baseName} exists.`);
}

async function verifyTarget(dir, branch, target) {
  const name = dir.split("/").pop(), local = await refOid(dir, `refs/heads/${branch}`);
  if (target.kind === "current" || target.kind === "local") { if (local !== target.oid) throw new Error(`${name}: ${branch} moved since it was checked.`); return; }
  if (local) throw new Error(`${name}: a local ${branch} appeared since the check.`);
  if (target.kind === "remote" && (await refOid(dir, `refs/remotes/origin/${branch}`)) !== target.oid) throw new Error(`${name}: origin/${branch} moved since it was checked.`);
}

async function ensureBranch(dir, branch, target, done) {
  const name = dir.split("/").pop(), verified = async (ref) => (await refOid(dir, ref)) === target.oid, cur = await currentBranch(dir);
  if (cur === branch) { if (!(await verified("HEAD"))) throw new StepError(`${name}: ${branch} moved since it was checked.`, done); return; }
  const prev = cur || `--detach ${(await git(dir, ["rev-parse", "HEAD"])).trim()}`;
  if (target.kind === "local" || target.kind === "current") {
    if (!(await verified(`refs/heads/${branch}`))) throw new StepError(`${name}: ${branch} moved since it was checked.`, done);
    await git(dir, ["switch", branch]);
    done.push({ what: `${name}: switched to ${branch}`, undo: `git -C ${dir} switch ${prev}` });
  } else if (target.kind === "remote") {
    if (!(await verified(`refs/remotes/origin/${branch}`))) throw new StepError(`${name}: origin/${branch} moved since it was checked.`, done);
    await git(dir, ["switch", "-c", branch, "--track", `origin/${branch}`]);
    done.push({ what: `${name}: ${branch} checked out from origin`, undo: `git -C ${dir} switch ${prev} && git -C ${dir} branch -D ${branch}` });
  } else {
    await git(dir, ["switch", "--no-track", "-c", branch, target.oid]);
    done.push({ what: `${name}: ${branch} created from ${target.ref.replace("refs/remotes/", "")} (${target.oid.slice(0, 8)})`, undo: `git -C ${dir} switch ${prev} && git -C ${dir} branch -D ${branch}` });
  }
}

// Rewrites one pin and commits only that file on `branch`; a failed commit puts the file back.
async function pinAndCommit(dir, file, key, version, branch, done) {
  const abs = `${dir}/${file}`;
  if ((await currentBranch(dir)) !== branch) throw new StepError(`${dir.split("/").pop()} is not on ${branch}.`, done);
  const before = await readTextFile(abs);
  let res;
  try { res = setVersion(before, key, version); } catch (e) { throw new StepError(`${file}: ${e.message}`, done); }
  if (res.old === version) { done.push({ what: `${key} already pinned to ${version}` }); return; }
  await writeTextFile(abs, res.text, before);
  try {
    await git(dir, ["add", "--", file]);
    await git(dir, ["commit", "-m", `pin ${key} to ${version}`, "--", file]);
  } catch (e) {
    await writeTextFile(abs, before, res.text).catch(() => {});
    await git(dir, ["reset", "-q", "--", file]).catch(() => {});
    throw new StepError(`Commit of ${file} failed, the pin change was reverted: ${e.message}`, done);
  }
  done.push({ what: `${dir.split("/").pop()}: ${key} ${res.old} → ${version} committed on ${branch}`, undo: `git -C ${dir} reset --hard HEAD~1   (drops only that commit)` });
}

const FEATURE_NAME = /^(dev|int)\/(feat|fix)\/[\w.-]+$/;

// The feature branch a repo still on its base would get: the name is asked, nothing is created here.
async function planFeature(action, values) {
  const { repo, ctx } = action, area = ctx.areas.find((a) => a.name === repo.area) ?? ctx.areas.find((a) => a.metaDir === repo.dir);
  const s = await fresh(repo, ctx), branch = s.branch;
  if (!branch) throw new Error(`${repo.name}: detached HEAD, check out a branch first.`);
  if (!BASE_BRANCHES.has(branch)) return { plan: { branch, create: false } };
  if (!ctx.own) throw new Error("Own area unknown: set it from the panel menu, the branch prefix depends on it.");
  const expected = lineBaseFor(repo, area, areaClass(area?.name ?? repo.area, ctx.own)), prefix = expected === "integration" ? "int" : "dev";
  if (values?.name === undefined) {
    return { input: { title: `${repo.name} is on ${branch}: new feature branch`, detail: "The same <feat|fix>/<name> in every repo of the group; the prefix follows the repo's base.", label: "Continue",
      fields: [{ id: "name", label: "Feature branch", value: `${prefix}/feat/`, pattern: FEATURE_NAME.source, hint: "Format: <dev|int>/<feat|fix>/<name>" }], action } };
  }
  const target = values.name.trim();
  if (!FEATURE_NAME.test(target)) throw new Error("Format: <dev|int>/<feat|fix>/<name>");
  if (await gitOk(repo.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${target}`])) throw new Error(`${repo.name}: branch ${target} already exists, switch to it first.`);
  return { plan: { branch: target, create: true, from: branch }, expected, prefix };
}

async function promote(action, values) {
  const { repo, ctx, level } = action;
  const isStack = level === "stack";
  const area = isStack ? ctx.areas.find((a) => a.metaDir === repo.dir) : ctx.areas.find((a) => a.name === repo.area);
  if (!area) throw new Error("Area not found");
  const stackDir = ctx.stackDir;
  const holderDir = isStack ? stackDir : area.metaDir;
  const file = isStack ? "stack.repos" : "main.repos", key = isStack ? `dev/${area.name}` : repo.dir.slice(area.metaDir.length + 1);
  if (isStack && !ctx.own) throw new Error("Own area unknown: set it from the panel menu.");
  if (isStack && !stackDir) throw new Error("stack clone not found (storage/stack).");
  await trackedClean(holderDir);
  const planned = await planFeature(action, values);
  if (planned.input || planned.confirm) return planned;
  const { plan } = planned;
  if (plan.create && !values?.confirmed && (plan.from !== planned.expected || !plan.branch.startsWith(`${planned.prefix}/`))) {
    return { confirm: { title: `${repo.name}: ${plan.branch} from ${plan.from}?`, detail: `Branches of ${repo.name} start from ${planned.expected} with the ${planned.prefix}/ prefix. This one would carry the history of ${plan.from}.`, label: "Create anyway", danger: true, action, values: { ...values, confirmed: true } } };
  }
  const holderBranch = isStack ? (parseBranch(plan.branch).kind === "model" ? `dev/${parseBranch(plan.branch).key}` : plan.branch) : plan.branch;
  const holderBase = isStack ? `${ctx.own}/develop` : baseOfBranch(plan.branch);
  const target = await checkTargetPin(holderDir, file, key, holderBranch, holderBase);
  const lines = [
    ...(plan.create ? [`${repo.name}: new branch ${plan.branch} from ${plan.from} (--no-track; uncommitted work moves along)`] : []),
    `${isStack ? "stack repo (storage/stack)" : `meta ${area.name}`}: branch ${holderBranch} (created from origin/${holderBase} if missing)`,
    `${file}: ${key} → ${plan.branch}, committed on ${holderBranch}`, "Other pins unchanged. Nothing is pushed.",
  ];
  if (!values?.applied) return { confirm: { title: isStack ? `Update stack for ${area.name}` : `Update meta ${area.name}`, detail: lines.join("\n"), label: "Apply", action, values: { ...values, applied: true } } };
  const done = [];
  try {
    await withLock([repo.dir, holderDir], async () => {
      await trackedClean(holderDir).catch((e) => { throw new StepError(e.message, done); });
      await verifyTarget(holderDir, holderBranch, target).catch((e) => { throw new StepError(e.message, done); });
      if (plan.create) {
        if ((await currentBranch(repo.dir)) !== plan.from) throw new StepError(`${repo.name} moved off ${plan.from}.`, done);
        await git(repo.dir, ["switch", "--no-track", "-c", plan.branch]);
        done.push({ what: `${repo.name}: branch ${plan.branch} created from ${plan.from}`, undo: `git -C ${repo.dir} switch ${plan.from} && git -C ${repo.dir} branch -D ${plan.branch}` });
      }
      await ensureBranch(holderDir, holderBranch, target, done).catch((e) => { throw e instanceof StepError ? e : new StepError(e.message, done); });
      await pinAndCommit(holderDir, file, key, plan.branch, holderBranch, done);
    });
  } catch (e) {
    const err = e instanceof StepError ? e : new StepError(e.message, done);
    const undo = err.done.filter((d) => d.undo).map((d) => `  ${d.undo}`);
    throw new Error([err.message, ...(err.done.length ? ["", "Already done:", ...err.done.map((d) => `• ${d.what}`), "", "To undo:", ...undo] : [])].join("\n"));
  }
  return { ok: true, message: `${isStack ? "Stack" : "Meta"} on ${holderBranch}. ${done.map((d) => d.what).join(" · ")}` };
}

// ---- entry point

export async function perform(action, values = {}) {
  try {
    switch (action.type) {
      case "fetch": await git(action.repo.dir, ["fetch", "--quiet", "origin"]); return { ok: true, message: `${action.repo.name}: fetched` };
      case "pull": {
        const s = await fresh(action.repo, action.ctx);
        if (tracksBase(action.repo)) throw new Error(`${action.repo.name}: ${s.branch} tracks ${s.upstream}; pulling would take its base in. Publish the branch first.`);
        await withLock([action.repo.dir], () => git(action.repo.dir, ["pull", "--ff-only"]));
        return { ok: true, message: `${action.repo.name}: pulled` };
      }
      case "sync": case "push": return await pushRepo({ ...action, pull: action.type === "sync" });
      case "switch": await withLock([action.repo.dir], () => git(action.repo.dir, ["switch", action.branch])); return { ok: true, message: `${action.repo.name}: on ${action.branch}` };
      case "setOwn": setShared("hurbie-repos.own", (values.own ?? "").trim()); return { ok: true, message: "Own area saved" };
      case "newBranch": return newBranchInput(action);
      case "newBranchRun": return await newBranchRun(action, values);
      case "backToPin": return await backToPin(action);
      case "align": return await align(action);
      case "merge": return await mergeBranch(action);
      case "operation": return await operation(action);
      case "files": return await files(action);
      case "commit": return await commit(action);
      case "promote": return await promote(action, values);
      default: return { ok: false, message: `Unknown action ${action.type}` };
    }
  } catch (e) {
    return { ok: false, message: String(e?.message ?? e) };
  }
}
