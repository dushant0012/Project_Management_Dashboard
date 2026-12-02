export const DATE_PRESETS: { label: string; days: number }[] = [
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
  { label: "60d", days: 60 },
  { label: "90d", days: 90 },
];

// Local calendar day: toISOString() is UTC, which in IST gives "yesterday" until 05:30.
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function todayISO(): string {
  return isoDay(new Date());
}

export function daysAgoISO(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return isoDay(d);
}

export type DashboardPeriod = `${number}d` | "today" | "yesterday" | "24h" | "mtd" | "ytd" | "all";

export function dashboardPeriodStart(period: Exclude<DashboardPeriod, "all">, now = new Date()): Date {
  const start = new Date(now);
  if (period === "24h") return new Date(start.getTime() - 86_400_000);
  start.setHours(0, 0, 0, 0);
  if (period === "ytd") start.setMonth(0, 1);
  else if (period === "mtd") start.setDate(1);
  else if (period === "yesterday") start.setDate(start.getDate() - 1);
  else if (period !== "today") start.setDate(start.getDate() - Number.parseInt(period, 10) + 1);
  return start;
}

export function dashboardPeriodRange(period: DashboardPeriod, now = new Date()) {
  if (period === "all") return { start: "", end: "" };
  const start = isoDay(dashboardPeriodStart(period, now));
  return { start, end: period === "yesterday" ? start : isoDay(now) };
}

export function diffDays(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
}

export function activePresetDays(startDate: string, endDate: string): number | undefined {
  const span = diffDays(startDate, endDate);
  if (endDate !== todayISO()) return undefined;
  return DATE_PRESETS.find((p) => p.days === span)?.days;
}

export function reportingDateRange(days: number | "12m", now = new Date()) {
  const end = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const first = new Date(`${end}T00:00:00Z`);
  if (days === "12m") {
    const year = first.getUTCFullYear() - 1;
    const month = first.getUTCMonth();
    const day = Math.min(first.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
    first.setUTCFullYear(year, month, day + 1);
  } else {
    first.setUTCDate(first.getUTCDate() - days + 1);
  }
  return { start: first.toISOString().slice(0, 10), end };
}
