// Reads a QRSPI task folder and works out where it stands. Never writes.
import { exec, readTextFile, home } from "herdr";

const ARTIFACT = /^(\d{2})-(questions|research|design|structure|plan|code-review|mr)-.*\.md$/;
const MARKER = "/agent/plans/qrspi";

export const base = () => `${home()}/hurbie_storage${MARKER}`;

// The pointer may be written inside the container, where hurbie storage is $HURBIE_WORKSPACE/storage.
export function hostPath(path) {
  const at = path.indexOf(MARKER + "/");
  return at < 0 ? path : base() + path.slice(at + MARKER.length);
}

// Tasks live at <base>/<project>/tasks/<task>, or at <base>/tasks/<task> in the older layout (no project).
function projectOf(dir) {
  const parent = dir.split("/").slice(0, -2).join("/");
  return parent === base() ? null : parent.split("/").at(-1);
}

// The pointer may name a path that no longer exists (an old repo docs/qrspi folder): match the task by name.
export async function currentTaskDir(tasks) {
  const text = (await readTextFile(`${base()}/current`))?.trim();
  if (!text) return null;
  const dir = hostPath(text), name = dir.split("/").at(-1);
  return tasks.find((task) => task.dir === dir)?.dir ?? tasks.find((task) => task.name === name)?.dir ?? null;
}

export async function listTasks() {
  const found = await exec("find", [base(), "-mindepth", "2", "-maxdepth", "3", "-type", "d", "-path", "*/tasks/*"]);
  if (found.code !== 0) return [];
  return found.stdout.split("\n").filter((dir) => dir && dir.split("/").at(-2) === "tasks")
    .map((dir) => ({ dir, project: projectOf(dir), name: dir.split("/").at(-1) }))
    .sort((a, b) => b.name.localeCompare(a.name));
}

function frontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---/.exec(text);
  const fields = {};
  for (const line of match?.[1].split("\n") ?? []) {
    const at = line.indexOf(":");
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return fields;
}

// The lines under "## <heading>", up to the next "## ".
function section(text, heading) {
  const lines = text.split("\n"), start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return [];
  const rest = lines.slice(start + 1), end = rest.findIndex((l) => l.startsWith("## "));
  return end < 0 ? rest : rest.slice(0, end);
}

function checklist(text) {
  const boxes = section(text, "Checklist").filter((l) => /^\s*- \[[ xX]\]/.test(l));
  return { done: boxes.filter((l) => /\[[xX]\]/.test(l)).length, total: boxes.length };
}

function summarize(kind, text) {
  const fields = frontmatter(text), info = {};
  if (kind === "design") {
    info.open = section(text, "Design Questions").filter((l) => /^### Q\d+/.test(l)).length;
    info.badge = info.open ? `${info.open} open` : "resolved";
  } else if (kind === "structure" || kind === "plan") {
    Object.assign(info, checklist(text));
    if (kind === "plan") info.status = (fields.status || /Status:\s*(DRAFT|CONFIRMED)/i.exec(text)?.[1] || "DRAFT").toUpperCase();
    info.badge = [info.status, info.total ? `${info.done}/${info.total}` : null].filter(Boolean).join(" · ");
  } else if (kind === "code-review") {
    const counts = /Findings:\s*(\d+) blocking \/ (\d+) worth-fixing \/ (\d+) nit/.exec(text);
    info.blocking = Number(counts?.[1] ?? 0); info.worth = Number(counts?.[2] ?? 0);
    info.fixable = info.blocking + info.worth > 0;
    info.badge = counts ? `${counts[1]} B · ${counts[2]} W · ${counts[3]} n` : (/Verdict:\s*(\w+)/.exec(text)?.[1] ?? "");
  } else if (kind === "mr") {
    const line = section(text, "Verdict").find((l) => l.trim()) ?? "";
    info.verdict = line.startsWith("NOT READY") ? "NOT READY" : line.startsWith("READY") ? "READY" : "?";
    info.badge = info.verdict;
  }
  return info;
}

export async function loadTask(dir) {
  const listing = await exec("ls", ["-1", dir]);
  if (listing.code !== 0) return null;
  const files = listing.stdout.split("\n").filter(Boolean).sort();
  const task = { dir, name: dir.split("/").at(-1), project: projectOf(dir), artifacts: [], latest: {} };
  const ticket = files.includes("ticket.md") ? await readTextFile(`${dir}/ticket.md`) : null;
  if (ticket) {
    const fields = frontmatter(ticket);
    task.ticket = { path: `${dir}/ticket.md`, id: fields.issue_id !== "null" ? fields.issue_id : null, title: fields.issue_title };
  }
  for (const file of files) {
    const match = ARTIFACT.exec(file);
    if (!match) continue;
    const artifact = { num: Number(match[1]), kind: match[2], file, path: `${dir}/${file}` };
    task.artifacts.push(artifact);
    task.latest[artifact.kind] = artifact; // files are sorted, so the newest of a kind wins
  }
  for (const artifact of Object.values(task.latest)) {
    const text = await readTextFile(artifact.path);
    if (text) Object.assign(artifact, summarize(artifact.kind, text));
  }
  return task;
}

const step = (command, label = command, fresh = false) => ({ command, label, fresh });
const hint = (label) => ({ label });

// Mirrors the Finish sections of the qrspi skills: plain rules, not a re-implementation.
export function nextSteps(task) {
  const L = task.latest, review = L["code-review"], mr = L.mr;
  if (!task.ticket) return { route: null, steps: [hint("No ticket.md: run /qrspi:start")] };
  const route = L.questions || L.research || L.design || L.structure ? "full" : L.plan ? "small" : null;
  if (!route) return { route: "not chosen", steps: [step("/qrspi:questions", "Full route: /qrspi:questions"), step("/qrspi:plan", "Small route: /qrspi:plan")] };
  const result = (...steps) => ({ route, steps });

  if (route === "full") {
    if (!L.questions) return result(step("/qrspi:questions"));
    if (!L.research) return result(step("/qrspi:research", "/qrspi:research (fresh session)", true));
    if (!L.design) return result(step("/qrspi:design"));
    if (L.design.open) return result(hint(`Answer ${L.design.open} open design question(s) in the design session, or /qrspi:iterate-design <answer>`));
    if (!L.structure) return result(step("/qrspi:structure"));
  }
  if (L.plan && L.plan.status !== "CONFIRMED" && (route === "small" || L.plan.num > L.structure.num)) {
    return result(hint("Plan is DRAFT: confirm it in the plan session, or /qrspi:iterate-plan <feedback>"));
  }
  const source = L.plan?.status === "CONFIRMED" ? L.plan : L.structure;
  if (source?.total && source.done < source.total) return result(step("/qrspi:implement", `/qrspi:implement (phase ${source.done + 1}/${source.total})`));

  if (route === "full" && !review) return result(step("/qrspi:code-review"));
  if (review?.fixable && !(mr && mr.num > review.num)) {
    return result(hint("Fix the review findings: /qrspi:iterate-implementation <finding>"), step("/qrspi:code-review", "Review again: /qrspi:code-review"), step("/qrspi:mr"));
  }
  if (!mr) return route === "small" ? result(step("/qrspi:mr"), step("/qrspi:code-review", "Optional: /qrspi:code-review")) : result(step("/qrspi:mr"));
  if (mr.verdict === "READY") return result(hint("READY: commit, push and open the MR"));
  return result(hint("Fix the MR findings: /qrspi:iterate-implementation <finding>"), step("/qrspi:mr", "Audit again: /qrspi:mr"));
}
