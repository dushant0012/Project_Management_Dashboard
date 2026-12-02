import type { IdentityRow } from "./customerDirectory.ts";

export type CustomerSortKey = "total_spend_365d" | "frequency" | "last_order_date" | "first_order_date" | "registered_at" | "last_reach_out_at" | "shopify_revenue_generated";
export type SortDir = "asc" | "desc";
export type CustomerSort = { key: CustomerSortKey; dir: SortDir } | null;

const SORT_KEYS: readonly CustomerSortKey[] = ["total_spend_365d", "frequency", "last_order_date", "first_order_date", "registered_at", "last_reach_out_at", "shopify_revenue_generated"];
const DATE_KEYS = new Set<CustomerSortKey>(["last_order_date", "first_order_date", "registered_at", "last_reach_out_at"]);
const NUMERIC = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(z|[+-]\d{2}:?\d{2})?)?$/i;

interface OverviewCustomer extends IdentityRow {
  [key: string]: any;
}

export function normalizeCustomerSort(value: unknown): CustomerSort {
  if (!value || typeof value !== "object") return null;
  const { key, dir } = value as Record<string, unknown>;
  return SORT_KEYS.includes(key as CustomerSortKey) && (dir === "asc" || dir === "desc")
    ? { key: key as CustomerSortKey, dir } : null;
}

export function nextCustomerSort(previous: unknown, key: CustomerSortKey): CustomerSort {
  const sort = normalizeCustomerSort(previous);
  if (sort?.key !== key) return { key, dir: "desc" };
  return sort.dir === "desc" ? { key, dir: "asc" } : null;
}

export function finiteCustomerNumber(value: unknown): number | null {
  if (typeof value === "string") {
    const text = value.trim();
    if (!NUMERIC.test(text)) return null;
    value = Number(text);
  }
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function customerDateMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = ISO_DATE.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > days[m - 1]) return null;
  if (Number(hour || 0) > 23 || Number(minute || 0) > 59 || Number(second || 0) > 59) return null;
  if (zone && zone.toLowerCase() !== "z") {
    const offset = zone.slice(1).replace(":", "");
    if (Number(offset.slice(0, 2)) > 23 || Number(offset.slice(2)) > 59) return null;
  }
  const stamp = `${year}-${month}-${day}T${hour || "00"}:${minute || "00"}:${second || "00"}.${(fraction || "").padEnd(3, "0").slice(0, 3)}${zone?.toUpperCase() || "Z"}`;
  const parsed = Date.parse(stamp);
  return Number.isFinite(parsed) ? parsed : null;
}

export function dateMs(value: unknown): number {
  return customerDateMs(value) ?? 0;
}

const nameKey = (value: unknown) => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
const emailKey = (value: unknown) => String(value || "").trim().toLowerCase();
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const compareIds = (a: OverviewCustomer, b: OverviewCustomer) =>
  (finiteCustomerNumber(a.id) ?? Number.MAX_SAFE_INTEGER) - (finiteCustomerNumber(b.id) ?? Number.MAX_SAFE_INTEGER);

export function compareCustomers(a: OverviewCustomer, b: OverviewCustomer, sort: Exclude<CustomerSort, null>): number {
  const value = DATE_KEYS.has(sort.key) ? customerDateMs : finiteCustomerNumber;
  const av = value(a[sort.key]), bv = value(b[sort.key]);
  if (av === null && bv !== null) return 1;
  if (bv === null && av !== null) return -1;
  if (av !== null && bv !== null && av !== bv) return sort.dir === "desc" ? bv - av : av - bv;
  return compareText(nameKey(a.customer_name), nameKey(b.customer_name))
    || compareText(emailKey(a.customer_email), emailKey(b.customer_email))
    || compareIds(a, b);
}

export function sortCustomers<T extends OverviewCustomer>(rows: readonly T[], sort: CustomerSort): T[] {
  return sort ? [...rows].sort((a, b) => compareCustomers(a, b, sort)) : [...rows];
}

function normalizedDate(value: unknown): string | null {
  const stamp = customerDateMs(value);
  return stamp === null ? null : new Date(stamp).toISOString();
}

export function groupOverviewCustomers<T extends OverviewCustomer>(customers: readonly T[]): T[] {
  // A row represents one store account, including responses tagged by an older server.
  return customers.map(customer => ({
    ...customer,
    total_spend_365d: finiteCustomerNumber(customer.total_spend_365d),
    frequency: finiteCustomerNumber(customer.frequency),
    shopify_revenue_generated: finiteCustomerNumber(customer.shopify_revenue_generated),
    last_order_date: normalizedDate(customer.last_order_date),
    first_order_date: normalizedDate(customer.first_order_date),
    registered_at: normalizedDate(customer.registered_at),
    last_reach_out_at: normalizedDate(customer.last_reach_out_at),
  }));
}
