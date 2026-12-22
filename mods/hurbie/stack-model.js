// Hurbie contexts as the panel sees them, read straight from hurbie's state folder in one
// Python call; every change goes through the hurbie CLI, so the CLI and the panel agree.
import { exec, run, home, readTextFile } from "herdr";

// One JSON with every context: stored dev set, stack branch, last up, running container,
// the stack's areas (from its cached stack_tool_options.yaml) and its settings.
const READ = String.raw`
import glob, json, os, re, subprocess, yaml

STATE = os.path.expanduser("~/.hurbie-launchpad")

def load_json(path):
    try:
        with open(path) as f: return json.load(f)
    except Exception: return None

def load_yaml(path):
    try:
        with open(path) as f: return yaml.safe_load(f) or {}
    except Exception: return {}

try:
    names = subprocess.run(["docker", "ps", "--format", "{{.Names}}"], capture_output=True, text=True, timeout=10).stdout.split()
    docker = True
except Exception:
    names, docker = [], False

# The newest cached stack options of a component, by pipeline id: the cache's file times are
# all the same. Within one stack line (host/folder) when given, as that is what the next Up pulls.
def newest_sto(component, line="*/*"):
    found = glob.glob(f"{STATE}/compose/{line}/*/{component}/stack_tool_options.yaml")
    pipeline = lambda p: int(re.sub(r"\D", "", p.split("/")[-3]) or 0)
    return max(found, key=pipeline) if found else None

contexts = []
for meta_path in glob.glob(f"{STATE}/contexts/*/meta.json"):
    store = os.path.dirname(meta_path)
    meta = load_json(meta_path) or {}
    name, hash_ = meta.get("name"), os.path.basename(store)
    if not name: continue
    stored = load_yaml(f"{store}/settings.yaml")
    consumed = load_json(f"{store}/runtime/default/consumed.json")
    instance = load_json(f"{store}/instances.d/default.json")

    # 'hurbie stack' shows the most recent entry of this history as the current config.
    branch, history = None, []
    try:
        with open(f"{store}/config-lock-history.jsonl") as f:
            history = [json.loads(l) for l in f if l.strip()]
    except Exception: pass
    if history:
        last = max(history, key=lambda e: e.get("created_at") or "")
        branch = (last.get("descriptors") or {}).get("stack_branch")

    component = (consumed or {}).get("component") or (instance or {}).get("component") or "drive-cqn_gen1-main"
    sto_path = None
    compose = ((consumed or {}).get("resolved") or {}).get("compose") or {}
    host = ((consumed or {}).get("resolved") or {}).get("host_identity")
    if compose.get("artifact_id") and host:
        folder = re.sub(r"\.i3ai\.\d+$", "", compose["artifact_id"])
        sto_path = newest_sto(component, f"{glob.escape(host)}/{glob.escape(folder)}")
    sto_path = sto_path or newest_sto(component)
    sto = load_yaml(sto_path) if sto_path else {}

    home = stored.get("host_home") or f"{meta.get('folder')}/hurbie_home"
    overrides = load_yaml(f"{home}/stack-settings.overrides.yaml")
    settings = []
    for key, spec in (sto.get("stack_settings") or {}).items():
        spec = spec if isinstance(spec, dict) else {"default": spec}
        settings.append({"key": key, "default": spec.get("default"), "description": spec.get("description") or "",
                         "display": spec.get("display", True), "override": overrides.get(key)})

    contexts.append({
        "name": name, "hash": hash_, "folder": meta.get("folder"),
        "running": any(n.startswith(f"hurbie_{name}_{hash_}_") for n in names),
        "dev": stored.get("dev") or [], "noDev": stored.get("no_dev") or [],
        "branch": branch, "component": component,
        "lastUp": None if not consumed else {"at": consumed.get("consumed_at"), "dev": consumed.get("dev") or [],
                                             "noDevBelow": bool(consumed.get("no_dev_below")), "settings": consumed.get("settings") or {}},
        "instance": None if not instance else {"startedAt": instance.get("started_at"), "target": instance.get("target_identity")},
        # defaultDev: in dev mode unless listed in no_dev (default_dev_mode, like the *_tools areas).
        "areas": [{"name": k, "dependsOn": (v or {}).get("depends_on") or [], "defaultDev": bool((v or {}).get("default_dev_mode"))}
                  for k, v in (sto.get("areas") or {}).items()],
        "groups": {k: (v or {}).get("members") or [] for k, v in (sto.get("groups") or {}).items()},
        "repos": list((sto.get("repos") or {}).keys()),
        # Components with a dev-mode setup (HURBIE_DEV_MODE_* env), like platform_parameters.
        "platform": [k for k, v in (sto.get("components") or {}).items()
                     if any(e.startswith("HURBIE_DEV_MODE_") for e in ((v or {}).get("env") or {}))],
        "settings": settings,
    })

print(json.dumps({"docker": docker, "contexts": contexts}))
`;

const HURBIE = 'export PATH="$HOME/.local/bin:$PATH"; exec hurbie "$@"';

