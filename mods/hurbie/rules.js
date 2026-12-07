// The hurbie git rules, with no herdr imports so node can test them: branch model, protected
// branches, merge request targets, feature groups and the `.repos` pin files.
// Ported from the hurbie-repos VS Code extension (plan.js, repos.js).

export const BASE_BRANCHES = new Set(["develop", "integration", "main"]);
const META_GENERATED = /^(src|config|build|install|log)(\/|$)/;

export function parseBranch(branch) {
  let m;
  if ((m = /^(dev|int)\/((feat|fix)\/.+)$/.exec(branch))) return { key: m[2], prefix: m[1], kind: "model" };
  if ((m = /^dev\/([^/]+)$/.exec(branch))) return { key: `dev/${m[1]}`, prefix: "dev", kind: "legacy" };
  return { key: branch, prefix: null, kind: "other" };
}

// Branches that move only by merge request: the three bases everywhere, and in the stack clone
// its lines too (<area>/develop, rc/…).
export function isProtected(role, branch) {
  if (!branch) return false;
  if (BASE_BRANCHES.has(branch)) return true;
  return role === "stack" && (/^[\w-]+\/develop$/.test(branch) || /^rc\//.test(branch));
}

export function areaClass(area, own) {
  const m = /^(\w+)_(internal|shared)$/.exec(area);
  if (!m) return "common";
  if (m[1] === own) return "own";
  return m[2] === "internal" ? "foreign-internal" : "common";
}

export const baseOfBranch = (branch) => (parseBranch(branch).prefix === "int" ? "integration" : "develop");
export const prefixOfBase = (base) => (base === "integration" ? "int" : "dev");
const baseOfClass = (cls) => (cls === "own" ? "develop" : "integration");

// The stack's feature branches come from the own area's line; elsewhere the prefix names the base.
export const baseRefFor = (role, branch, own) => (role === "stack" ? (own ? `origin/${own}/develop` : null) : `origin/${baseOfBranch(branch)}`);

// Areas whose integration line is still empty work from develop whatever the line pins.
const DEVELOP_ONLY_AREAS = new Set(["simulation"]);

// The base a repo's feature branches are cut from: the ref its line pins (own pin, else its
// meta's), only when neither is a base the class of its area decides.
export function lineBaseFor(repo, area, cls) {
  const name = area?.name ?? repo?.area;
  if (DEVELOP_ONLY_AREAS.has(name)) return "develop";
  for (const pin of [repo?.pinned, area?.pinned]) if (pin === "develop" || pin === "integration") return pin;
  return baseOfClass(cls);
}

// The branch a feature branch's merge request goes to. Null where none is opened.
export function mrTargetFor(repo, area, own, branch) {
  if (!repo || !["meta", "package"].includes(repo.role) || !branch || isProtected(repo.role, branch)) return null;
  if (parseBranch(branch).kind === "legacy") return "develop";
  return lineBaseFor(repo, area, areaClass(repo.area, own));
}

// What a feature branch's name gets wrong under the model, or null. Advice, never a refusal.
export function branchNameIssue(role, branch, base) {
  if (!branch || !["meta", "package", "stack"].includes(role) || isProtected(role, branch)) return null;
  const p = parseBranch(branch), want = base ? prefixOfBase(base) : null;
  if (p.kind !== "model" || !/^(feat|fix)\/[\w.-]+$/.test(p.key)) return `${branch} is not <dev|int>/<feat|fix>/<name>`;
  if (want && p.prefix !== want) return `${branch} starts with ${p.prefix}/, but this repo's base is ${base}: ${want}/${p.key}`;
  return null;
}

// Work of its own: uncommitted changes, or commits that neither its line nor its base has.
export function hasOwnWork(s, { dirty, pinned, pinFromLine }) {
  if (!s || s.error || !s.branch) return false;
  if (dirty) return true;
  if (BASE_BRANCHES.has(s.branch) || (pinFromLine && pinned && s.branch === pinned)) return s.ahead > 0;
  return s.aheadOfBase > 0;
}

// A feature branch whose upstream is a base branch would push the feature onto it.
export function trackingBase(role, s) {
  if (!s.branch || isProtected(role, s.branch) || !s.upstream || !s.upstream.startsWith("origin/")) return false;
  return isProtected(role, s.upstream.slice("origin/".length));
}

// A subject with a skip marker leaves a skipped pipeline on an open merge request, which blocks its merge for good.
export const SKIP_MARKER = /\[(skip ci|ci skip|skip pipeline|pipeline skip)\]/i;

export const validRefName = (n) => /^[\w./-]+$/.test(n) && !n.includes("..") && !n.endsWith("/") && !n.startsWith("/") && !n.endsWith(".lock");

export function gitlabWebUrl(remote) {
  if (!remote) return null;
  let u = remote.trim(), m;
  if ((m = /^git@([^:]+):(.+)$/.exec(u))) u = `https://${m[1]}/${m[2]}`;
  else if ((m = /^ssh:\/\/git@([^/:]+)(?::\d+)?\/(.+)$/.exec(u))) u = `https://${m[1]}/${m[2]}`;
  return u.replace(/\.git$/, "");
}

// Something to pull, or work to push; on a base branch only pulling counts.
export function needsSync(role, s) {
  if (!s || s.error || !s.branch) return false;
  if (isProtected(role, s.branch)) return s.behind > 0;
  if (!s.upstream) return !!s.aheadOfBase;
  return s.ahead > 0 || s.behind > 0;
}

// The stack line names the own area: `<area>/develop` pins develop in <area>_{internal,shared}.
export function ownAreaFromManifest(slots) {
  for (const e of Object.values(slots)) {
    const r = e?.resolved;
    if (!r || r === "null") continue;
    const line = r.split(":")[0], m = /^(planning|perception|control|estimation)\//.exec(line);
    return { line, own: m ? m[1] : null };
  }
  return { line: null, own: null };
}

// One top-level section of the stack-refs manifest: slot → its fields.
export function readStackSection(text, name) {
  const slots = {};
  let section = null, slot = null, m;
  for (const line of (text ?? "").split("\n")) {
    if ((m = /^(\w+):\s*$/.exec(line))) { section = m[1]; slot = null; continue; }
    if (section !== name) continue;
    if ((m = /^ {2}([\w.-]+):\s*$/.exec(line))) { slot = m[1]; slots[slot] = {}; continue; }
    if (slot && (m = /^ {4}(\w+):\s*(.*?)\s*$/.exec(line))) slots[slot][m[1]] = m[2].replace(/^['"]|['"]$/g, "");
  }
  return slots;
}

// --- vcstool `.repos` files: `repositories:`, one entry per repo with its fields one level deeper.
const indentOf = (line) => line.length - line.trimStart().length;

export function parseRepos(text) {
  const lines = String(text || "").split("\n"), entries = {}, duplicates = new Set();
  const top = lines.findIndex((l) => /^repositories:\s*$/.test(l.replace(/\r$/, "")));
  if (top < 0) return { lines, entries, duplicates };
  let entryIndent = null, fieldIndent = null, current = null;
  for (let i = top + 1; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const ind = indentOf(line);
    if (ind === 0) break;
    if (entryIndent === null) entryIndent = ind;
    if (ind === entryIndent) {
      const m = /^\s*(\S.*?):\s*$/.exec(line);
      current = m ? m[1] : null;
      if (current !== null) {
        if (current in entries) duplicates.add(current);
        entries[current] = { fields: {}, lines: {}, repeated: new Set() };
      }
      fieldIndent = null;
      continue;
    }
    if (!current || ind < entryIndent) continue;
    if (fieldIndent === null) fieldIndent = ind;
    if (ind !== fieldIndent) continue; // nested blocks (advanced: …)
    const m = /^\s*([\w-]+):\s*(.*?)\s*$/.exec(line);
    if (m) {
      const e = entries[current];
      if (m[1] in e.lines) e.repeated.add(m[1]);
      e.fields[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
      e.lines[m[1]] = i;
    }
  }
  return { lines, entries, duplicates };
}

export function readPins(text) {
  const pins = {};
  for (const [k, e] of Object.entries(parseRepos(text).entries)) pins[k] = e.fields;
  return pins;
}

// Only the value of `key`'s `version:` is replaced; throws when the pin can't be identified without guessing.
export function setVersion(text, key, version) {
  const { lines, entries, duplicates } = parseRepos(text);
  if (duplicates.has(key)) throw new Error(`entry ${key} appears more than once`);
  const e = entries[key];
  if (!e) throw new Error(`no entry ${key}`);
  if (e.repeated.has("version")) throw new Error(`entry ${key} has more than one version`);
  const i = e.lines.version;
  if (i === undefined) throw new Error(`entry ${key} has no version`);
  const cr = lines[i].endsWith("\r") ? "\r" : "";
  const m = /^(\s*version:\s*)(.*?)(\s*)$/.exec(lines[i].replace(/\r$/, ""));
  const old = m[2].replace(/^['"]|['"]$/g, "");
  const out = lines.slice();
  out[i] = `${m[1]}${version}${cr}`;
  return { text: out.join("\n"), old };
}

export const isImported = (repo, rel) => META_GENERATED.test(rel) || repo.importRoots.some((d) => rel === d || rel.startsWith(`${d}/`));

// Units on the same <feat|fix>/<name> form a group, whether or not they already hold work. A unit
// on the ref pinned above it with no work of its own follows the line and belongs to no group.
export function featureGroups(areas) {
  const byKey = new Map();
  for (const a of areas) {
    if (!a.meta?.status || a.meta.status.error) continue;
    const metaOnLine = !!a.meta.status.branch && a.meta.status.branch === a.pinned;
    for (const r of a.stackPinned ? [a.meta] : a.packages) {
      const s = r.status;
      if (!s || s.error || !s.branch || BASE_BRANCHES.has(s.branch)) continue;
      const fromLine = a.stackPinned || metaOnLine;
      if (fromLine && s.branch === r.pinned && !r.modified) continue;
      const p = parseBranch(s.branch);
      if (!byKey.has(p.key)) byKey.set(p.key, { key: p.key, kind: p.kind, repos: [] });
      byKey.get(p.key).repos.push(r);
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}
