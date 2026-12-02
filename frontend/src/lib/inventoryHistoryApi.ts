import { request } from "./api";

export interface InventorySource {
  status: "connected" | "stale" | "not_connected";
  last_attempt_at: string | null;
  last_success_at: string | null;
  error: string | null;
  counts: Record<string, number>;
  sheet_url: string;
  refresh_interval_seconds: number;
  can_refresh: boolean;
  refresh_in_progress: boolean;
  queued?: boolean;
  message?: string | null;
  shopify?: { status: "connected" | "stale" | "not_connected"; last_attempt_at: string | null; last_success_at: string | null; error: string | null } | null;
}

export interface InventoryEntry {
  id: string; group_id: string; source_row: number; style: string; sku: string;
  recorded_date: string | null; recorded_date_raw: string; operation: string;
  before: number | null; after: number | null; reported_diff: number | null;
  calculated_diff: number | null; mismatch: boolean;
  raw_before: string; raw_after: string; raw_reported_diff: string;
  requested_by: string; reason: string; source: string; source_url: string | null;
  store_location_raw: string; exact_applied_raw: string; exact_applied_at: string | null;
  result: string; verified_quantity_raw: string; batch_id: string;
  scope_known: boolean; issues: string[]; raw_cells: string[];
}

export type CheckDestination = "inventory_check" | "listings" | "out_of_stock";
export type CheckStatus = "open" | "in_progress" | "completed";
export interface InventoryCheck {
  id: number; style: string; group_id: string | null; event_ids: string[]; skus: string[];
  destination: CheckDestination; destination_label: string; description: string; note: string;
  status: string; assignee_id: number | null; assignee_name: string;
  created_by_name: string; updated_by_name: string; created_at: string; updated_at: string;
  origin_url: string | null; can_edit: boolean; can_complete: boolean; can_assign: boolean;
  source_snapshot: InventoryEntry[];
}
export interface InventoryGroup {
  id: string; style: string; recorded_date: string | null; recorded_date_raw: string;
  source: string; source_url: string | null; requested_by: string[]; reasons: string[];
  operations: string[]; variant_count: number; log_entry_count: number; skus: string[];
  net_diff: number | null; net_unknown_reason: string | null; mismatch_count: number;
  store_locations?: string[]; results?: string[]; batch_ids?: string[];
  issues: string[]; checks: InventoryCheck[];
}
export interface InventoryProduct {
  style: string; status: "matched" | "unmatched" | "ambiguous" | "unavailable"; message: string;
  matched_skus: string[]; unmatched_skus: string[];
  product: null | {
    store: string; product_id: string; title: string; vendor: string | null; image_url: string | null;
    options: { name: string; values: string[] }[];
    variants: { sku: string; variant_id: string; options: { name: string; value: string }[];
      current_quantity: number | null; location: string; fetched_at: string | null }[];
    links: { admin: string | null; storefront: string | null; dashboard: string | null };
    fetched_at: string | null; metadata_status: "verified" | "cached"; message?: string | null;
  };
}
export interface InventoryPage<T> { items: T[]; total: number; page: number; page_size: number }
export interface InventoryGroups extends InventoryPage<InventoryGroup> {
  summary: { styles: number; log_entries: number; latest_recorded_date: string | null };
  source: InventorySource; can_create_checks: boolean;
}
export interface InventoryWorkspace {
  style: string; selected_group: InventoryGroup | null; latest_groups: InventoryGroup[];
  recent_entries: InventoryEntry[]; variant_skus: string[]; log_entry_count: number;
  product: InventoryProduct; checks: InventoryCheck[]; source: InventorySource; can_create_checks: boolean;
}
export interface InventoryAssignees {
  items: { id: number; name: string }[];
  destinations: { key: CheckDestination; label: string }[]; can_create_checks: boolean; can_assign_checks: boolean;
}
export interface CreateInventoryCheck {
  request_id: string; style: string; group_id?: string; event_ids?: string[]; skus: string[];
  destination: CheckDestination; assignee_id: number; description: string; note: string; origin_url?: string;
}
export type UpdateInventoryCheck = Partial<Pick<CreateInventoryCheck, "assignee_id" | "description" | "note" | "destination"> & { status: CheckStatus }>;

function query(values: Record<string, string | number | undefined>) {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== "") result.set(key, String(value));
  return result.toString();
}
const base = "/inventory-history";
export const inventoryHistoryApi = {
  groups: (filters: { search?: string; recorded_from?: string; recorded_to?: string; page: number; page_size: number }, signal?: AbortSignal) =>
    request<InventoryGroups>(`${base}/groups?${query(filters)}`, { signal }),
  workspace: (style: string, group_id?: string, signal?: AbortSignal) =>
    request<InventoryWorkspace>(`${base}/styles/${encodeURIComponent(style)}?${query({ group_id })}`, { signal }),
  variants: (style: string, filters: { sku?: string; page: number; page_size: number }, signal?: AbortSignal) =>
    request<InventoryPage<InventoryEntry>>(`${base}/styles/${encodeURIComponent(style)}/variants?${query(filters)}`, { signal }),
  product: (style: string, signal?: AbortSignal) => request<InventoryProduct>(`${base}/styles/${encodeURIComponent(style)}/product`, { signal }),
  checks: (filters: { style?: string; status?: string; page: number; page_size: number }, signal?: AbortSignal) =>
    request<InventoryPage<InventoryCheck> & { can_create_checks: boolean }>(`${base}/checks?${query(filters)}`, { signal }),
  assignees: (signal?: AbortSignal) => request<InventoryAssignees>(`${base}/assignees`, { signal }),
  source: (signal?: AbortSignal) => request<InventorySource>(`${base}/source`, { signal }),
  refresh: () => request<InventorySource>(`${base}/refresh`, { method: "POST" }),
  createCheck: (payload: CreateInventoryCheck) => request<InventoryCheck>(`${base}/checks`, { method: "POST", body: JSON.stringify(payload) }),
  check: (id: number, signal?: AbortSignal) => request<InventoryCheck>(`${base}/checks/${id}`, { signal }),
  updateCheck: (id: number, payload: UpdateInventoryCheck) => request<InventoryCheck>(`${base}/checks/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
};
