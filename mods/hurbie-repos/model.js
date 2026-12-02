// The hurbie workspace as the panel sees it: areas (dev/<area>) holding a meta repo and its
// packages (src/<pkg>), data clones, the stack clone, and each repo's git state.
// Every git call is one exec, so a repo costs two processes at most.
import { exec, readTextFile } from "herdr";
import { mrTargetFor, branchNameIssue, baseRefFor, isProtected, hasOwnWork, needsSync, trackingBase,
  readPins, readStackSection, ownAreaFromManifest, isImported, BASE_BRANCHES } from "./rules.js";

const MANIFEST = "/var/local/hurbie-instance/stack-refs.yaml";

// Finds the workspace root from a folder (it, a parent, or its hurbie_workspace child), then lists
// the areas and every .git below it, skipping the generated trees.
const DISCOVER = String.raw`
d="$1"
for c in "$d/hurbie_workspace" "$d/hurbie_home/hurbie_workspace"; do
  if [ -d "$c/dev" ]; then d="$c"; break; fi
done
for i in 1 2 3 4 5; do
  if [ -d "$d/dev" ] && { [ -d "$d/storage" ] || [ -d "$d/data" ]; }; then break; fi
  p=$(dirname "$d"); [ "$p" = "$d" ] && break; d="$p"
done
[ -d "$d/dev" ] || exit 3
cd "$d" || exit 3
echo "W $d"
for a in dev/*/; do echo "A $(basename "$a")"; done 2>/dev/null
PRUNE='( -name build -o -name install -o -name log -o -name node_modules )'
for kind in d f; do
  tag=G; [ "$kind" = f ] && tag=F
  find dev -maxdepth 4 $PRUNE -prune -o -name .git -type $kind -print 2>/dev/null | sed "s/^/$tag /"
  find data -maxdepth 2 -name .git -type $kind -print 2>/dev/null | sed "s/^/$tag /"
done
for s in "$d/storage/stack" "$HOME/hurbie_storage/stack"; do
  if [ -e "$s/.git" ]; then echo "S $s"; break; fi
done
`;

const STATUS = String.raw`
cd "$1" || { echo "#@err"; exit 0; }
export GIT_OPTIONAL_LOCKS=0
out=$(git status --porcelain=v2 --branch 2>&1) || { echo "#@err $out"; exit 0; }
echo "$out"
gd=$(git rev-parse --absolute-git-dir 2>/dev/null)
if [ -d "$gd/rebase-merge" ] || [ -d "$gd/rebase-apply" ]; then echo "#@op rebase"
elif [ -e "$gd/MERGE_HEAD" ]; then echo "#@op merge"
elif [ -e "$gd/CHERRY_PICK_HEAD" ]; then echo "#@op cherry-pick"; fi
git describe --tags --exact-match HEAD 2>/dev/null | sed 's/^/#@tag /'
git config --get remote.origin.url | sed 's/^/#@url /'
`;

const COUNTS = String.raw`
cd "$1" || exit 0
export GIT_OPTIONAL_LOCKS=0
[ -n "$2" ] && echo "behindTarget $(git rev-list --count HEAD..refs/remotes/origin/"$2" 2>/dev/null || echo x)"
[ -n "$3" ] && echo "aheadOfBase $(git rev-list --count "$3"..HEAD 2>/dev/null || echo x)"
`;

const sh = (script, ...args) => exec("bash", ["-c", script, "bash", ...args], { timeout: 60000 });
const base = (path) => path.slice(path.lastIndexOf("/") + 1);

export function newRepo(dir, name, area, role, pinned) {
  return { dir, name, area, role, pinned: pinned ?? null, dev: true, status: null, remote: null, importRoots: [], areaRef: null };
}

