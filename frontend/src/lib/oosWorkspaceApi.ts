import { request } from "./api";
import type { SourceDiagnostic } from "../components/operations/workspacePresentation";

export interface OosLink { label: string; url: string; source?: string }
export interface OosResolutionCheck {
  key: "choice_quantity" | "stock" | "order_outcome" | "fulfillment";
  title: string; status: "verified" | "needs_review" | "not_verified" | "not_required"; detail: string;
}
export interface OosInvestigationSummary {
  id: string; vendor_key: string; vendor_name: string; issue_scope: string; reason: string; status: string;
  owner_id: number | null; owner_name: string | null; next_action: string | null; due_at: string | null;
  created_at: string; updated_at: string; linked_case_count: number;
}
export interface OosCohort {
  start: string; end: string; previous_start: string; previous_end: string; label: string; coverage: string;
}
export interface OosLine {
  id: string; sku: string; style?: string | null; color?: string | null; size?: string | null;
  vendor_key: string | null; vendor_name: string | null; ordered_quantity: number | null;
  affected_quantity: number | null; resolved_quantity: number; unit_net: string | null;
  currency: string | null; identity_verified: boolean;
}
export interface OosCase {
  inventory_status?: string;
  shipping_context?: {statuses: string[]; issues: string[]; checked_at: string; source: string} | null;
  has_live_shipping_evidence?: boolean;
  id: string; version: number; order_number: string; channel: string; business: string; store: string | null;
  customer_name: string | null; customer_key: string | null; stage: string; stage_label: string; next_action: string;
  owner_id: number | null; owner_name: string | null; due_at: string | null; overdue: boolean; overdue_hours: number;
  flags: string[]; blockers: string[]; affected_value_by_currency: Record<string, number>; unpriced_lines: number;
  first_contact_at: string | null; first_contact_age_hours: number | null; lines: OosLine[];
  source_updated_at: string | null; source_links: OosLink[]; investigation_id: string | null; open_task_count: number;
  investigations: OosInvestigationSummary[]; resolution_checks: OosResolutionCheck[];
  resolution_summary: { status: "verified" | "needs_review" | "not_verified"; detail: string };
}
export interface OosNote { id: string; body: string; author_name?: string; actor_name?: string; created_at: string }
export interface OosTask { id: string; title: string; owner_id: number | null; owner_name?: string | null; due_at: string | null; completed?: boolean; completed_at?: string | null; status?: string }
export interface OosActivity { id: string; body?: string; action?: string; actor_name?: string; created_at: string }
export interface OosInvestigation {
  id: string; version: number; vendor_key: string; vendor_name?: string; issue_scope: string; reason?: string;
  status: string; owner_id: number | null; owner_name: string | null; due_at: string | null; next_action: string;
  cause?: string | null; correction?: string | null; evidence_url?: string | null; verified_at?: string | null; cases?: OosCase[];
  notes: OosNote[]; tasks: OosTask[]; activity: OosActivity[]; checklist?: { title: string; status: string; detail?: string }[];
  vendor_pattern: OosVendor | null; cohort: OosCohort;
  inventory_readback: { status: "not_connected"; last_verified_at: null; detail: string };
}
export interface OosCaseDetail extends OosCase {
  contacts: Record<string, unknown>[]; choices: Record<string, unknown>[]; resolutions: Record<string, unknown>[]; offers: Record<string, unknown>[];
  source_claims: Record<string, unknown>[]; notes: OosNote[]; tasks: OosTask[]; activity: OosActivity[]; investigation: OosInvestigation | null;
}
export interface OosVendor {
  vendor_key: string; vendor_name: string; affected_units: number | null; ordered_units: number | null;
  rate: number | null; previous_rate: number | null; change_pp: number | null; affected_orders: number | null;
  known_affected_orders?: number; unconfirmed_orders?: number | null;
  previous_affected_units: number | null; previous_ordered_units: number | null;
  sku_counts: { sku: string; orders: number; affected_units: number | null }[];
  affected_value_by_currency: Record<string, number>; unpriced_lines: number; repeat_skus: string[];
  last_inventory_run: string | null; file_received_at: string | null; applied_at: string | null; verified_at: string | null;
  investigation_id: string | null; investigation_status: string | null; owner_name: string | null; coverage: string; low_volume: boolean | null;
  investigations: OosInvestigationSummary[]; open_investigation_count: number; closed_investigation_count: number;
}
export interface OosFilters { q: string; channel: string; view: string; history: string; page: number; page_size: number; start?: string; end?: string }
export interface OosDashboard {
  cases: OosCase[]; total: number; page: number; page_size: number; channels: string[]; health: SourceDiagnostic[];
  vendors: OosVendor[]; cohort: OosCohort;
  summary: { open_cases: number; distinct_customers: number | null; unidentified_customers: number;
    affected_value_by_currency: Record<string, number>; unpriced_lines: number; overdue: number; overdue_staff: number;
    overdue_customer: number; unconfigured_deadlines: number; choices: number; automation_failures: number; automation_failure_attempts: number; stage_counts: Record<string, number> };
}
export interface OosAssignee { id: number; name: string; email?: string }
const base = "/sop-oos-workspace";
export const oosWorkspaceApi = {
  cases: (filters: OosFilters, signal?: AbortSignal) => request<OosDashboard>(`${base}/cases?${new URLSearchParams(Object.entries(filters).filter(([, value]) => value != null && value !== "").map(([key, value]) => [key, String(value)]))}`, { signal }),
  case: (id: string, signal?: AbortSignal) => request<OosCaseDetail>(`${base}/cases/${encodeURIComponent(id)}`, { signal }),
  investigation: (id: string, signal?: AbortSignal, cohort?: { start?: string; end?: string }) => request<OosInvestigation>(`${base}/investigations/${encodeURIComponent(id)}${cohort ? `?${new URLSearchParams(Object.entries(cohort).filter(([, value]) => !!value) as [string, string][])}` : ""}`, { signal }),
  investigations: (filters: { vendor_key?: string; history?: "all" | "open" | "closed"; page?: number; page_size?: number }, signal?: AbortSignal) => request<{ investigations: OosInvestigationSummary[]; total: number; page: number; page_size: number }>(`${base}/investigations?${new URLSearchParams(Object.entries(filters).filter(([, value]) => value != null && value !== "").map(([key, value]) => [key, String(value)]))}`, { signal }),
  connections: (signal?: AbortSignal) => request<{ sources: SourceDiagnostic[] }>(`${base}/connections`, { signal }),
  assignees: (signal?: AbortSignal) => request<{ users: OosAssignee[]; can_edit?: boolean }>(`${base}/assignees`, { signal }),
  sync: () => request<{ status: string; message?: string }>(`${base}/sync`, { method: "POST" }),
  confirmQuantity: (id: string, payload: { version: number; line_id: string; quantity: number; source_reference: string; request_id: string }) => request<OosCaseDetail>(`${base}/cases/${encodeURIComponent(id)}/quantity-confirmations`, { method: "POST", body: JSON.stringify(payload) }),
  work: (kind: "cases" | "investigations", id: string, payload: Record<string, unknown>) => request<OosCaseDetail | OosInvestigation>(`${base}/${kind}/${encodeURIComponent(id)}/work`, { method: "PATCH", body: JSON.stringify(payload) }),
  note: (kind: "cases" | "investigations", id: string, payload: { body: string; request_id: string }) => request(`${base}/${kind}/${encodeURIComponent(id)}/notes`, { method: "POST", body: JSON.stringify(payload) }),
  task: (kind: "cases" | "investigations", id: string, payload: { title: string; owner_id: number | null; due_at: string | null; request_id: string }) => request(`${base}/${kind}/${encodeURIComponent(id)}/tasks`, { method: "POST", body: JSON.stringify(payload) }),
  completeTask: (kind: "cases" | "investigations", id: string, taskId: string, completed: boolean) => request(`${base}/${kind}/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body: JSON.stringify({ completed }) }),
  investigate: (payload: { vendor_key: string; issue_scope: string; case_ids: string[]; reason: string; request_id: string }) => request<OosInvestigation>(`${base}/investigations`, { method: "POST", body: JSON.stringify(payload) }),
};
