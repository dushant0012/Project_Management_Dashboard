import type { OrderRecord } from "./orderManagementApi";

export type OrderFilters = {
  view: "pending" | "completed" | "all";
  search: string;
  order: string;
  vendor: string;
  store: string;
  status: string;
  group: string;
  assignee: string;
  dateMode: "all" | "missing" | "range";
  from: string;
  to: string;
};

export const EMPTY_ORDER_FILTERS: OrderFilters = {
  view: "all", search: "", order: "", vendor: "", store: "", status: "", group: "", assignee: "",
  dateMode: "all", from: "", to: "",
};

export function filterOrderRows(rows: OrderRecord[], filters: OrderFilters): OrderRecord[] {
  const search = filters.search.trim().toLocaleLowerCase();
  const order = filters.order.trim().replace(/^#/, "").toLocaleLowerCase();
  const vendor = filters.vendor.toLocaleLowerCase();
  const store = filters.store.toLocaleLowerCase();
  return rows.filter(row => {
    if (filters.view === "pending" && row.work.status === "Complete") return false;
    if (filters.view === "completed" && row.work.status !== "Complete") return false;
    if (filters.status && row.work.status !== filters.status) return false;
    if (filters.group && row.group !== filters.group) return false;
    if (order && !row.order_number.toLocaleLowerCase().includes(order)) return false;
    if (vendor && !(row.vendors || []).some(value => value.toLocaleLowerCase() === vendor)) return false;
    if (store && !(row.stores || []).some(value => value.toLocaleLowerCase() === store)) return false;
    if (filters.assignee === "unassigned" && row.work.assignee_id !== null) return false;
    if (filters.assignee && filters.assignee !== "unassigned" && String(row.work.assignee_id) !== filters.assignee) return false;
    if (filters.dateMode === "missing" && row.date) return false;
    if (filters.dateMode === "range") {
      if (!row.date) return false;
      if (filters.from && row.date < filters.from) return false;
      if (filters.to && row.date > filters.to) return false;
    }
    return !search || [row.order_number, row.sku, ...(row.vendors || []), ...(row.stores || []), ...Object.values(row.source_fields)]
      .some(value => String(value).toLocaleLowerCase().includes(search));
  });
}

export function safeSheetLink(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "docs.google.com" && /^\/spreadsheets\/d\/[\w-]+(?:\/|$)/.test(url.pathname) ? url.href : null;
  } catch { return null; }
}

export function errorMessage(error: unknown, fallback = "The request failed. Please try again."): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function formatOrderTimestamp(value: string | null | undefined): string {
  if (!value) return "Not yet refreshed";
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function locationFor(row: OrderRecord): string {
  return [row.source_fields.Location || row.source_fields.Rack || row.source_fields.Warehouse]
    .filter(Boolean).join(" / ");
}

export function vendorsFor(row: OrderRecord): string {
  return (row.vendors || []).join(", ") || row.source_fields.Vendor || row.source_fields.Supplier || "";
}

export function storesFor(row: OrderRecord): string {
  return (row.stores || []).join(", ") || row.source_fields.Store || "";
}

export function sourceSummary(row: OrderRecord): string {
  const fields = row.source_fields;
  const noteKeys = Object.keys(fields).filter(key => /flagged|warning|notes|follow|email|call|agreement/i.test(key));
  return noteKeys.map(key => fields[key]).filter(Boolean).join("; ");
}
