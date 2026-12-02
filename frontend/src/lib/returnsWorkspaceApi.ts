import { request } from "./api";
import type { RedoRawDataRes, RedoRawItem } from "../components/returns/RedoReturnTab";
import type { ReturnDateRange } from "./returnDates";

export interface CompletionTotals {
  count: number;
  completion_count?: number;
  item_count: number;
  amount: number | null;
  currency: string | null;
  by_currency: Record<string, number>;
  unpriced_count: number;
  unknown_item_count?: number;
}
export interface CompletionPerson { name: string; returns: CompletionTotals; exchanges: CompletionTotals; total: CompletionTotals }
export interface CompletionBreakdown { returns: CompletionTotals; exchanges: CompletionTotals; total: CompletionTotals }
export interface CompletionSources { redo: CompletionBreakdown; manual: CompletionBreakdown }
export interface CompletionDay extends CompletionBreakdown { date: string; people: CompletionPerson[]; by_source: CompletionSources }
export interface ReturnSummary {
  start_date: string; end_date: string; timezone: string; today?: string; days: CompletionDay[];
  returns: CompletionTotals; exchanges: CompletionTotals; total: CompletionTotals; people: CompletionPerson[]; warnings: string[];
  by_source: CompletionSources;
}
export interface SopCompliance {
  status: string;
  level?: string;
  last_completed_day: string | null;
  days_since_completion: number | null;
  reason: string;
}
export interface ManualReturnItem extends Omit<RedoRawItem, "quantity" | "price" | "currency"> {
  quantity: number | null;
  price: number | null;
  currency: string | null;
  source_id: string;
  revision: string;
  order_url: string | null;
  order_link_reason?: string;
  owner?: string;
  store?: string;
  type: "return" | "exchange" | null;
  amount: number | null;
  resolved_at?: string | null;
  resolved_by?: string | null;
  sheet_row: number | null;
  is_resolved?: boolean;
  sheet_sync_pending?: boolean;
  source_missing?: boolean;
  overlap_review_required?: boolean;
  redo_candidates?: { return_id: string; order_number: string; status: string }[];
}
export interface ManualReturnData {
  total_items: number;
  total_orders: number;
  start_date: string | null;
  end_date: string | null;
  total_amount: number | null;
  currency: string | null;
  by_currency: Record<string, number>;
  unpriced_count: number;
  items: ManualReturnItem[];
  sheet_url: string;
  sheet_name: string;
  headers: string[];
  timezone: string;
  today: string;
  warnings: string[];
  can_resolve?: boolean;
}
export interface ResolveReturnInput {
  revision: string; work_type: "return" | "exchange"; amount: number; currency: string; quantity: number; redo_return_id?: string; separate_manual_case?: boolean;
}
export type ReturnQueueState = "active" | "resolved" | "all";
const base = "/merchandising/returns/workspace";
function query(range: ReturnDateRange, state?: ReturnQueueState): string {
  const params = new URLSearchParams();
  if (range.start) params.set("start_date", range.start);
  if (range.end) params.set("end_date", range.end);
  if (state) params.set("state", state);
  return params.toString();
}
export const returnsWorkspaceApi = {
  cases: (filters: ReturnCaseFilters, signal?: AbortSignal) => request<ReturnsDashboard>(`${base}/cases?${returnCaseQuery(filters)}`, { signal }),
  case: (id: string, signal?: AbortSignal) => request<ReturnCaseDetail>(`${base}/cases/${encodeURIComponent(id)}`, { signal }),
  assignees: (signal?: AbortSignal) => request<ReturnAssignees>(`${base}/assignees`, { signal }),
  connections: (signal?: AbortSignal) => request<ReturnConnections>(`${base}/connections`, { signal }),
  sync: () => request<{ status: string; message: string }>(`${base}/sync`, { method: "POST" }),
  assign: (id: string, input: { owner_id: number | null; owner_team: string | null }) => request<ReturnCaseDetail>(`${base}/cases/${encodeURIComponent(id)}/assignment`, { method: "POST", body: JSON.stringify(input) }),
  addNote: (id: string, input: { body: string; request_id: string }) => request<ReturnCaseDetail>(`${base}/cases/${encodeURIComponent(id)}/notes`, { method: "POST", body: JSON.stringify(input) }),
  createTask: (id: string, input: { title: string; owner_id: number | null; due_at: string | null; evidence_url?: string | null; request_id: string }) => request<ReturnCaseDetail>(`${base}/cases/${encodeURIComponent(id)}/tasks`, { method: "POST", body: JSON.stringify(input) }),
  completeTask: (id: string, taskId: string) => request<ReturnCaseDetail>(`${base}/cases/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/complete`, { method: "POST" }),
  manual: (range: ReturnDateRange, state: ReturnQueueState) => request<ManualReturnData>(`${base}/manual?${query(range, state)}`),
  redo: (range: ReturnDateRange) => request<RedoRawDataRes & { timezone: string; today: string; warnings?: string[] }>(`${base}/redo?${query(range)}`),
  resolve: (item: ManualReturnItem, input: ResolveReturnInput) => request<{ ok: boolean; warnings?: string[] }>(`${base}/manual/${encodeURIComponent(item.source_id)}/resolve`, { method: "POST", body: JSON.stringify(input) }),
  retrySync: (sourceId: string) => request<{ ok: boolean; warnings?: string[] }>(`${base}/manual/${encodeURIComponent(sourceId)}/sync`, { method: "POST" }),
  summary: (range: ReturnDateRange) => request<ReturnSummary>(`${base}/summary?${query(range)}`),
};

