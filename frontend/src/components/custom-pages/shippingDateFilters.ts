import { toLocalDateOnly } from "../../lib/dates";

/** Last N calendar dates including today, in the viewer's local timezone. */
export function shippingDateRange(days: number, now = new Date()) {
  if (days <= 0) return { startDate: "", endDate: "" };
  const start = new Date(now);
  start.setDate(start.getDate() - (days - 1));
  const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { startDate: local(start), endDate: local(now) };
}

export function shippingDateMatches(createdAt: string, startDate: string, endDate: string) {
  if (!startDate && !endDate) return true;
  const date = toLocalDateOnly(createdAt);
  return Boolean(date && (!startDate || date >= startDate) && (!endDate || date <= endDate));
}
