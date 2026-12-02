// Pipeline status of each feature branch, from the GitLab API: the head pipeline of its open merge
// request, else the latest pipeline of the branch. The token never reaches the script: the shell
// reads it (storage/agent/gitlab_token, ~/hurbie_storage/agent/gitlab_token, the gitlab.com entry
// of ~/.netrc, else git's credential for gitlab.com) and curl makes the call. A refused token turns
// the feature off, a throttled or failing API pauses it; an unread status shows nothing.
import { exec } from "herdr";
import { isProtected } from "./rules.js";

const POLL_MS = 2 * 60 * 1000, PAUSE_MS = 5 * 60 * 1000, CONCURRENCY = 4;
export const ACTIVE = new Set(["created", "waiting_for_resource", "preparing", "pending", "running", "scheduled"]);

// gitlab.com project path of an origin URL, or null for any other host.
export function projectPath(remote) {
  const m = /^(?:git@gitlab\.com:|ssh:\/\/git@gitlab\.com(?::\d+)?\/|https:\/\/(?:[^@/]+@)?gitlab\.com\/)(.+?)(?:\.git)?\/?$/.exec((remote ?? "").trim());
  return m ? m[1] : null;
}

// Prints the HTTP status, then the body; NOTOKEN when no token is found.
const CALL = String.raw`
ws="$1"; path="$2"; T=""
for f in "$ws/storage/agent/gitlab_token" "$HOME/hurbie_storage/agent/gitlab_token"; do
  if [ -s "$f" ]; then T=$(tr -d '[:space:]' < "$f"); break; fi
done
[ -z "$T" ] && T=$(awk '/machine/{m=$2} /password/ && m=="gitlab.com"{print $2; exit}' "$HOME/.netrc" 2>/dev/null)
[ -z "$T" ] && T=$(printf 'protocol=https\nhost=gitlab.com\n\n' | GIT_TERMINAL_PROMPT=0 GIT_ASKPASS= git credential fill 2>/dev/null | sed -n 's/^password=//p')
[ -z "$T" ] && { echo NOTOKEN; exit 0; }
url="https://gitlab.com/api/v4$path"
out=$(curl -sS -m 15 -w '\n%{http_code}' -H "PRIVATE-TOKEN: $T" "$url" 2>/dev/null); code=\${out##*$'\n'}
if [ "$code" = 401 ]; then out=$(curl -sS -m 15 -w '\n%{http_code}' -H "Authorization: Bearer $T" "$url" 2>/dev/null); code=\${out##*$'\n'}; fi
echo "$code"; echo "\${out%$'\n'*}"
`.replace(/\\\$\{/g, "${");

export class Pipelines {
  constructor(ws) { this.ws = ws; this.byKey = new Map(); this.state = "ok"; this.pausedUntil = 0; this.running = null; }

  of(repo) {
    const s = repo.status;
    if (!s?.branch) return null;
    const hit = this.byKey.get(`${repo.dir}\0${s.branch}`);
    return hit && hit.oid === s.oid ? hit : null;
  }

  async get(path) {
    const r = await exec("bash", ["-c", CALL, "bash", this.ws, path], { timeout: 40000 }).catch(() => null);
    const lines = (r?.stdout ?? "").split("\n"), first = lines[0].trim();
    if (first === "NOTOKEN") { this.state = "notoken"; return null; }
    const code = +first;
    if (code === 401 || code === 403) { this.state = "refused"; return null; }
    if (code === 429 || code >= 500 || !code) { this.pausedUntil = Date.now() + PAUSE_MS; return null; }
    if (code !== 200) return undefined;
    try { return JSON.parse(lines.slice(1).join("\n")); } catch { return undefined; }
  }

  async read(repo) {
    const { branch, oid } = repo.status, project = encodeURIComponent(projectPath(repo.remote));
    const base = `/projects/${project}`;
    const mrs = await this.get(`${base}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}&per_page=1`);
    if (mrs === null) return null;
    let mr = null, pipeline = null;
    if (Array.isArray(mrs) && mrs.length) {
      const full = await this.get(`${base}/merge_requests/${mrs[0].iid}`);
      if (full === null) return null;
      const m = full ?? mrs[0];
      mr = { iid: m.iid, url: m.web_url, draft: !!(m.draft || m.work_in_progress) };
      if (m.head_pipeline) pipeline = { status: m.head_pipeline.status, url: m.head_pipeline.web_url };
    }
    if (!pipeline) {
      const list = await this.get(`${base}/pipelines?ref=${encodeURIComponent(branch)}&per_page=1`);
      if (list === null) return null;
      if (Array.isArray(list) && list.length) pipeline = { status: list[0].status, url: list[0].web_url };
    }
    return { branch, oid, mr, pipeline };
  }

  // Feature branches that are on origin: the only ones with a pipeline or a merge request.
  targets(repos) {
    return repos.filter((r) => {
      const s = r.status;
      return s && !s.error && s.branch && s.upstream && !isProtected(r.role, s.branch) && projectPath(r.remote);
    });
  }

  // `force` re-reads every branch; otherwise only the active ones and the new commits.
  refresh(repos, { force = false } = {}) {
    if (this.running) return this.running;
    this.running = this.run(repos, force).finally(() => { this.running = null; });
    return this.running;
  }

  async run(repos, force) {
    if (Date.now() < this.pausedUntil) return false;
    if (force) this.state = "ok";
    const queue = this.targets(repos).filter((r) => {
      if (force) return true;
      const hit = this.byKey.get(`${r.dir}\0${r.status.branch}`);
      return !hit || hit.oid !== r.status.oid || (hit.pipeline && ACTIVE.has(hit.pipeline.status));
    });
    let changed = false;
    const worker = async () => {
      while (queue.length && this.state === "ok" && Date.now() >= this.pausedUntil) {
        const r = queue.shift(), res = await this.read(r);
        if (res) { this.byKey.set(`${r.dir}\0${res.branch}`, res); changed = true; }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return changed;
  }

  anyActive() { return [...this.byKey.values()].some((v) => v.pipeline && ACTIVE.has(v.pipeline.status)); }
}

export const POLL = POLL_MS;
