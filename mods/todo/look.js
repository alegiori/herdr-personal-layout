// What the list and the task view share: icons, Material colours, due dates, task order.
import { svg } from "gpui-kit";
import { settings } from "herdr";

const ICON = (name) => `mods/todo/icons/${name}.svg`;
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86400000;

export const Icon = (name, size = 14) => svg(ICON(name)).size(size).flex_none();

// Material 3 as Google Tasks draws it: Google blue as the primary colour, cards on a
// surface container, pill buttons and outlined date chips. Theme colours fill the rest.
const MATERIAL = {
  dark: { primary: "#8ab4f8", onPrimary: "#062e6f", error: "#f28b82" },
  light: { primary: "#1a73e8", onPrimary: "#ffffff", error: "#d93025" },
};
export const material = () => MATERIAL[settings().dark === false ? "light" : "dark"];

// Remembered on this computer; storage can be missing or refuse.
export function savedSet(key) {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {
    return new Set();
  }
}
export function saveSet(key, set) {
  try {
    localStorage.setItem(key, JSON.stringify([...set]));
  } catch {
    // Not remembered, still applied.
  }
}

// A due date is a day: Google stores it as midnight UTC, so only its date part counts.
export function dueOf(task) {
  if (!task.due) return null;
  const [y, m, d] = task.due.slice(0, 10).split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((day - today) / DAY_MS);
  const label =
    diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday"
      : diff > 1 && diff < 7 ? WEEKDAYS[day.getDay()]
        : `${WEEKDAYS[day.getDay()]}, ${d} ${MONTHS[m - 1]}${y !== today.getFullYear() ? ` ${y}` : ""}`;
  return { label, overdue: diff < 0 };
}

export const byPosition = (a, b) => (a.position ?? "").localeCompare(b.position ?? "");
export const byCompleted = (a, b) => (b.completed ?? "").localeCompare(a.completed ?? "");
export const isDone = (task) => task.status === "completed";

// A due date as "YYYY-MM-DD", and back as Google stores it.
export const dueDay = (task) => (task.due ? task.due.slice(0, 10) : null);
export const dueValue = (day) => (day ? `${day}T00:00:00.000Z` : null);
