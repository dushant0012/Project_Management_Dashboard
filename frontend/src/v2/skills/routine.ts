/**
 * Routines: work that never goes away — daily, weekly or monthly.
 * A routine is one saved skill, not a new task every time: ticking it off
 * records this period's run, and the next period it is due again.
 */
export type Routine = "none" | "daily" | "weekly" | "monthly";

export const ROUTINES: { key: Routine; label: string; every: string }[] = [
  { key: "none", label: "Not a routine", every: "Runs when someone asks for it" },
  { key: "daily", label: "Every day", every: "Due again tomorrow morning" },
  { key: "weekly", label: "Every week", every: "Due again on Monday" },
  { key: "monthly", label: "Every month", every: "Due again on the 1st" },
];

export const ROUTINE_LABEL: Record<Routine, string> = {
  none: "Not a routine", daily: "Daily", weekly: "Weekly", monthly: "Monthly",
};

export const ROUTINE_COLOR: Record<Routine, string> = {
  none: "#c4c4c4", daily: "#00c875", weekly: "#579bfc", monthly: "#a25ddc",
};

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

export const dueText = (routine: Routine, runs: string[] | undefined) =>
  routine === "none" ? "" : doneThisPeriod(runs, routine) ? "Done ✓" : routine === "daily" ? "Due today" : routine === "weekly" ? "Due this week" : "Due this month";
