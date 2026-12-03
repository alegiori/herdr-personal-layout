const WARN = 70;
const HOT = 90;
const PACE_MARGIN_POINTS = 10;

export function timeLeft(sec) {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return "<1m";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function tokens(n) {
  if (n < 1000) return String(n);
  if (n < 999500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
}

export function level(percent) {
  if (percent >= HOT) return "hot";
  if (percent >= WARN) return "warn";
  return "ok";
}

function verdict(percent, clock) {
  if (percent > clock + PACE_MARGIN_POINTS) return "ahead";
  if (percent < clock - PACE_MARGIN_POINTS) return "under";
  return "on pace";
}

// Too early in a window, a few minutes of use would project wildly.
const MIN_ELAPSED_FOR_PROJECTION = 0.05;

// `projected`: the percent at reset if use keeps its rate so far; `fullInSec`: when it would
// reach 100%, if before the reset. Both null too early in the window.
export function pace(w, now) {
  if (w.resetsAt == null || !w.durationSec) return null;
  const elapsed = Math.min(1, Math.max(0, 1 - (w.resetsAt - now) / w.durationSec));
  const canProject = elapsed >= MIN_ELAPSED_FOR_PROJECTION && w.percent > 0;
  const projected = canProject ? w.percent / elapsed : null;
  const ratePerSec = canProject ? w.percent / (elapsed * w.durationSec) : 0;
  const fullInSec = canProject && projected > 100 ? (100 - w.percent) / ratePerSec : null;
  return { elapsed, verdict: verdict(w.percent, elapsed * 100), projected, fullInSec };
}

export function ago(epoch, now) {
  const s = Math.max(0, now - epoch);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