export async function loadContexts() {
  const r = await exec("python3", ["-c", READ], { timeout: 30000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || "Couldn't read the hurbie state");
  const data = JSON.parse(r.stdout);
  // base first, as hurbie lists it; the others by name.
  data.contexts.sort((a, b) => (b.name === "base") - (a.name === "base") || a.name.localeCompare(b.name));
  return data;
}

// A quick hurbie call; rejects with the CLI's own last line on failure.
async function hurbie(args, env = "") {
  const r = await exec("bash", ["-c", `${env}${HURBIE}`, "bash", ...args], { timeout: 60000 });
  if (r.code !== 0) {
    const plain = `${r.stderr}\n${r.stdout}`.replace(/[│╭╮╰╯─]+/g, " ").split("\n").map((l) => l.trim()).filter(Boolean);
    throw new Error(plain.at(-1) ?? `hurbie ${args[0]} failed`);
  }
  return r.stdout;
}

// 'context set' has no --context flag: it acts on the context named by HURBIE_CONTEXT.
export const saveDev = (context, dev) =>
  hurbie(["context", "set", ...(dev.length ? dev.flatMap((a) => ["--dev", a]) : ["--dev", "none"])], `export HURBIE_CONTEXT=${shellWord(context)}; `);

export const saveNoDev = (context, noDev) =>
  hurbie(["context", "set", ...(noDev.length ? noDev.flatMap((a) => ["--no-dev", a]) : ["--no-dev", "none"])], `export HURBIE_CONTEXT=${shellWord(context)}; `);

export const saveBranch = (context, branch) => hurbie(["stack", "--context", context, "--stack-branch", branch]);

export const saveSetting = (context, key, value) =>
  value === null ? hurbie(["settings", "unset", "--context", context, key]) : hurbie(["settings", "set", "--context", context, key, String(value)]);

function shellWord(s) { return `'${String(s).replace(/'/g, "'\\''")}'`; }

// A failed job leaves a file named by its id here while its tab stays open.
const FAILED_DIR = ".cache/herdr-app/hurbie-jobs";

// Up, Start and Stop run in a terminal tab, so their progress and prompts stay in view. The
// tab closes by itself on success and waits for Enter after a failure. Returns the job's id.
export function launch(kind, context, { devBelow = true } = {}) {
  const id = Date.now().toString(36);
  const args = [kind, "--context", context];
  if (kind === "up" && !devBelow) args.push("--no-dev-below");
  const line = `hurbie ${args.map(shellWord).join(" ")}`;
  const failed = `"$HOME/${FAILED_DIR}/${id}"`;
  const script = `export PATH="$HOME/.local/bin:$PATH"; echo "$ ${line.replace(/"/g, '\\"')}"; ${line}; s=$?; ` +
    `if [ $s -ne 0 ]; then mkdir -p "$HOME/${FAILED_DIR}"; echo $s > ${failed}; echo; ` +
    `read -rp "hurbie ${kind} stopped with exit code $s. Press Enter to close. "; rm -f ${failed}; fi; exit $s`;
  run("terminal.open", { argv: ["bash", "-c", script, `hurbie-job:${kind}:${id}:${context}`], place: "tab", name: `hurbie ${kind} · ${context}` });
  return id;
}

// A job's kind, id and context, from the marker in its tab's argv.
export function jobMarker(terminal) {
  const marker = (terminal.argv ?? []).find((a) => typeof a === "string" && a.startsWith("hurbie-job:"));
  if (!marker) return null;
  const [, kind, id, ...name] = marker.split(":");
  return { kind, id, context: name.join(":") };
}

// The job still running for a context: a failed one waiting for Enter doesn't count.
export function jobOf(terminals, context, failed = new Set()) {
  for (const t of terminals) {
    const job = jobMarker(t);
    if (job?.context === context && !failed.has(job.id)) return job;
  }
  return null;
}

// The ids among these whose job failed.
export async function failedJobs(ids) {
  const out = new Set();
  for (const id of ids) if ((await readTextFile(`${home()}/${FAILED_DIR}/${id}`)) != null) out.add(id);
  return out;
}

// Areas that dev-below puts in dev mode on top of the chosen ones: everything that depends on them.
export function cascade(areas, chosen) {
  const dependents = new Map(areas.map((a) => [a.name, []]));
  for (const a of areas) for (const d of a.dependsOn) dependents.get(d)?.push(a.name);
  const out = new Set(), queue = chosen.filter((n) => dependents.has(n));
  while (queue.length) {
    for (const next of dependents.get(queue.shift()) ?? []) {
      if (out.has(next) || chosen.includes(next)) continue;
      out.add(next); queue.push(next);
    }
  }
  return out;
}

// The checklist's rows: the stack's groups, its other areas, and the data repos.
export function areaRows(ctx) {
  const grouped = new Set(Object.values(ctx.groups).flat());
  const known = new Set(ctx.areas.map((a) => a.name));
  // Areas in dev mode by default get their own row: unchecking one fetches it compiled.
  const ungrouped = ctx.areas.filter((a) => !grouped.has(a.name));
  const rows = [{ label: "Base", items: ungrouped.filter((a) => !a.defaultDev).map((a) => ({ name: a.name, label: a.name })) }];
  const tools = ungrouped.filter((a) => a.defaultDev);
  if (tools.length) rows.push({ label: "Tools", items: tools.map((a) => ({ name: a.name, label: a.name.replace(/_tools$/, "") })) });
  for (const [group, members] of Object.entries(ctx.groups)) {
    const items = members.filter((m) => known.has(m)).map((m) => ({ name: m, label: m.startsWith(`${group}_`) ? m.slice(group.length + 1) : m }));
    if (items.length) rows.push({ label: group[0].toUpperCase() + group.slice(1), items });
  }
  if (ctx.repos.length) rows.push({ label: "Data", items: ctx.repos.map((r) => ({ name: r, label: r })) });
  if (ctx.platform.length) rows.push({ label: "Platform", items: ctx.platform.map((p) => ({ name: p, label: p })) });
  return rows.filter((r) => r.items.length);
}
