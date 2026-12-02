import { request } from "../../../lib/api";

export const ORDER_QUEUES = ["Pickups", "Pick List", "RF Hold Orders", "RISKEY"] as const;
export const WORK_STATUSES = ["Open", "Pending", "In progress", "Complete"] as const;
export const ORDER_REFRESH_INTERVAL_MS = 60_000;
export type WorkStatus = string;

export interface OrderWork {
  status: WorkStatus;
  assignee_id: number | null;
  notes: string;
  version: number;
  updated_at: string | null;
  source_status_snapshot: string;
}

export interface OrderRecord {
  key: string;
  queue: string;
  group: string;
  order_number: string;
  sku: string;
  source_status: string;
  source_url: string;
  source_version: string;
  source_fields: Record<string, string>;
  date: string | null;
  date_field?: string | null;
  vendors: string[];
  stores: string[];
  editable_fields?: string[];
  identity_warning?: string | null;
  identity_review_required?: boolean;
  held_work?: Pick<OrderWork, "status" | "assignee_id" | "notes" | "updated_at"> | null;
  last_synced_updated: string | null;
  work: OrderWork;
  conflict: boolean;
}

export interface OrderQueue {
  name: string;
  fields: string[];
  fields_by_group?: Record<string, string[]>;
  dropdown_options?: Record<string, string[]>;
  groups: string[];
  rows: OrderRecord[];
  pending_count: number;
}

export type OrderColumnUiType = "dropdown" | "text" | "boolean" | "emoji" | "color" | "date" | "url";

export interface OrderColumnMetadata {
  name: string;
  type: string;
  ui_type: OrderColumnUiType;
  options: string[];
  source_key: string;
}

export interface OrderSyncHistoryEntry {
  id: number;
  started_at: string;
  completed_at: string;
  duration_ms: number | null;
  status: "success" | "failed";
  row_count: number | null;
  error_message: string | null;
}

export interface OrderDashboard {
  page: { id: string; title: string; sheet_url: string };
  queues: OrderQueue[];
  users: Array<{ id: number; name: string }>;
  work_status_options: string[];
  custom_work_status_options: string[];
  vendor_options: string[];
  store_options: string[];
  order_lookup_pending?: boolean;
  column_metadata: Record<string, OrderColumnMetadata>;
  last_successful_refresh: string | null;
  sync_history: OrderSyncHistoryEntry[];
  warning: string | null;
  initial_sync_pending?: boolean;
  can_edit: boolean;
}

export interface OrderPreview {
  sheet_url: string;
  spreadsheet_id: string;
  queues: Array<{ name: string; count: number; fields: string[]; groups: string[] }>;
}

export type OrderPageCreation =
  | { status: "ready"; id: string; title: string; initial_sync_pending: false }
  | { status: "creating"; job_id: string };

export type OrderPageCreationStatus =
  | { status: "creating"; page_id: null; error: null }
  | { status: "ready"; page_id: string; error: null }
  | { status: "failed"; page_id: null; error: string };

export interface SaveOrderWork {
  status: WorkStatus;
  assignee_id: number | null;
  notes: string;
  expected_version: number;
  expected_source_version: string;
  acknowledge_source_change?: boolean;
}

const base = "/order-management";
const pagePath = (id: string) => `${base}/pages/${encodeURIComponent(id)}`;
const body = (method: string, payload: unknown) => ({ method, body: JSON.stringify(payload) });

export const orderManagementApi = {
  preview: (sheet_url: string) => request<OrderPreview>(`${base}/preview`, body("POST", { sheet_url })),
  create: (title: string, sheet_url: string, template_type = "order", settings: { tools_config?: Record<string, boolean>; workspace_config?: Record<string, unknown> } = {}) => request<OrderPageCreation>(`${base}/pages`, body("POST", { title, sheet_url, template_type, ...settings })),
  creationStatus: (jobId: string) => request<OrderPageCreationStatus>(`${base}/creation-jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" }),
  // Do not reuse a pre-mutation in-flight response when reopening/refetching.
  get: (id: string, refresh = false) => request<OrderDashboard>(`${pagePath(id)}?refresh=${refresh}`, { cache: "no-store" }),
  connect: (id: string, sheet_url: string, expected_sheet_url: string) => request<OrderDashboard>(`${pagePath(id)}/connection`, body("PUT", { sheet_url, expected_sheet_url })),
  saveWork: (id: string, key: string, payload: SaveOrderWork) => request<OrderDashboard>(`${pagePath(id)}/work/${encodeURIComponent(key)}`, body("PUT", payload)),
  deleteWorkStatus: (id: string, status: string) => request<OrderDashboard>(`${pagePath(id)}/work-statuses`, body("DELETE", { status })),
  updateRow: (id: string, key: string, payload: { expected_source_version: string; changes: Record<string, string> }) => request<OrderDashboard>(`${pagePath(id)}/rows/${encodeURIComponent(key)}`, body("PATCH", payload)),
  addRow: (id: string, payload: { queue: string; group: string; values: Record<string, string>; expected_sheet_url: string }) => request<OrderDashboard>(`${pagePath(id)}/rows`, body("POST", payload)),
  addColumn: (id: string, payload: { queue: string; group: string; name: string; column_type?: "dropdown" | "text" | "boolean" | "emoji" | "color" | "date" | "url"; options?: string[]; initial_value?: string; expected_sheet_url: string }) => request<OrderDashboard>(`${pagePath(id)}/columns`, body("POST", payload)),
};
