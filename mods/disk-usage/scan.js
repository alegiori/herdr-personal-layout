// The scan: one `du` pass over home (3 levels), then the disk, caches, largest folders, hurbie folders and Docker as JSON.
import { exec } from "herdr";

// Known cache folders outside ~/.cache; missing ones are skipped.
const EXTRA_CACHES = [".npm", ".gradle/caches", ".cargo/registry", ".m2/repository", ".ccache", ".conda/pkgs", ".local/share/Trash"];

const SCAN = String.raw`
import json, os, re, shutil, subprocess, sys, time
HOME = os.path.expanduser("~")
EXTRA = json.loads(sys.argv[1])

# du counts each file once, so one pass gives every folder's size down to 3 levels.
out = subprocess.run(["du", "-x", "-k", "-d3", HOME], capture_output=True, text=True).stdout
sizes, kids = {}, {}
for line in out.splitlines():
    kb, _, path = line.partition("\t")
    if not kb.isdigit(): continue
    sizes[path] = int(kb) * 1024
    kids.setdefault(os.path.dirname(path), []).append(path)

def mtime(path):
    try: return os.stat(path).st_mtime
    except OSError: return None

def row(path, label=None, used=None):
    return {"label": label or os.path.basename(path), "path": path, "bytes": sizes.get(path, 0), "changed": used or mtime(path)}

def children(path, top=None):
    rows = sorted((row(p) for p in kids.get(path, [])), key=lambda r: -r["bytes"])
    return rows[:top] if top else rows

# whole=False: the rows leave a subfolder out (shown as its own group), so the total is their sum.
def group(title, path, rows, whole=True):
    return {"title": title, "path": path, "bytes": sizes.get(path, 0) if whole else sum(r["bytes"] for r in rows), "rows": rows}

# Hurbie contexts: the folder comes from each context's meta.json, last use from its newest state file.
launchpad = os.path.join(HOME, ".hurbie-launchpad")
contexts, known = [], set()
for ctx in sorted(os.listdir(os.path.join(launchpad, "contexts")) if os.path.isdir(os.path.join(launchpad, "contexts")) else []):
    state = os.path.join(launchpad, "contexts", ctx)
    try: meta = json.load(open(os.path.join(state, "meta.json")))
    except Exception: continue
    used = max((mtime(os.path.join(d, f)) or 0 for d, _, fs in os.walk(state) for f in fs), default=0) or None
    known.add(meta.get("folder"))
    contexts.append(row(meta.get("folder", ""), meta.get("name"), used))
for path in kids.get(os.path.join(HOME, "hurbie_contexts"), []):
    if path not in known: contexts.append(dict(row(path), orphan=True))
contexts.sort(key=lambda r: -r["bytes"])

storage = os.path.join(HOME, "hurbie_storage")
hurbie = [
    group("Contexts", os.path.join(HOME, "hurbie_contexts"), contexts),
    group("Bags", os.path.join(storage, "bags"), children(os.path.join(storage, "bags"))),
    group("Storage, other", storage, [r for r in children(storage) if r["label"] != "bags"], False),
    group("Launchpad repos", os.path.join(launchpad, "repos"), children(os.path.join(launchpad, "repos"))),
    group("Launchpad, other", launchpad, [r for r in children(launchpad) if r["label"] != "repos"], False),
]

# Docker holds the stack images; its sizes are decimal strings like "126.6GB".
def to_bytes(text):
    m = re.match(r"([\d.]+)\s*([kKMGT]?B)", text or "")
    return int(float(m.group(1)) * {"B": 1, "kB": 1e3, "KB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12}[m.group(2)]) if m else 0
docker = []
try:
    r = subprocess.run(["docker", "system", "df", "--format", "{{json .}}"], capture_output=True, text=True, timeout=30)
    for line in r.stdout.splitlines():
        d = json.loads(line)
        docker.append({"label": d["Type"], "path": "", "bytes": to_bytes(d["Size"]), "changed": None,
                       "reclaimable": to_bytes(d["Reclaimable"]), "count": f'{d["Active"]}/{d["TotalCount"]} in use'})
except Exception: pass
if docker: hurbie.append({"title": "Docker", "path": "", "bytes": sum(r["bytes"] for r in docker), "rows": docker})

caches = children(os.path.join(HOME, ".cache"))
caches += [row(os.path.join(HOME, p), "~/" + p) for p in EXTRA if os.path.join(HOME, p) in sizes]
caches = sorted((r for r in caches if r["bytes"] > 0), key=lambda r: -r["bytes"])[:25]

disk = shutil.disk_usage(HOME)
print(json.dumps({"at": time.time(), "disk": {"total": disk.total, "used": disk.used, "free": disk.free},
                  "largest": children(HOME, 20), "caches": caches, "hurbie": hurbie}))
`;

export async function scan() {
  const r = await exec("python3", ["-c", SCAN, JSON.stringify(EXTRA_CACHES)], { timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `scan exited ${r.code}`);
  return JSON.parse(r.stdout);
}
