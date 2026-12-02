import { request } from "./api";
import type { OosCase } from "./oosWorkspaceApi";

export type InventoryStage = "Flagged" | "Assigned" | "Checked" | "Corrected" | "Verified";
export const inventoryStages: InventoryStage[] = ["Flagged", "Assigned", "Checked", "Corrected", "Verified"];
export interface InventoryIdentity {
  id: string; style: string; sku: string; brand: string; store_name: string; product_id: string;
  variant_id: string; title: string; option1: string; option2: string; option3: string; image_url: string | null;
}
export interface InventoryItem extends InventoryIdentity {
  size: string; color: string; route: "warehouse" | "vendor"; state: string; canonical_id: string;
  available: number | null; on_hand: number | null; committed: number | null; incoming: number | null; unavailable: number | null;
  vendor_quantity: number | null; stale: boolean; stock_updated_at: string | null; updated_at?: string | null;
  mapping: { canonical_id: string; evidence: string } | null;
  vendor_report: { quantity: number; reference: string; confirmed_at: string; expected_at: string | null } | null;
  levels: { location_id: string; available: number; source_kind: string; updated_at: string }[];
}
export interface InventoryIssue {
  id: string; item_id: string; kind: string; title: string; status: InventoryStage; owner_id: number | null;
  next_action: string; evidence: string; checked_quantity: number | null; due_at?: string | null; version: number; created_at: string; updated_at: string;
  item?: InventoryIdentity;
}
export interface InventoryReceipt {
  id?: string; item_id: string; kind: "incoming" | "return"; reference: string; version: number;
  expected: number; received: number; inspected: number; ready: number; damaged: number; item?: InventoryIdentity;
  source_key?: string; source_revision?: string;
}
export interface InventoryReceivingRow extends Omit<InventoryReceipt, "expected" | "received" | "inspected" | "ready" | "damaged"> {
  row_key: string; source: string; source_status: string; store: string; sku: string; description?: string;
  expected: number | null; received: number | null; inspected: number | null; ready: number | null; damaged: number | null;
  warning: string | null; can_receive: boolean; pending: boolean; updated_at?: string; return_case_id?: string;
}
export interface InventoryReceivingData {
  items: InventoryReceivingRow[]; total: number; page: number; page_size: number; can_edit: boolean; can_edit_returns: boolean; warnings: string[];
  transfer_health: { store: string; last_success: string | null; last_attempt: string | null; error: string | null }[];
  return_health?: { source: string; status: string; last_successful_fetch: string | null }[];
}
export interface InventoryDetail extends InventoryItem {
  can_approve_corrections?: boolean;
  corrections?: {id: string; status: string; created_at: string; error: string | null; proposal: {location_id: string; expected: number; quantity: number; evidence: string}}[];
  reorder_rule?: {minimum: number; target: number; version: number} | null;
  reorder_suggestion?: number | null;
  related_orders: OosCase[]; orders_warning: string | null;
  aliases: { item_id: string; evidence: string }[]; issues: InventoryIssue[]; receipts: InventoryReceipt[];
  activity: { id: number; actor_id: number; action: string; body: string; created_at: string }[];
  history: { id: string; recorded_date: string; operation: string; before: number | null; after: number | null; reason: string; scope_warning?: string | null }[];
}
export interface InventoryRules {
  primary_store: string;
  warehouse_brands: string[]; vendor_prefix: string; freshness_hours: number;
  locations: { store: string; location_id: string; kind: "warehouse" | "vendor" | "unconfirmed" }[];
  option_positions: { store: string; product_id?: string; size: number | null; color: number | null }[];
}
export interface InventorySettings { rules: InventoryRules; version: number }
export interface InventoryVendor {
  vendor: string; frequency_days: number | null; frequency_source?: "vendor" | "default"; last_success: string | null; last_received: string | null;
  failed_files: number; pending_files: number; open_batches: number; overdue: boolean; status: string; settings_version: number;
}
export interface InventorySummary { open_issues: number; overdue_vendors: number | null; pending_receipts: number; resolved_issues: number; vendor_count?: number; vendors_needing_setup?: number; vendor_update_days?: number; incoming_receipts?: number; return_receipts?: number; receiving_mapping_review?: number }
export interface InventoryAvailability {
  items: InventoryItem[]; total: number; page: number; page_size: number; brands: string[]; stores: string[];
  warning: string | null; checked_at: string; option_mapping_missing: boolean; can_edit: boolean;
  stock_sync?: { interval_hours: number; stores: { store: string; status: string; last_success: string | null; levels_synced?: number; error?: string | null }[] };
}
export interface InventoryFilters { q: string; brand: string; store: string; size: string; color: string; route: string; state?: string; start?: string; end?: string; page: number; sort_by?: "" | "available" | "on_hand" | "committed"; sort_order?: "asc" | "desc" }
const base = (pageId: string) => `/inventory-workspace/${encodeURIComponent(pageId)}`;
const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });
export const inventoryApi = {
  tableContent: (id: string, table: string, row_ids: string[], signal?: AbortSignal) => request<{items: Record<string, Record<string, string>>}>(`${base(id)}/table-content`, {...json("POST", {table,row_ids}),signal}),
  identitySearch: (id: string, store: string, q: string, signal?: AbortSignal) => request<{items: {id: string; sku: string; style: string; variant_id: string; size: string; color: string}[]; total: number}>(`${base(id)}/identity-search?${new URLSearchParams({store,q})}`,{signal}),
  receivingMapping: (id: string, body: {source_key: string; source_revision: string; item_id: string; evidence: string}) => request(`${base(id)}/receiving/mapping`,json("PUT",body)),
  proposeCorrection: (id: string, item: string, body: {location_id: string; quantity: number; evidence: string}) => request(`${base(id)}/items/${item}/corrections`, json("POST",body)),
  approveCorrection: (id: string, proposal: string) => request(`${base(id)}/corrections/${proposal}/approve`, {method: "POST"}),
  verifyCorrection: (id: string, proposal: string) => request(`${base(id)}/corrections/${proposal}/verify`, {method: "POST"}),
  rejectCorrection: (id: string, proposal: string, body: string) => request(`${base(id)}/corrections/${proposal}/reject`,json("POST",{body})),
  reorder: (id: string, item: string, body: {minimum: number; target: number; version: number}) => request(`${base(id)}/items/${item}/reorder`,json("PUT",body)),
  availability: (id: string, filters: InventoryFilters, signal?: AbortSignal, refresh = false) => request<InventoryAvailability>(`${base(id)}/availability?${new URLSearchParams({ ...Object.fromEntries(Object.entries(filters).map(([k,v]) => [k, String(v)])), refresh: String(refresh) })}`, { signal }),
  summary: (id: string, signal?: AbortSignal) => request<InventorySummary>(`${base(id)}/summary`, { signal }),
  settings: (id: string) => request<InventorySettings>(`${base(id)}/settings`),
  saveSettings: (id: string, body: InventorySettings) => request<InventorySettings>(`${base(id)}/settings`, json("PUT", body)),
  detail: (id: string, item: string, signal?: AbortSignal) => request<InventoryDetail>(`${base(id)}/items/${item}`, { signal }),
  refreshStock: (id: string, item: string, signal?: AbortSignal) => request<{ checked_at: string }>(`${base(id)}/items/${item}/refresh-stock`, { method: "POST", signal }),
  note: (id: string, item: string, body: string) => request(`${base(id)}/items/${item}/notes`, json("POST", { body })),
  mapping: (id: string, item: string, canonical_id: string, evidence: string) => request(`${base(id)}/items/${item}/mapping`, json("PUT", { canonical_id, evidence })),
  vendorReport: (id: string, item: string, body: { quantity: number; reference: string; confirmed_at: string; expected_at: string | null }) => request(`${base(id)}/items/${item}/vendor-report`, json("PUT", body)),
  issues: (id: string, q: string, status: string, start: string, end: string, page: number, signal?: AbortSignal, store = "") => request<{ items: InventoryIssue[]; total: number; stores?: string[] }>(`${base(id)}/issues?${new URLSearchParams({ q, status, page: String(page), ...(store ? { store } : {}), ...(start ? { start } : {}), ...(end ? { end } : {}) })}`, { signal }),
  flag: (id: string, item_id: string, kind: string, title: string) => request<{ id: string }>(`${base(id)}/issues`, json("POST", { item_id, kind, title })),
  saveIssue: (id: string, issue: InventoryIssue) => request(`${base(id)}/issues/${issue.id}`, json("PUT", { version: issue.version, status: issue.status, owner_id: issue.owner_id, next_action: issue.next_action, evidence: issue.evidence, checked_quantity: issue.checked_quantity, due_at: issue.due_at || null })),
  assignees: (id: string) => request<{ users: { id: number; name: string }[] }>(`${base(id)}/assignees`),
  vendors: (id: string, signal?: AbortSignal) => request<{ items: InventoryVendor[]; warnings?: string[]; pipeline?: {id: number; status: string; error: string | null} | null }>(`${base(id)}/vendors`, { signal }),
  scanChecks: (id: string) => request<{status: string}>(`${base(id)}/checks/scan`, {method: "POST"}),
  report: (id: string, start = "", end = "") => request<{open: number; unassigned: number; resolved: number; in_progress: number; status_counts: Record<InventoryStage, number>; oldest_open_days: number; age_bands: Record<string, number>}>(`${base(id)}/report?${new URLSearchParams({...start ? {start} : {}, ...end ? {end} : {}})}`),
  sharedCandidates: (id: string) => request<{items: {item_id: string; style: string; sku: string; size: string; color: string; canonical_id: string | null; reason: string}[]}>(`${base(id)}/shared-candidates`),
  syncVendors: (id: string) => request<{id: number; status: string}>(`${base(id)}/vendors/sync`, { method: "POST" }),
  vendorFrequency: (id: string, vendor: string, days: number | null, version: number) => request(`${base(id)}/vendors/${encodeURIComponent(vendor)}/frequency`, json("PUT", { days, version })),
  receiving: (id: string, signal?: AbortSignal, filters: Record<string, string> = {}) => request<InventoryReceivingData>(`${base(id)}/receiving?${new URLSearchParams(filters)}`, { signal }),
  syncReceiving: (id: string) => request<{ status: string }>(`${base(id)}/receiving/sync`, { method: "POST" }),
  receive: (id: string, receipt: InventoryReceipt) => request(`${base(id)}/receiving`, json("POST", Object.fromEntries(Object.entries(receipt).filter(([key]) => ["id", "item_id", "kind", "reference", "version", "expected", "received", "inspected", "ready", "damaged", "source_key", "source_revision"].includes(key))))),
  orders: (id: string, q: string, page: number, signal?: AbortSignal, status = "all", start = "", end = "", store = "", pageSize = 25) => request<{ cases: OosCase[]; total: number; stores?: string[]; confirmed_blocked?: number | null; verified_order_cases?: number; warning: string | null }>(`${base(id)}/orders?${new URLSearchParams({ q, page: String(page), page_size: String(pageSize), status, ...(store ? {store} : {}), ...(start ? {start} : {}), ...(end ? {end} : {}) })}`, { signal }),
};