export async function discover(folder) {
  const r = await sh(DISCOVER, folder);
  if (r.code !== 0) return null;
  const lines = r.stdout.split("\n").filter(Boolean);
  const ws = lines.find((l) => l.startsWith("W "))?.slice(2);
  const gits = new Set(lines.filter((l) => /^[GF] /.test(l)).map((l) => l.slice(2).replace(/\/\.git$/, "")));
  // A .git that is a file points to a gitdir elsewhere: a clone that is not in dev mode.
  const notDev = new Set(lines.filter((l) => l.startsWith("F ")).map((l) => l.slice(2).replace(/\/\.git$/, "")));
  const stackDir = lines.find((l) => l.startsWith("S "))?.slice(2);
  const manifestText = await readTextFile(MANIFEST).catch(() => null);
  const stack = readStackSection(manifestText, "areas"), pinsOfData = readStackSection(manifestText, "repos");
  const areaNames = [...new Set([...lines.filter((l) => l.startsWith("A ")).map((l) => base(l.slice(2))), ...Object.keys(stack)])].sort();
  const areas = [];
  for (const name of areaNames) {
    const dir = `${ws}/dev/${name}`, rel = `dev/${name}`, entry = stack[name];
    const area = { name, dir, pinned: entry?.requested_ref ?? null, dev: entry ? entry.dev === "true" : gits.has(rel), meta: null, packages: [], stackPinned: false };
    if (gits.has(rel)) {
      area.meta = newRepo(dir, name, name, "meta", area.pinned);
      area.meta.areaRef = area;
      const mainRepos = await readTextFile(`${dir}/main.repos`).catch(() => null);
      area.stackPinned = mainRepos === null;
      const pins = readPins(mainRepos);
      area.meta.importRoots = [...new Set(Object.keys(pins).map((k) => k.split("/")[0]))];
      const seen = new Set();
      for (const [key, pin] of Object.entries(pins)) {
        seen.add(key);
        const pkg = newRepo(`${dir}/${key}`, key.replace(/^src\//, ""), name, "package", pin.version);
        // Pinned by main.repos but not cloned: listed, not in dev mode.
        pkg.cloned = gits.has(`${rel}/${key}`);
        pkg.dev = pkg.cloned && area.dev && !notDev.has(`${rel}/${key}`);
        area.packages.push(pkg);
      }
      // Clones under src/ that the meta does not pin still deserve a row.
      for (const g of gits) {
        if (!g.startsWith(`${rel}/src/`)) continue;
        const key = g.slice(rel.length + 1);
        if (!seen.has(key) && key.split("/").length === 2) {
          const pkg = newRepo(`${ws}/${g}`, key.replace(/^src\//, ""), name, "package", null);
          pkg.dev = area.dev && !notDev.has(g);
          area.packages.push(pkg);
        }
      }
      for (const p of area.packages) p.areaRef = area;
      area.packages.sort((a, b) => a.name.localeCompare(b.name));
    }
    areas.push(area);
  }
  const data = [...gits].filter((g) => /^data\/[^/]+$/.test(g) && pinsOfData[base(g)]?.dev !== "false")
    .map((g) => newRepo(`${ws}/${g}`, g, null, "data", pinsOfData[base(g)]?.requested_ref));
  const stackRepo = stackDir ? newRepo(stackDir, "stack", null, "stack", null) : null;
  return { ws, areas, data, stack: stackRepo, manifestOwn: ownAreaFromManifest(stack) };
}

export const allRepos = (w) => [...w.areas.flatMap((a) => (a.meta ? [a.meta, ...a.packages] : [])), ...w.data, ...(w.stack ? [w.stack] : [])].filter((r) => r.cloned !== false);

// ---- state of one repo

export function parseStatus(repo, text) {
  const s = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0, changes: 0, error: false, operation: null, tag: null };
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (line.startsWith("#@err")) { s.error = true; s.message = line.slice(6); }
    else if (line.startsWith("#@op ")) s.operation = line.slice(5);
    else if (line.startsWith("#@tag ")) s.tag = line.slice(6);
    else if (line.startsWith("#@url ")) repo.remote = line.slice(6);
    else if (line.startsWith("# branch.oid ")) s.oid = line.slice(13);
    else if (line.startsWith("# branch.head ")) s.branch = line.slice(14) === "(detached)" ? null : line.slice(14);
    else if (line.startsWith("# branch.upstream ")) s.upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { s.ahead = +m[1]; s.behind = +m[2]; }
    } else if (!line.startsWith("#")) {
      // A meta's imported and generated dirs are not its content: only tracked changes count.
      if (repo.role === "meta" && line.startsWith("? ") && isImported(repo, line.slice(2))) continue;
      s.changes++;
    }
  }
  return s;
}

export async function loadStatus(repo, own) {
  const r = await sh(STATUS, repo.dir).catch(() => null);
  if (!r) { repo.status = { error: true }; return; }
  const s = parseStatus(repo, r.stdout);
  if (!s.error && s.branch && !isProtected(repo.role, s.branch)) {
    s.target = mrTargetFor(repo, repo.areaRef, own, s.branch);
    s.nameIssue = branchNameIssue(repo.role, s.branch, repo.role === "stack" ? "develop" : s.target);
    const baseRef = baseRefFor(repo.role, s.branch, own);
    const c = await sh(COUNTS, repo.dir, s.target ?? "", baseRef ?? "").catch(() => null);
    for (const line of c?.stdout.split("\n") ?? []) {
      const [key, value] = line.split(" ");
      if (value !== undefined) s[key] = value === "x" ? null : +value;
    }
  }
  repo.status = s;
}

export const refOf = (r) => {
  const s = r.status;
  if (!s) return "…";
  if (s.error) return "?";
  return s.branch ?? s.tag ?? `detached ${(s.oid ?? "").slice(0, 8)}`;
};
export const dirty = (r) => !!r.status?.changes;
export const unsynced = (r) => !!(r.status?.ahead || r.status?.behind);
export const noUpstream = (r) => !!(r.status?.branch && !r.status.upstream);
export function offPin(r) {
  const s = r.status;
  if (!r.pinned || !s || s.error) return false;
  return !(s.branch === r.pinned || s.tag === r.pinned || (s.oid && r.pinned.length >= 7 && s.oid.startsWith(r.pinned)));
}
export const notable = (r) => !!(r.status && (r.status.error || dirty(r) || unsynced(r) || offPin(r) || noUpstream(r) || r.status.operation));
export const modified = (r) => hasOwnWork(r.status, { dirty: dirty(r), pinned: r.pinned, pinFromLine: r.pinFromLine !== false });
export const syncNeeded = (r) => needsSync(r.role, r.status);
export const tracksBase = (r) => !!(r.status?.branch && trackingBase(r.role, r.status));
export { BASE_BRANCHES };

// ---- files of one repo

const GROUP_OF = (x, y) => {
  if (x === "?" && y === "?") return "untracked";
  if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) return "merge";
  return null;
};