export function notifyReturnsUpdated() {
  window.dispatchEvent(new CustomEvent("sop_returns_updated"));
}

export type ReturnStage = "waiting_customer" | "coming_back" | "ready_inspect" | "finish_resolution" | "needs_review" | "completed" | "canceled";
export interface ReturnCaseFilters {
  q: string; store: string; source: "" | "redo" | "manual"; stage: ReturnStage | "";
  view: "all" | "attention" | "mine"; history: "open" | "completed" | "canceled" | "all";
  page: number; page_size: number;
}
export function returnCaseQuery(filters: ReturnCaseFilters): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value !== "") params.set(key, String(value));
  return params.toString();
}
export interface ReturnCurrencyTotal {
  count: number; gross_minor: number; deductions_minor: number; net_minor: number;
  gross_unknown_count?: number; deductions_unknown_count?: number;
}
export interface ReturnAggregate {
  count: number; gross_minor: number | null; deductions_minor: number | null; net_minor: number | null;
  currency: string | null; by_currency: Record<string, ReturnCurrencyTotal>;
  unknown_count: number; overdue_count: number; due_today_count: number;
}
export interface ReturnFee {
  id: string; label: string; amount_minor: number | null; currency: string | null;
  payer: "customer" | "merchant" | "unknown"; approved: boolean; source: string;
}
export interface ReturnCaseMoney {
  gross_minor: number | null; deductions_minor: number | null; net_minor: number | null; currency: string | null;
  state: "Expected" | "Verified" | "Unknown"; expected_settlement_minor: number | null;
  verified_refund_minor: number | null; pending_refund_minor: number | null;
  components: ReturnFee[]; discrepancies: string[];
}
export interface ReturnCase {
  id: string; source: string; source_return_id: string; store_id: string | null; order_id: string | null;
  sources?: string[]; store_name?: string | null; observed_at?: string | null; physical_next_action?: string;
  order_number: string; requested_at: string | null; updated_at: string; source_status: string;
  resolution_types: string[]; source_owner: string | null; owner_id: number | null; owner_name: string | null;
  owner_team: string | null; identity_verified: boolean; open_task_count: number; money: ReturnCaseMoney;
  stage: ReturnStage; stage_label: string; next_action: string; due_at: string | null; physical_due_at: string | null;
  deadline_basis: string; overdue: boolean; due_today: boolean; overdue_days: number;
  overdue_reason: string | null; review_reasons: string[];
}
export interface ReturnsDashboard {
  items: ReturnCase[]; total: number; page: number; page_size: number; summary: ReturnAggregate;
  stages: (ReturnAggregate & { key: ReturnStage; label: string })[]; needs_review: ReturnAggregate;
  subtotal: ReturnAggregate; timezone: string; warnings: string[]; stores: string[];
  store_labels?: Record<string, string>;
}
export interface ReturnItem {
  id: string; source_item_id?: string; line_item_id?: string; sku?: string; description?: string;
  quantity: number | null; reason?: string; resolution_type?: string; paid_minor: number | null; currency: string | null;
}
export interface ReturnShipment {
  id: string; kind: "original" | "replacement"; carrier?: string; tracking_number?: string; tracking_url?: string | null;
  status?: string; accepted_at?: string | null; delivered_at?: string | null; shipped_at?: string | null;
  order_id?: string; deadline_at?: string | null; source: string;
}
export interface ReturnOutcome {
  id: string; type: string; expected_minor: number | null; verified_minor: number | null;
  currency: string | null; status: string; verified: boolean; source: string;
  source_id?: string; occurred_at?: string | null; url?: string | null;
}
export interface ReturnNote { id: string; body: string; author_name?: string; created_at?: string | null; source: string }
export interface ReturnTask {
  id: string; title: string; owner_id: number | null; owner_name: string | null; due_at: string | null;
  status: "open" | "completed"; created_at: string; completed_at: string | null;
  evidence_url: string | null; overdue: boolean; kind?: "system_review" | "user";
}
export interface ReturnLink { source: string; label: string; url: string | null; status: "linked" | "missing"; message?: string }
export interface ReturnCaseDetail extends ReturnCase {
  items: ReturnItem[]; shipments: ReturnShipment[]; outcomes: ReturnOutcome[]; notes: ReturnNote[]; tasks: ReturnTask[];
  activity: { id: string; kind: string; body: string; actor_name?: string; created_at: string }[];
  links: ReturnLink[]; milestones: Record<string, string | null>; deadlines: Record<string, string | null>;
  original_obligation: string;
  observed_at?: string | null;
  closure_basis?: "verified_at" | null;
  customer_response_required?: boolean;
  tickets?: { id: string | number; status: number | string; updated_at?: string | null; conversations: { id: string | number; body_text: string; created_at?: string | null; incoming: boolean; private: boolean; user_id?: number | null }[] }[];
}
export interface ReturnAssignees { users: { id: number; name: string; team: string | null }[]; teams: string[]; current_user_id: number }
export interface ReturnConnection {
  source: string; name: string; status: string; last_successful_fetch: string | null; last_attempt_at?: string | null; message: string;
}
export interface ReturnConnections { connections: ReturnConnection[]; warnings: string[] }
