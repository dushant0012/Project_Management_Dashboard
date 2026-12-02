import { request } from "./api";

export type MarketplaceView = "all" | "orders" | "inventory" | "today" | "health_unknown" | "finance";
export type MarketplaceWorkStatus = "open" | "in_progress" | "awaiting_verification" | "verified";
export interface MarketplaceCheck {
  status: "healthy" | "warning" | "failed" | "unknown";
  label: string; count?: number | null; checked_at?: string | null; expires_at?: string | null; complete: boolean;
  checked?: number | null; eligible?: number | null; matched?: number | null; unmapped?: number | null;
}
export interface MarketplaceChannel {
  id: string; name: string; account_id: string; currency: string; route: string;
  shipping: MarketplaceCheck; inventory: MarketplaceCheck; health: MarketplaceCheck;
  sales: { currency: string; net_sales_minor: number | null }[];
  orders_count: number | null; next_action: string;
}
export interface MarketplaceConnection {
  id: string; name: string; status: string; message: string;
  last_attempt_at: string | null; last_success_at: string | null; checked_at?: string | null; expires_at?: string | null;
  coverage_complete: boolean; records_count: number | null; calls: number; used_in: string[];
}
export interface MarketplaceFinanceRow {
  channel?: string; currency: string; net_sales_minor: number | null; previous_net_sales_minor: number | null;
  change_percent: number | null; contribution_minor: number | null; orders_count: number | null;
  cost_complete_orders: number | null; cost_scope_orders?: number | null; excluded_sales_minor: number | null;
  coverage_complete?: boolean;
}
export interface MarketplaceFinance {
  period: { start: string; end: string; previous_start: string; previous_end: string; timezone: string };
  by_currency: MarketplaceFinanceRow[]; channels: MarketplaceFinanceRow[];
  next_payout: { channel: string; currency: string; amount_minor: number; due_at: string; status: string } | null;
  catalog_open: number | null; verified_products: number | null; requested_products: number | null;
  coverage_complete: boolean; coverage_note: string;
}
export interface MarketplaceWork {
  id: string; channel: string; account_id: string; kind: string; title: string; scope: string;
  expected: string; observed: string; next_action: string; owner_id: number | null; owner_name: string | null;
  due_at: string | null; due_basis: string; status: MarketplaceWorkStatus; revision: number;
  severity: string; overdue: boolean; due_today: boolean; amount_minor: number | null; currency: string | null;
  source_links: { label?: string; source?: string; url: string }[];
  checked_at: string | null; verification: string | null;
}
export interface MarketplaceEvidence {
  id: string; source_ref: string; source?: string; observed_at: string; checked_at?: string;
  expected: string; observed: string; result: string; coverage_complete: boolean;
  manual?: boolean; reviewed_by?: number | null; expires_at?: string | null;
}
export interface MarketplaceWorkDetail extends MarketplaceWork {
  route: string;
  notes: { id: string; body: string; author_name?: string; created_at: string }[];
  tasks: { id: string; title: string; status: string; due_at: string | null; owner_id: number | null; owner_name?: string | null }[];
  history: { id: string; action?: string; kind?: string; body?: string; actor_name?: string; created_at: string }[];
  evidence: MarketplaceEvidence[];
}
export interface MarketplaceOverview {
  channels: MarketplaceChannel[];
  summary: { overdue_shipments: number | null; known_overdue_shipments: number; inventory_mismatches: number | null;
    known_inventory_mismatches: number; actions_due_today: number; account_health_unknown: number;
    overdue_actions: number; unknown_deadlines: number; upcoming_actions?: number };
  work: { rows: MarketplaceWork[]; total: number; page: number; page_size: number };
  finance: MarketplaceFinance; channel_sales_period?: MarketplaceFinance["period"]; connections: MarketplaceConnection[]; assignees: { id: number; name: string }[]; can_verify: boolean;
}
export interface MarketplaceQuery {
  channel?: string; q?: string; view?: MarketplaceView; start?: string; end?: string; page?: number; page_size?: number;
}
export interface MarketplaceWorkPatch {
  revision: number; owner_id?: number | null; next_action?: string; due_at?: string | null;
  status?: Exclude<MarketplaceWorkStatus, "verified">;
}
const base = "/sop-marketplaces";
const workPath = (id: string) => `${base}/work/${encodeURIComponent(id)}`;
function queryString(query: MarketplaceQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== "" && value != null) params.set(key, String(value));
  return params.toString();
}
export const marketplaceWorkspaceApi = {
  overview: (query: MarketplaceQuery, signal?: AbortSignal) => request<MarketplaceOverview>(`${base}/overview?${queryString(query)}`, { signal }),
  connections: (signal?: AbortSignal) => request<{ connections: MarketplaceConnection[] }>(`${base}/connections`, { signal }),
  sync: () => request<{ status: string }>(`${base}/sync`, { method: "POST" }),
  work: (id: string, signal?: AbortSignal) => request<MarketplaceWorkDetail>(workPath(id), { signal }),
  patch: (id: string, body: MarketplaceWorkPatch) => request<MarketplaceWorkDetail>(workPath(id), { method: "PATCH", body: JSON.stringify(body) }),
  note: (id: string, body: { revision: number; body: string; request_id: string }) => request<MarketplaceWorkDetail>(`${workPath(id)}/notes`, { method: "POST", body: JSON.stringify(body) }),
  task: (id: string, body: { revision: number; title: string; due_at: string | null; owner_id: number | null; request_id: string }) => request<MarketplaceWorkDetail>(`${workPath(id)}/tasks`, { method: "POST", body: JSON.stringify(body) }),
  taskStatus: (id: string, taskId: string, revision: number, status: string) => request<MarketplaceWorkDetail>(`${workPath(id)}/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body: JSON.stringify({ revision, status }) }),
  evidence: (id: string, body: { revision: number; source_url: string; observed_at: string; expected: string; observed: string; result: string; coverage_complete: boolean; request_id: string }) => request<MarketplaceWorkDetail>(`${workPath(id)}/evidence`, { method: "POST", body: JSON.stringify(body) }),
  verify: (id: string, revision: number, evidenceId: string) => request<MarketplaceWorkDetail>(`${workPath(id)}/verify`, { method: "POST", body: JSON.stringify({ revision, evidence_id: evidenceId }) }),
};
