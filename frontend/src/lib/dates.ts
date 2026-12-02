// Shared date helpers for work-order deadlines.
//
// Deadlines in the DB are stored as date-only strings ("2026-08-19"). Parsing such a
// string with `new Date("2026-08-19")` treats it as UTC midnight, which displays as the
// *previous* day in timezones behind UTC (e.g. EST shows Aug 18). All deadline display /
// comparison code should go through these helpers so date-only strings are treated as
// LOCAL dates.

/** Parse a date string that may be date-only ("2026-08-19") or a full ISO string.
 *  Date-only strings are interpreted as LOCAL dates (no UTC shift). Returns null for empty/invalid input. */
export function parseDateSafe(value: string | null | undefined): Date | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

/** Convert any date string to a LOCAL date-only "YYYY-MM-DD" for consistent storage. */
export function toLocalDateOnly(value: string | null | undefined): string {
  const d = parseDateSafe(value);
  if (!d) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** True when the deadline is in the past (deadline day itself counts as past due). */
export function isPastDue(value: string | null | undefined): boolean {
  const d = parseDateSafe(value);
  return !!d && d.getTime() < Date.now();
}

/** Format a date string as "Aug 19, 2026". */
export function formatDateShort(value: string | null | undefined, opts?: Intl.DateTimeFormatOptions): string {
  const d = parseDateSafe(value);
  if (!d) return "—";
  return d.toLocaleDateString("en-US", opts ?? { month: "short", day: "numeric", year: "numeric" });
}

/** Format a date string as "Aug 19" (no year). */
export function formatDateTiny(value: string | null | undefined): string {
  const d = parseDateSafe(value);
  if (!d) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Format a date string with time, e.g. "Aug 19, 2026, 10:30 AM". */
export function formatDateTimeShort(value: string | null | undefined): string {
  const d = parseDateSafe(value);
  if (!d) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}
/** Template date display everywhere in custom pages: "Oct 13, 2026".
 *  Accepts YYYY-MM-DD, ISO date-times and M/D/YYYY or M/D/YY; anything else is returned unchanged. */
export function formatTemplateDate(value: string | null | undefined): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  const date = slash
    ? new Date(Number(slash[3].length === 2 ? `20${slash[3]}` : slash[3]), Number(slash[1]) - 1, Number(slash[2]))
    : /^\d{4}-\d{2}-\d{2}(?:$|[T ])/.test(text) ? parseDateSafe(text.length === 10 ? text : text.replace(" ", "T")) : null;
  if (!date || Number.isNaN(date.getTime())) return text;
  const month = date.toLocaleDateString("en-US", { month: "short" });
  return `${month} ${date.getDate()}, ${date.getFullYear()}`;
}