// Files in the Merge / Staged / Changes groups, as the built-in Source Control view lists them.
export async function loadFiles(repo) {
  const r = await exec("git", ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: repo.dir, timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr.trim());
  const groups = { merge: [], staged: [], working: [] };
  for (const entry of r.stdout.split("\0").filter(Boolean)) {
    const x = entry[0], y = entry[1], path = entry.slice(3);
    if (repo.role === "meta" && x === "?" && isImported(repo, path)) continue;
    const special = GROUP_OF(x, y);
    const file = { path, name: base(path), dir: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "" };
    if (special === "merge") groups.merge.push({ ...file, letter: "!", kind: "conflict", group: "merge" });
    else if (special === "untracked") groups.working.push({ ...file, letter: "U", kind: "untracked", group: "working", untracked: true });
    else {
      if (x !== " ") groups.staged.push({ ...file, letter: x, kind: kindOf(x), group: "staged" });
      if (y !== " ") groups.working.push({ ...file, letter: y, kind: kindOf(y), group: "working" });
    }
  }
  for (const list of Object.values(groups)) list.sort((a, b) => a.path.localeCompare(b.path));
  return groups;
}

function kindOf(letter) {
  return letter === "A" ? "added" : letter === "D" ? "deleted" : letter === "R" || letter === "C" ? "renamed" : "modified";
}

// The diff of one file against HEAD (working group), against the index (staged) or the file itself (untracked).
export async function loadDiff(repo, file) {
  if (file.untracked) {
    const text = await readTextFile(`${repo.dir}/${file.path}`).catch(() => null);
    if (text === null) return ["Cannot preview this file (binary, too large, or unreadable)"];
    if (text.includes("\0")) return ["Binary file · no text diff"];
    const lines = text.replace(/\n$/, "").split("\n").slice(0, 1500);
    return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)];
  }
  const args = ["--no-optional-locks", "diff", "--no-ext-diff", "--no-textconv", "--no-color", ...(file.group === "staged" ? ["--cached"] : []), "--", file.path];
  const r = await exec("git", args, { cwd: repo.dir, timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr.trim());
  const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
  return first < 0 ? ["No text diff available"] : all.slice(first, first + 1500).map((l) => (l.length > 3000 ? `${l.slice(0, 3000)}…` : l));
}
