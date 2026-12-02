export type ReturnDatePreset = "today" | "week" | "month" | "7d" | "14d" | "30d" | "60d" | "90d" | "all" | "custom";
export interface ReturnDateRange { start: string; end: string }

export function businessToday(timezone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find(part => part.type === type)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function returnDateRange(preset: ReturnDatePreset, today: string): ReturnDateRange {
  if (preset === "all") return { start: "", end: "" };
  const end = today;
  const date = new Date(`${today}T12:00:00Z`);
  if (preset === "week") date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  else if (preset === "month") date.setUTCDate(1);
  else if (/^\d+d$/.test(preset)) date.setUTCDate(date.getUTCDate() - (parseInt(preset, 10) - 1));
  return { start: date.toISOString().slice(0, 10), end };
}

export function validReturnDateRange(range: ReturnDateRange): boolean {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  return valid(range.start) && valid(range.end) && range.start <= range.end;
}

export function isReturnCompleted(status: string | undefined): boolean {
  return ["completed", "complete", "closed", "resolved", "refunded"].includes(String(status || "").trim().toLowerCase());
}

export function isReturnOpen(status: string | undefined): boolean {
  return !isReturnCompleted(status) && !["cancelled", "canceled", "rejected"].includes(String(status || "").trim().toLowerCase());
}
