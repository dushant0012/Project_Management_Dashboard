/**
 * Routines: work that never goes away — daily, weekly or monthly — plus a
 * one-off that has to be done by a chosen date.
 *
 * A routine is one saved skill, not a new task every time: ticking it off
 * records this period's run, and the next period it is due again. Weekly and
 * monthly routines can be pinned to a day ("every Monday", "on the 1st").
 */
import type { Skill } from "../types";

export type Routine = "none" | "daily" | "weekly" | "monthly" | "once";

export const ROUTINES: { key: Routine; label: string }[] = [
  { key: "none", label: "Not a routine" },
  { key: "daily", label: "Every day" },
  { key: "weekly", label: "Every week" },
  { key: "monthly", label: "Every month" },
  { key: "once", label: "Once, on a date" },
];

export const ROUTINE_LABEL: Record<Routine, string> = {
  none: "Not a routine", daily: "Daily", weekly: "Weekly", monthly: "Monthly", once: "One-off",
};

export const ROUTINE_COLOR: Record<Routine, string> = {
  none: "#c4c4c4", daily: "#00c875", weekly: "#579bfc", monthly: "#a25ddc", once: "#fdab3d",
};

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const routineOf = (s: Skill): Routine => (s.routine ?? "none") as Routine;

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Monday of that date's week, so a week runs Monday to Sunday. */
function monday(d: Date): Date {
  const out = new Date(d);
  out.setUTCDate(out.getUTCDate() - ((out.getUTCDay() + 6) % 7));
  return out;
}

/** The name of the period a date falls in: one run counts once per period. */
export function periodKey(routine: Routine, on: Date = new Date()): string {
  if (routine === "weekly") return `w${day(monday(on))}`;
  if (routine === "monthly") return `m${day(on).slice(0, 7)}`;
  if (routine === "once") return "once";
  return `d${day(on)}`;
}

/** The period before this one. */
function back(routine: Routine, on: Date): Date {
  const out = new Date(on);
  if (routine === "weekly") out.setUTCDate(out.getUTCDate() - 7);
  else if (routine === "monthly") out.setUTCMonth(out.getUTCMonth() - 1);
  else out.setUTCDate(out.getUTCDate() - 1);
  return out;
}

export const doneThisPeriod = (runs: string[] | undefined, routine: Routine, on: Date = new Date()) =>
  (runs ?? []).includes(periodKey(routine, on));

/** How many periods in a row it has been done, counting back from now. */
export function streak(runs: string[] | undefined, routine: Routine, on: Date = new Date()): number {
  if (routine === "once" || routine === "none") return 0;
  const done = new Set(runs ?? []);
  let at = new Date(on);
  // Not having done today yet doesn't break a streak; start from the last finished period.
  if (!done.has(periodKey(routine, at))) at = back(routine, at);
  let n = 0;
  while (done.has(periodKey(routine, at)) && n < 400) {
    n += 1;
    at = back(routine, at);
  }
  return n;
}

/** The last few periods, newest last, for the little tick row. */
export function recentPeriods(routine: Routine, count: number, on: Date = new Date()): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  let at = new Date(on);
  for (let i = 0; i < count; i += 1) {
    const d = new Date(at);
    out.unshift({
      key: periodKey(routine, d),
      label: routine === "weekly" ? `${d.getUTCDate()}/${d.getUTCMonth() + 1}`
        : routine === "monthly" ? ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]
        : ["S", "M", "T", "W", "T", "F", "S"][d.getUTCDay()],
    });
    at = back(routine, at);
  }
  return out;
}

/** The day this routine is next wanted, as the team would say it. */
export function whenText(s: Skill): string {
  const r = routineOf(s);
  if (r === "daily") return "Every day";
  if (r === "weekly") return s.weekday ? `Every ${WEEKDAYS[s.weekday - 1]}` : "Every week";
  if (r === "monthly") return s.monthday ? `On the ${s.monthday}${ordinal(s.monthday)} of the month` : "Every month";
  if (r === "once") return s.on ? `By ${s.on}` : "Pick a date";
  return "";
}

const ordinal = (n: number) => (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

/** Where this routine stands right now: done, due, waiting for its day, or late. */
export function dueText(s: Skill): string {
  const r = routineOf(s);
  if (r === "none") return "";
  if (doneThisPeriod(s.runs, r)) return "Done ✓";
  if (r === "once") return !s.on ? "No date yet" : s.on < today() ? "Late" : s.on === today() ? "Due today" : `Due ${s.on}`;
  if (r === "daily") return "Due today";
  if (r === "weekly") {
    if (!s.weekday) return "Due this week";
    const now = ((new Date().getDay() + 6) % 7) + 1;
    return now === s.weekday ? "Due today" : now > s.weekday ? "Late this week" : `Due ${WEEKDAYS[s.weekday - 1]}`;
  }
  if (!s.monthday) return "Due this month";
  const nowDay = new Date().getDate();
  return nowDay === s.monthday ? "Due today" : nowDay > s.monthday ? "Late this month" : `Due the ${s.monthday}${ordinal(s.monthday)}`;
}

/** True when its day has passed and nobody ticked it off. */
export const isLate = (s: Skill) => dueText(s).startsWith("Late");
