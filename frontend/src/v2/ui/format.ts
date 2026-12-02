import type { FieldType, FieldValue } from "../types";

const number = new Intl.NumberFormat("en-US");
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const moneyShort = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });

/** How every v2 page writes a value. Empty values are an en dash, never "0" or "NaN". */
export function formatValue(type: FieldType, value: FieldValue, opts: { compact?: boolean } = {}): string {
  if (value === null || value === undefined || value === "") return "–";
  switch (type) {
    case "number":
      return typeof value === "number" ? number.format(value) : String(value);
    case "percent":
      return typeof value === "number" ? `${value.toFixed(value >= 10 ? 1 : 2)}%` : String(value);
    case "currency":
      if (typeof value !== "number") return String(value);
      return opts.compact && Math.abs(value) >= 10_000 ? moneyShort.format(value) : money.format(value);
    case "date":
      return formatDate(String(value));
    default:
      return String(value);
  }
}

export function formatDate(iso: string, withYear = false): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso.replace(" ", "T") + (iso.includes("Z") ? "" : "Z"));
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) });
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso.replace(" ", "T") + (iso.includes("Z") || iso.includes("+") ? "" : "Z"));
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function isNumeric(type: FieldType): boolean {
  return type === "number" || type === "percent" || type === "currency";
}

/** Sort helper: empty values always go last, whatever the direction. */
export function compareValues(a: FieldValue, b: FieldValue): number {
  const ae = a === null || a === undefined || a === "";
  const be = b === null || b === undefined || b === "";
  if (ae || be) return ae === be ? 0 : ae ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}
