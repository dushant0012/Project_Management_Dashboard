import type { KlaviyoCustomerIntelligence, VisibilityUserRules } from "../types";
import type { CustomPageTemplateType } from "./customPageTemplates";
import type { DashboardFeature } from "./dashboardMenu";
import type { ProductSyncPayload } from "../components/products/productSync/productSyncModel";
import type { AdminUserOut } from "../types/workOrders";
import type { CustomerDirectoryDetails } from "../components/customer-master/types";
import type { CustomerSortKey, SortDir } from "../components/customer-master/customerSorting";
import type { WorkfolioReviewFlag, WorkfolioReviewResponse, WorkfolioReviewRules, WorkfolioReviewUpdate, WorkfolioReviewSummary } from "./workfolioReviews";
import type { WorkfolioAppHistory, WorkfolioCaptureAnalysisResponse, WorkfolioMonitoringStatus, WorkfolioScreenshotPage, WorkfolioSnapshot } from "./workfolioCustomTemplate";
import type { ListingBatch, ListingBatchCreate, ListingRun, ListingRunStage, ListingStyle, ListingStyleUpdate, ListingWorkspace } from "./listingCustomTemplate";

const BASE = "/api";

function getToken(): string | null {
  return localStorage.getItem("tdo_token");
}

export type ApiRequestInit = RequestInit & { timeoutMs?: number };
export interface ProductErrorsSnapshot<T> {
  data: T | null;
  snapshot: { updated_at: string | null; stale: boolean; refreshing: boolean; error: string | null };
}

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfterMs: number;

  constructor(message: string, status: number, retryAfterMs = 3000) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface WorkfolioProductivityRule {
  id: number;
  employee_email: string;
  scope: "global" | "employee";
  classification: "productive" | "unproductive";
  match_type: "domain" | "app" | "keyword";
  value: string;
  enabled: boolean;
  effective_from: string;
}

export interface WorkfolioScreenshotMonitoring {
  enabled: boolean;
  activated_at: string | null;
  last_poll_at: string | null;
}

function responseErrorMessage(detail: unknown, fallback: string): string {
  if (typeof detail === "string" && detail) return detail;
  if (detail && typeof detail === "object" && "message" in detail && typeof detail.message === "string") return detail.message;
  if (Array.isArray(detail)) {
    const messages = detail.map(item => typeof item?.msg === "string" ? item.msg : "").filter(Boolean);
    if (messages.length) return messages.join("; ");
  }
  return fallback;
}

/** One logged outreach against a customer — W-List popup "Reach Outs" tab. */
export interface ReachOut {
  id: number;
  customer_id?: number | null;
  legacy_ambiguous?: boolean;
  customer_key: string;
  /** ISO-ish "YYYY-MM-DDTHH:mm" as recorded by the team member. */
  occurred_at: string;
  author_name: string;
  channel: string;
  worked: boolean;
  outcome: string;
  notes: string;
  created_at?: string;
  created_by?: string;
  user_id?: number;
}

export interface ReachOutPage {
  reach_outs: ReachOut[];
  total: number;
  limit: number;
  offset: number;
  revision: number;
  ownership_target?: {
    id: number; store: string; customer_name: string; customer_email: string | null;
    customer_phone: string | null; customer_company: string | null;
    last_order_date?: string | null; shopify_top_order_name?: string | null;
  };
  ownership_candidates?: NonNullable<ReachOutPage["ownership_target"]>[];
  ownership_candidates_total?: number;
  summary: {
    customerIds: number[]; lastAt: string | null; count: number; stamps: string[]; channels: string[];
    unverifiedCount?: number;
    customerPreferences?: { id: number; communication_preference: string | null }[];
  };
}

/** One garment inside a wholesale draft order.
 *  Keys match the per-order line items the sync stores, on purpose: the
 *  Styles Bought sheet renders drafted pieces through the same code that
 *  renders bought ones, so the two can never describe a dress differently. */
export interface DraftOrderLine {
  title: string;
  variant_title: string;
  sku: string;
  quantity: number;
  /** USD unit price — 0 when Shopify gave no USD side for this draft. */
  price: number;
  paid_price: number;
  paid_currency: string;
  needs_fx: boolean;
  image_url: string | null;
  product_id: string | null;
  variant_id: string | null;
  style_number: string | null;
  color: string;
  size: string;
}

/** A MoneyBag flattened for the UI: dollars, what was charged, and the code. */
export interface DraftMoneyView {
  usd: number | null;
  amount: number;
  currency: string;
  needs_fx: boolean;
}

/** One payment attempt on the order that paid the draft — including the ones
 *  that FAILED, which is often the story a wholesale rep needs. */
export interface DraftOrderPayment {
  id: string | null;
  kind: string;
  status: string;
  gateway: string;
  processed_at: string;
  error_code: string | null;
  test: boolean;
  usd: number | null;
  amount: number;
  currency: string;
  /** Shopify masks the card itself; this is exactly what its admin shows. */
  card_company: string | null;
  card_number: string | null;
  wallet: string | null;
  method: string | null;
}

export interface DraftOrderRefundLine {
  title: string;
  sku: string;
  variant_title: string;
  image_url: string | null;
  quantity: number;
  restock_type: string;
  usd: number | null;
  amount: number;
  currency: string;
}

export interface DraftOrderRefund {
  id: string | null;
  created_at: string;
  note: string | null;
  usd: number | null;
  amount: number;
  currency: string;
  item_count: number;
  lines: DraftOrderRefundLine[];
}

export interface DraftOrderFulfillment {
  id: string | null;
  status: string;
  created_at: string;
  delivered_at: string | null;
  tracking: { company: string | null; number: string | null; url: string | null }[];
}

/** The order that PAID the draft: totals, every payment attempt, every refund
 *  and every shipment. */
export interface DraftPayingOrder {
  order_name: string;
  order_id: string | null;
  created_at: string;
  processed_at: string;
  financial_status: string;
  fulfillment_status: string;
  note: string | null;
  tags: string[];
  total: DraftMoneyView;
  subtotal: DraftMoneyView;
  shipping: DraftMoneyView;
  tax: DraftMoneyView;
  discounts: DraftMoneyView;
  refunded: DraftMoneyView;
  payments: DraftOrderPayment[];
  refunds: DraftOrderRefund[];
  fulfillments: DraftOrderFulfillment[];
  attempts_failed: number;
  attempts_total: number;
}

/** The draft itself — what was actually ordered. */
export interface DraftOrderBody {
  draft_ref: string;
  draft_id: string | null;
  draft_status: string;
  draft_created_at: string;
  draft_updated_at: string;
  invoice_url: string | null;
  draft_line_count: number;
  draft_item_count: number;
  /** USD, or NULL when Shopify gave no USD side for this draft — in which case
   *  `draft_paid_subtotal` + `draft_currency` are the only true figures. */
  draft_subtotal: number | null;
  draft_paid_subtotal: number;
  draft_total: number | null;
  draft_paid_total: number;
  draft_currency: string;
  draft_needs_fx: boolean;
  fx_rate: number | null;
  /** False when only the minimal query survived: counts are known, pieces are not. */
  detail_available: boolean;
  /** Shopify caps a draft at 250 line items per request. */
  truncated: boolean;
  products: DraftOrderLine[];
}

/** One drafted order in full. `found: false` is the normal shape for a draft
 *  that cannot be read — the endpoint answers 200 with a reason rather than
 *  failing the popup. A row with `cached: false` and no `draft` is an INDEX
 *  entry: the server knows the draft exists and is warming it in the
 *  background. */
export interface DraftOrderDetail {
  found: boolean;
  store: string;
  draft_ref: string;
  order_name: string;
  reason?: string;
  cached?: boolean;
  age_seconds?: number | null;
  fetched_at?: string;
  index?: { ref: string; order_name: string; date: string; amount: number; currency: string; items: number };
  draft: DraftOrderBody | null;
  order: DraftPayingOrder | null;
}

export type SopStatus = "open" | "in_progress" | "on_hold" | "done";

export interface SopDailyStatus {
  owner: string | null;
  status: SopStatus;
  done: boolean;
  done_at: string | null;
  done_by: string | null;
}

export interface SopSubtask {
  sheet_row: number;
  subtask: string;
  description: string;
  owner: string;
  spot_checker: string;
  often: string;
  length: string;
  /** "Recommended next step" from the Listings Review tab; "" when that tab has no row for this one. */
  next_step?: string;
  priority?: string;
  deadline?: string | null;
  due_date?: string | null;
  expected_deadline?: string | null;
  daily: boolean;
  status: SopDailyStatus | null;
}

export interface SopTask extends Omit<SopSubtask, "subtask"> {
  task: string;
  subtasks: SopSubtask[];
  tracker_department?: string;
  /** SQL identity when this task maps to a work-order (e.g. opened from the Production Sheet). */
  id?: number;
}

export interface SopSheetResponse {
  spreadsheet_id: string;
  sheet_tab: string;
  /** The review tab merged in for the Next Step column. */
  review_tab?: string;
  /** Live health of that merge, so the Connection tab can say more than "connected". */
  review_status?: { ok: boolean; reason?: string; rows?: number; tab?: string; matched?: number; total?: number };
  /** Tab name -> gid, for deep-linking the Connection tab to the exact sheet tab. */
  tab_gids?: Record<string, number>;
  date: string;
  tasks: SopTask[];
  owners: string[];
  frequencies: string[];
}

export interface TdoHourlyRow {
  sheet_row: number;
  // null = roster row without a linked account (admin-editable only)
  employee_id: number | null;
  values: string[];
  can_edit: boolean;
}

export interface TdoEmployeeRankingReview {
  review_date: string;
  employee_name: string;
  reviewer: string;
  redo_tasks: number;
  refused_tasks: number;
  repeated_reminders: number;
  notes: string;
  updated_by?: number | null;
  updated_at?: string;
}

export interface TdoEmployeeRankingReviewResponse {
  review_date: string;
  employees: string[];
  reviewers: string[];
  reviews: TdoEmployeeRankingReview[];
}

export interface TdoHourlySheetResponse {
  spreadsheet_id: string;
  sheet_tab: string;
  date: string;
  today: string;
  headers: string[];
  rows: TdoHourlyRow[];
  // Full fixed roster (all members, account id when one exists) for the
  // "+ Add Row" picker — present even when a member has no row today.
  roster?: { employee_id: number | null; name: string }[];
}

export interface MyPermissionEntry {
  permission: string;
  resource: string;
  section: string | null;
  subsection: string | null;
  action: string;
  scope: string;
  source: string;
}

export interface MyPermissionsResponse {
  id: number;
  role: string;
  department_id: number | null;
  permissions: MyPermissionEntry[];
}

export interface ProductPublicationChannel {
  publication_id: string;
  publication_name: string;
  is_published?: boolean;
  publish_date?: string | null;
  channel_id?: string | null;
  channel_name: string;
  channel_handle?: string | null;
  app_id?: string | null;
  app_title?: string | null;
}

export interface ProductPublicationStatus {
  store: string;
  style_number: string;
  product_id: string;
  product_gid: string;
  product_title: string;
  product_status: string;
  published_channels: ProductPublicationChannel[];
  unpublished_channels: ProductPublicationChannel[];
}

const inflightGets = new Map<string, Promise<unknown>>();

export async function request<T>(path: string, opts: ApiRequestInit = {}): Promise<T> {
  const method = (opts.method || "GET").toUpperCase();
  // React StrictMode runs each load effect twice. Identical reads that are
  // already on the wire share that response instead of starting a second one.
  const share = method === "GET" && !opts.body && !opts.signal && opts.cache !== "no-store";
  const shareKey = share ? `${getToken() || ""} ${path}` : "";
  if (shareKey) {
    const pending = inflightGets.get(shareKey) as Promise<T> | undefined;
    if (pending) return pending;
  }
  const run = executeRequest<T>(path, opts);
  if (shareKey) {
    inflightGets.set(shareKey, run);
    const clear = () => {
      if (inflightGets.get(shareKey) === run) inflightGets.delete(shareKey);
    };
    // Both branches resolve the cleanup promise. finally() would create an
    // unhandled rejection when a shared request fails, even if callers catch it.
    void run.then(clear, clear);
  }
  return run;
}

async function executeRequest<T>(path: string, opts: ApiRequestInit): Promise<T> {
  const token = getToken();
  const { timeoutMs = 180000, signal, ...fetchOpts } = opts;
  const headers: Record<string, string> = { ...(fetchOpts.headers as Record<string, string> || {}) };
  if (!(fetchOpts.body instanceof FormData)) headers["Content-Type"] ||= "application/json";
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${BASE}${path}`, { ...fetchOpts, headers, signal: controller.signal });
    if (res.status === 401) {
      const err = await res.json().catch(() => ({ detail: "Unauthorized" }));
      // A late response from a previous session must not clear a newer login.
      if (token && token === getToken()) {
        localStorage.removeItem("tdo_token");
        localStorage.removeItem("tdo_user");
        if (!window.location.pathname.includes("/login")) window.location.href = "/login";
      }
      throw new ApiError(responseErrorMessage(err.detail, "Unauthorized"), res.status);
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: res.statusText }));
      const retryAfter = res.headers.get("Retry-After");
      const seconds = retryAfter && /^\d+(\.\d+)?$/.test(retryAfter) ? Number(retryAfter)
        : retryAfter ? Math.max(0, (Date.parse(retryAfter) - Date.now()) / 1000) : 3;
      throw new ApiError(responseErrorMessage(err.detail, res.statusText || `Request failed (${res.status})`), res.status,
        Number.isFinite(seconds) ? Math.max(1000, seconds * 1000) : 3000);
    }
    return await res.json();
  } catch (err: any) {
    if (signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
    if (err?.name === "AbortError") {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abort);
  }
}

async function workfolioRead<T>(path: string, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await request<T>(path, { cache: "no-store", timeoutMs: 175000, signal });
    } catch (reason) {
      if (!(reason instanceof ApiError) || ![429, 503].includes(reason.status) || attempt >= 2 || reason.retryAfterMs > 10000) throw reason;
      await new Promise<void>((resolve, reject) => {
        const abort = () => { window.clearTimeout(timer); reject(new DOMException("Request cancelled", "AbortError")); };
        const timer = window.setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, reason.retryAfterMs + Math.random() * 250);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
    }
  }
}

async function uploadApiFile<T>(path: string, file: File, timeoutMs = 120000): Promise<T> {
  const token = getToken();
  const body = new FormData();
  body.append("file", file);

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body,
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err?.name === "AbortError") throw new Error(`Upload timed out after ${Math.round(timeoutMs / 1000)}s`);
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || "Upload failed");
  }
  return res.json();
}

export async function downloadApiFile(path: string, fallbackFilename: string, opts: RequestInit = {}): Promise<void> {
  const token = getToken();
  const headers: Record<string, string> = { ...(opts.headers as Record<string, string> || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body && !(opts.body instanceof FormData)) headers["Content-Type"] ||= "application/json";
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || "Download failed");
  }
  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackFilename;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ShipStation uses source facts plus store-scoped local workflow. Empty source
 * dates remain unknown: a sheet-read timestamp is never a carrier event. */
export type ShipStationIssueFamily =
  | "missing_label" | "no_acceptance" | "no_movement" | "inventory_hold" | "other";

export interface ShipStationOrderIdentity {
  order_number: string;
  store: string;
}

export interface ShipStationWorkflowUpdate {
  store?: string;
  assignee?: string;
  stage?: string;
  due_date?: string;
  note?: string;
}

export interface ShipStationException {
  /** Stable store/order identity; one order may have several exception rows. */
  id: string;
  exception_id: string;
  priority: string;
  priority_label: "Critical" | "High" | "Medium" | "Low" | "Unrated";
  store: string;
  order_number: string;
  status: string;
  issue_type: string;
  time_pending: string;
  root_cause: string;
  suggested_action: string;
  timestamp: string;
  age_hours: number;
  assignee: string;
  stage: string;
  /** Operator-entered follow-up date (ISO). Never written back to the sheet. */
  due_date: string;
  /** Operator-entered internal note. Never written back to the sheet. */
  note: string;
  assigned_at: string;
  assigned_by: string;
  issue_family: ShipStationIssueFamily;
  shipping_deadline: string;
  deadline_at: string;
  deadline_kind: "shipping" | "follow_up" | "none";
  deadline_source?: "sheet" | "policy" | "unknown";
  facts_source?: Record<string, string>;
  label_created_at?: string;
  carrier_acceptance_at?: string;
  last_carrier_event_at?: string;
  ready_to_ship_at?: string;
  inventory_hold_at?: string;
  shipstation_order_id?: string;
  next_action_url?: string;
  last_event: string;
  last_event_at: string;
  customer_event_date: string;
  expected_delivery_date: string;
  actual_delivery_date: string;
  customer_promise: string;
  tracking_number: string;
  sku: string;
  inventory: string;
  carrier: string;
  service: string;
  overdue: boolean;
  due_today_no_label: boolean;
  no_carrier_acceptance: boolean;
  urgent_unassigned: boolean;
  is_actionable: boolean;
  needs_review: boolean;
  is_closed: boolean;
  review_reasons: string[];
  resolution_reason: string;
  next_action: string;
}

export interface ShipStationExceptionAssignment {
  id: string;
  store: string;
  order_number: string;
  assignee: string;
  stage: string;
  due_date: string;
  note: string;
  updated_at: string;
  updated_by: string;
}

export type CustomPageShippingPackage = {
  package_id: string; label_id: string; shipment_id: string; tracking_number: string; label_status: string;
  tracking_status: string; carrier_code: string; service_code: string;
  label_created_at: string; accepted_at: string; last_scan_at: string;
  estimated_delivery_at: string; delivered_at: string; tracking_url: string;
  events: Array<{ time: string; description: string; city: string; state: string; country: string; status: string }>;
  source?: string; tracking_description?: string; tracking_error?: string; tracking_checked_at?: string;
  last_movement_at?: string;
  tracking_conflict?: boolean; shipstation_estimated_delivery_at?: string;
  shopify_estimated_delivery_at?: string; eta_conflict?: boolean;
};

export type CustomPageShippingRecord = {
  item_count?: number; item_line_count?: number;
  shipment_id: string; order_number: string; store_id: string; store_name: string;
  shipment_status: string; ship_by_date: string; ship_date?: string; hold_until_date: string;
  created_at: string; modified_at: string;
  queue: "needs_shipping" | "label_created" | "in_transit" | "needs_attention" | "delivered" | "pending_sync" | "cancelled";
  queues?: Array<"needs_shipping" | "label_created" | "in_transit" | "needs_attention" | "delivered">;
  member_ids?: string[]; work_record_id?: string; work_version?: string; cancelled?: boolean;
  due_state?: string; order_date_source?: string; payment_status?: string; source_notes?: string[];
  shopify_fulfillment_status?: string;
  carrier_selection_only?: boolean;
  shopify_url?: string; coverage_incomplete?: boolean; package_history?: CustomPageShippingPackage[];
  tracking_load_status?: "loaded" | "pending" | "unavailable";
  shipping_status_summary?: string;
  shipments?: Array<{ shipment_id: string; status: string; display_status?: string; created_at: string }>;
  items: Array<{ item_id?: string; sku: string; name: string; vendor?: string; quantity: number; unfulfilled_quantity?: number | null; image_url: string }>;
  fulfillment_work?: Array<{ id: string; status: string; request_status: string; assigned_location: string; items: Array<{ item_id: string; sku: string; quantity: number | null; remaining_quantity: number | null }> }>;
  source_references?: Array<{ label: string; value: string; source: string }>;
  packages: CustomPageShippingPackage[];
  package_count: number; label_count: number; latest_tracking_status: string;
  latest_tracking_at: string; estimated_delivery_at: string; carrier: string; service: string;
  attention_reasons: string[];
  blockers: Array<{ label: string; source_tab: string; record_key: string; work_status: string; notes: string; url: string }>;
  assignee_id: number | null; work_status: string; note: string; next_action: string;
  work_updated_at: string; last_synced_updated: string; shipstation_url: string;
  custom_values: Record<string, string>;
};

export type CustomPageShippingData = {
  shipstation_configured?: boolean;
  tracking_refresh_status?: "busy" | "paused" | "partial" | "complete";
  records: CustomPageShippingRecord[];
  counts: Record<NonNullable<CustomPageShippingRecord["queues"]>[number], { orders: number; packages: number; labels: number }>;
  last_success_at: string | null; last_attempt_at: string | null; warning: string;
  last_sync_shipments?: number; last_sync_labels?: number;
  syncing: boolean;
  sync_job?: { status: string; paused?: boolean; phase?: string; error?: string };
  total_orders?: number; can_edit?: boolean;
  coverage?: Array<{ store_id: string; store_name: string; shopify_status: string; warning: string; last_success_at?: string }>;
  rules: { lookback_days: number; no_movement_hours: number | null; approved?: boolean; timezone?: string };
};

export interface ShipStationExceptionsSummary {
  total: number;
  p1: number;
  p2: number;
  on_hold: number;
  pending_labels: number;
  unassigned: number;
  by_priority: Record<string, number>;
  by_store: Record<string, number>;
  by_status: Record<string, number>;
  by_issue_type: Record<string, number>;
  by_assignee: Record<string, number>;
  by_stage: Record<string, number>;
  last_updated: string;
  overdue_orders: number;
  due_today_no_label: number;
  no_carrier_acceptance: number;
  urgent_unassigned: number;
  affected_orders: number;
  open_exceptions: number;
  resolved: number;
  data_review: number;
  waiting: number;
}

export interface ShipStationActivityEvent {
  id: number;
  action: string;
  created_at: string;
  actor: string;
  changes: Record<string, { before: string; after: string }>;
}

export interface ShipStationExceptionsPayload {
  orders: ShipStationException[];
  summary: ShipStationExceptionsSummary;
  assignees: string[];
  stages: string[];
  /** Direct link to the source Google Sheet. */
  sheet_url?: string;
  health: {
    status: "needs_attention" | "at_risk" | "all_clear" | "data_unavailable";
    label: string;
    reason: string;
  };
  setup: {
    stores_configured: boolean;
    unconfirmed_defaults: number;
  };
  freshness: {
    source: string;
    last_success_at: string;
    last_attempt_at: string;
    live_last_success_at?: string;
    live_last_attempt_at?: string;
    configured_stores?: string[];
    checked_stores?: string[];
    stale: boolean;
    failed_checks: string[];
    stores_present: string[];
    coverage_verified: boolean;
    coverage_note: string;
    timezone: string;
  };
  movement: {
    available: boolean;
    new_count: number | null;
    resolved_count: number | null;
    backlog_change: number | null;
    since: string;
    reason: string;
    available_at?: string;
  };
}

export interface ShipStationPolicy {
  timezone: string;
  daily_ship_cutoff: string;
  business_days: number[];
  holidays: string[];
  ready_to_label_business_days: number;
  label_to_acceptance_business_days: number;
  no_movement_days: number;
  inventory_followup_business_days: number;
  fresh_minutes: number;
  max_stale_hours: number;
  priority_escalation: { overdue_high_hours: number; overdue_critical_hours: number };
  configured_stores: Record<string, string>;
  auto_reconcile_enabled: boolean;
  confirmed_defaults: string[];
}
export interface ShipStationPolicyResponse {
  policy: ShipStationPolicy;
  revision: number;
  defaults: ShipStationPolicy;
  confirmable_fields: string[];
  unconfirmed_defaults: string[];
  updated_at: string;
  updated_by: string;
}
export interface ShipStationReconciliationPreview {
  would_close: number;
  cases: { store: string; order_number: string; reason: string }[];
  auto_reconcile_enabled: boolean;
  last_checked_at: string | null;
  confirmable: boolean;
}

/* ── Customer Master · Order Details ───────────────────────────
 * Mirrors the Pydantic models on `GET /api/customer-master/order-details`.
 * Written out rather than `any` because this payload is read by a table that
 * formats money, dates and quantities differently per column — the one place
 * a silently-renamed field would show up as a blank cell rather than an error.
 */
export type CustomerOrderLine = {
  sku: string;
  /** True when the SKU was reconstructed from the product's SKU pattern
   *  rather than read from a catalogue row. */
  sku_derived: boolean;
  title: string;
  style_number: string | null;
  color: string | null;
  size: string | null;
  variant_title: string;
  quantity: number;
  unit_price: number;
  /** Pre-discount unit price, only when a discount lowered it. */
  original_unit_price?: number | null;
  /** Unit price in the buyer's own currency, when it was not USD. */
  paid_unit_price?: number | null;
  /** Shopify no longer has this line's product. */
  product_deleted?: boolean;
  /** Shipping / fee / tax typed into the order as an item — not a garment. */
  is_charge?: boolean;
  line_total: number;
  image_url: string | null;
  product_id: string | null;
  variant_id: string | null;
  refunded: boolean;
  refunded_amount: number;
  refund_reason: string | null;
  refund_date: string | null;
};

export type CustomerOrderDetail = {
  order_name: string;
  store: string | null;
  created_at: string;
  currency: string;
  financial_status: string;
  order_total: number;
  items_count: number;
  units_count: number;
  refunded_amount: number;
  net_total: number;
  needs_fx: boolean;
  days_since_order: number | null;
  sequence: number | null;
  /** "none" | "partial" | "full" */
  return_status: string;
  /** Why a returned order shows no amounts; null when it has them. */
  return_detail: string | null;
  lines: CustomerOrderLine[];
};

export type CustomerFavouriteItem = {
  sku: string;
  style_number: string | null;
  title: string;
  color: string | null;
  size: string | null;
  image_url: string | null;
  units: number;
  orders: number;
  total_spent: number;
  last_ordered: string | null;
};

export type CustomerOrderDetailsSummary = {
  orders_count: number;
  units_count: number;
  gross_paid: number;
  refunded_amount: number;
  net_paid: number;
  has_unconverted_orders: boolean;
  returned_orders: number;
  return_rate: number;
  currency: string;
  first_order_date: string | null;
  last_order_date: string | null;
  avg_order_value: number;
  top_color: string | null;
  top_size: string | null;
  distinct_styles: number;
  distinct_skus: number;
  lifetime_days: number | null;
  days_since_last_order: number | null;
  avg_days_between_orders: number | null;
  top_items: CustomerFavouriteItem[];
  top_sizes: { value: string; units: number }[];
  top_colors: { value: string; units: number }[];
};

/** What is left of one style, and whether it opens in the Products dashboard. */
export type StyleStockStatus = "ok" | "stale" | "unverified" | "unknown";

export type StyleStockEntry = {
  /** NULL means UNKNOWN. It must never be rendered as 0 — "none left" and "we
   *  have no record" lead to different decisions. `status` says which it is. */
  qty: number | null;
  /** Which table the number came from — "variants" (the inventory sync),
   *  "catalogue" or "dashboard". */
  source: string | null;
  /** When this style's number was true, from the rows it was computed from —
   *  never borrowed from another style and never the time of the request. */
  as_of: string | null;
  /** "inventory_sync" = the stock was counted then. "record_written" = a row
   *  was rewritten then, which is a weaker claim and is labelled as one. */
  as_of_kind: "inventory_sync" | "record_written" | null;
  status: StyleStockStatus;
  /** Which store's inventory this number is: "TDO", "TDO (of 4 stores)", or
   *  "*" for a store-less roll-up. Exactly one store answers — the stores
   *  mirror one warehouse, so they are never summed and never compared. */
  scope: string | null;
  /** Per-store quantities, never summed: the four stores mirror one catalogue,
   *  so adding them counts the same stock four times. */
  by_store: Record<string, number>;
  /** The style spelled exactly as Products holds it, ready for `?style=`. Null
   *  when Products does not list it, which is what keeps the cell plain text
   *  rather than a link that would open an empty drawer. */
  link_style: string | null;
};

export type CustomerOrderDetailsResponse = {
  customer_name: string;
  summary: CustomerOrderDetailsSummary;
  orders: CustomerOrderDetail[];
  /** Keyed by UPPER-CASED style code. A style missing from this map is
   *  UNKNOWN, not zero — the sheet draws the two differently. */
  stock_by_style: Record<string, StyleStockEntry>;
  /** Refunds are matched to line items by product title — the refund table
   *  carries no SKU — so the UI can say so rather than implying exactness. */
  refunds_matched_by_title: boolean;
};

export interface ProcessStep {
  number: number;
  name: string;
  completed: boolean;
  state?: "completed" | "active" | "pending" | "not-required";
  requires_approval?: boolean;
}

export interface ProcessLogResponse {
  run_id: string;
  category: string;
  request_input: string;
  current_status: string;
  steps: ProcessStep[];
  process_logs: string;
  output_link?: string | null;
  result_notes?: string | null;
  sheet_row?: number;
  ambiguous?: boolean;
  candidate_run_ids?: string[];
  message?: string;
  candidates?: ProcessLogResponse[];
  candidate_count?: number;
  pending?: boolean;
  /** Why the server is still waiting, when `pending` is set. Lets the client
   *  tell "Viktor has not started yet" (normal, say nothing) apart from
   *  "rows exist for this row but none carry the submitted input" (worth
   *  telling somebody about, because it will not resolve on its own).
   *
   *  "not_created_yet" | "previous_runs_only" | "input_mismatch"
   *  | "outside_since_window" */
  waiting_reason?: string;
  /** How many Process Logs rows carry this dashboard row at all, excluded ones
   *  included. Diagnostic only — it separates "Viktor has never touched this
   *  row" from "Viktor has, but not for this input". */
  rows_for_dashboard_row?: number;
}

export interface ProductFeedAuditRun {
  id: number;
  status: "starting" | "running" | "stopping" | "completed" | "partial" | "cancelled" | "failed";
  provider_status?: string | null;
  initial_pending: number;
  processed_count: number;
  remaining?: number | null;
  requested_by_name?: string | null;
  error?: string | null;
  status_check_error?: string;
  started_at: string;
  updated_at: string;
  finished_at?: string | null;
  can_start: boolean;
  can_terminate: boolean;
}

export const api = {
  aiAssistant: {
    listConversations: () =>
      request<{ conversations: any[] }>("/ai-assistant/conversations"),
    createConversation: (data: { title?: string } = {}) =>
      request<{ conversation: any }>("/ai-assistant/conversations", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    getConversation: (conversationId: number) =>
      request<{ conversation: any; messages: any[] }>(`/ai-assistant/conversations/${conversationId}`),
    updateMessage: (conversationId: number, messageId: number, data: { content: string }) =>
      request<{ message: any; conversation: any; messages: any[] }>(`/ai-assistant/conversations/${conversationId}/messages/${messageId}`, {
        method: "PATCH",
        body: JSON.stringify(data),
        timeoutMs: 120000,
      }),
    revertConversation: (conversationId: number, messageId: number) =>
      request<{ conversation: any; messages: any[] }>(`/ai-assistant/conversations/${conversationId}/revert`, {
        method: "POST",
        body: JSON.stringify({ message_id: messageId }),
        timeoutMs: 120000,
      }),
    renameConversation: (conversationId: number, data: { title: string }) =>
      request<{ conversation: any }>(`/ai-assistant/conversations/${conversationId}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    archiveConversation: (conversationId: number) =>
      request<{ ok: boolean }>(`/ai-assistant/conversations/${conversationId}`, {
        method: "DELETE",
      }),
    listMemories: () => request<{ memories: any[] }>("/ai-assistant/memories"),
    updateMemory: (memoryId: number, data: { content: string }) =>
      request<{ memory: any }>(`/ai-assistant/memories/${memoryId}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    archiveMemory: (memoryId: number) =>
      request<{ ok: boolean }>(`/ai-assistant/memories/${memoryId}`, {
        method: "DELETE",
      }),
    downloadConversation: (conversationId: number, format: "json" | "txt") =>
      downloadApiFile(`/ai-assistant/exports/conversation/${conversationId}?format=${format}`, `ai-assistant-conversation.${format}`),
    downloadAllConversations: (format: "json" | "txt") =>
      downloadApiFile(`/ai-assistant/exports/conversations?format=${format}`, `ai-assistant-conversations.${format}`),
    downloadMemories: () =>
      downloadApiFile("/ai-assistant/exports/memories", "ai-assistant-memories.json"),
    createArchiveExport: () =>
      request<{ job: any }>("/ai-assistant/exports/archive", { method: "POST", timeoutMs: 120000 }),
    getExportJob: (jobId: number) =>
      request<{ job: any }>(`/ai-assistant/exports/jobs/${jobId}`),
    downloadExportJob: (jobId: number) =>
      downloadApiFile(`/ai-assistant/exports/jobs/${jobId}/download`, "ai-assistant-account-archive.zip"),
    uploadAttachment: (file: File) =>
      uploadApiFile<{ id: string; filename: string; mime: string; byte_size: number; url: string; extracted_text?: string; note?: string }>("/ai-assistant/attachments", file),
    transcribeLink: (url: string, options?: { signal?: AbortSignal; requestId?: string }) =>
      request<{
        request_id?: string | null;
        status: "ready" | "error";
        provider: "loom" | "awesomescreenshot";
        title: string;
        filename: string;
        transcript: string;
        extracted_text: string;
        note?: string;
        error_code?: string | null;
        cache_hit?: boolean;
      }>("/ai-assistant/link-transcript", {
        method: "POST",
        body: JSON.stringify({ url, refresh: true, request_id: options?.requestId }),
        signal: options?.signal,
        timeoutMs: 120000,
      }),
    message: (data: { message: string; conversation_id?: number | null; history?: { role: "user" | "assistant"; content: string }[]; attachments?: any[] }) =>
      request<{ answer: string; sections?: string[]; provenance?: any[]; viktor?: any; context_preview?: string; conversation_id?: number; conversation?: any; messages?: any }>("/ai-assistant/message", {
        method: "POST",
        body: JSON.stringify(data),
        timeoutMs: 120000,
      }),
    health: () => request<{ ok: boolean; provider: string }>("/ai-assistant/health"),
  },
  // Auth
  signup: (data: { email: string; name: string; password: string }) =>
    request("/auth/signup", { method: "POST", body: JSON.stringify(data) }),
  login: (data: { email: string; password: string }) =>
    request("/auth/login", { method: "POST", body: JSON.stringify(data), timeoutMs: 20000 }),
  // Startup identity checks fail fast so useAuth can retry instead of a blank wait.
  me: () => request("/auth/me", { timeoutMs: 15000 }),
  getMyPermissions: () => request<MyPermissionsResponse>("/authorization/me"),
  listUsers: () => request("/auth/users"),
  updateRole: (userId: number, role: string) =>
    request(`/auth/users/${userId}/role?role=${role}`, { method: "PUT" }),
  deleteUser: (userId: number) =>
    request(`/auth/users/${userId}`, { method: "DELETE" }),
  updatePassword: (userId: number, password: string) =>
    request(`/auth/users/${userId}/password`, { method: "PUT", body: JSON.stringify({ password }) }),
  createUser: (data: { email: string; name: string; password: string; role: string }) =>
    request(`/auth/users`, { method: "POST", body: JSON.stringify(data) }),

  // SOP Execution
  sop: {
    getTaskDetails: (key: string) => request<any>(`/sop/tasks/details?key=${encodeURIComponent(key)}`),
    saveTaskDetails: (data: any) => request<any>("/sop/tasks/details", { method: "POST", body: JSON.stringify(data) }),
    getStageProgress: (key: string) => request<any[]>(`/sop/tasks/stages?key=${encodeURIComponent(key)}`),
    saveStageProgress: (data: any) => request<any>("/sop/tasks/stages", { method: "POST", body: JSON.stringify(data) }),
    getMonitoringSummary: () => request<any>("/sop/monitoring/summary"),
    runSopByKey: (data: { sop_task_key: string; assignee_id?: number; due_date?: string; work_order_id?: number }) =>
      request<any>("/sop/tasks/run-by-key", { method: "POST", body: JSON.stringify(data) }),
    toggleSopTaskActive: (data: { sop_task_key: string; is_active: boolean }) =>
      request<any>("/sop/tasks/toggle_active", { method: "POST", body: JSON.stringify(data) }),
    approveTaskByKey: (data: { sop_task_key: string }) =>
      request<any>("/sop/tasks/approve", { method: "POST", body: JSON.stringify(data) }),
  },

  // User preferences
  getSopMainLibrary: () => request<{ version: string; html: string }>("/sop/main-library", { timeoutMs: 30000 }),
  getSopNewOverviewLibrary: () => request<{ version: string; html: string }>("/sop/new-overview-library", { timeoutMs: 30000 }),
  getSopAbandonedReport: (refresh = false) => request<{ data: Record<string, unknown> | null; stale: boolean; error: string }>(`/sop/new-overview-abandoned-report?refresh=${refresh}`, { timeoutMs: 120000 }),
  getSopOutreachReport: (refresh = false) => request<{ data: Record<string, unknown> | null; stale: boolean; error: string }>(`/sop/outreach-report?refresh=${refresh}`, { timeoutMs: 120000 }),
  getSopNewOverviewWorkspace: <T = unknown>() => request<{ value: T | null }>("/sop/new-overview-workspace", { timeoutMs: 30000 }),
  setSopNewOverviewWorkspace: <T = unknown>(value: T) => request<{ value: T }>("/sop/new-overview-workspace", { method: "PUT", body: JSON.stringify({ value }), timeoutMs: 30000 }),
  getSopMainWorkspace: <T = unknown>() => request<{ value: T | null }>("/sop/main-workspace", { timeoutMs: 30000 }),
  setSopMainWorkspace: <T = unknown>(value: T) => request<{ value: T }>("/sop/main-workspace", { method: "PUT", body: JSON.stringify({ value }), timeoutMs: 30000 }),
  getPreference: <T = unknown>(key: string) =>
    request<{ key: string; value: T | null }>(`/preferences/${encodeURIComponent(key)}`),
  setPreference: <T = unknown>(key: string, value: T) =>
    request<{ key: string; value: T }>(`/preferences/${encodeURIComponent(key)}`, {
      method: "PUT",
      body: JSON.stringify({ value }),
    }),

  // Products
  syncProducts: () => request("/products/sync", { method: "POST" }),
  getProducts: (params?: Record<string, string>) => {
    const cleanParams = Object.fromEntries(Object.entries(params || {}).filter(([_, v]) => v !== "" && v !== undefined && v !== null));
    const qs = "?" + new URLSearchParams({ ...cleanParams, _ts: String(Date.now()) }).toString();
    return request(`/products/${qs}`, { cache: "no-store", timeoutMs: 45000 });
  },
  getProductDetail: (style: string) => request(`/products/detail/${encodeURIComponent(style)}`),
  getLiveInventory: (products: Array<Record<string, unknown>>) =>
    request<{ checked_at: string; products: Array<Record<string, unknown>> }>("/products/live-inventory", {
      method: "POST",
      timeoutMs: 600000,
      body: JSON.stringify({ products }),
    }),
  getLiveSoldTotals: (styles: string[], days = 30) =>
    request<{ days: number; series: Record<string, Array<{ date: string; sold: number }>> }>("/products/sold-live-batch", {
      method: "POST",
      timeoutMs: 600000,
      body: JSON.stringify({ styles, days }),
    }),
  refreshLiveGoogleLabels: (products: Array<Record<string, unknown>>, store = "tdo") =>
    request<{ checked_at: string; updated: number; failed: number; not_listed?: number; failure_counts?: { missing_product_id: number; lookup_failed: number }; products: Array<Record<string, unknown>> }>("/products/live-google-labels", {
      method: "POST",
      timeoutMs: 600000,
      body: JSON.stringify({ products, store, key: "custom_label_0" }),
    }),
  getProductCard: (style: string, store: string = "tdo", vendor?: string) => {
    const qs = new URLSearchParams({ store });
    if (vendor) qs.set("vendor", vendor);
    return request(`/products/card/${encodeURIComponent(style)}?${qs.toString()}`);
  },
  getStyleImage: (style: string) =>
    request<{ image_url: string }>(`/products/style-image/${encodeURIComponent(style)}`),
  getFaireAvailability: (style: string) =>
    request<{ status: string; product_id: string | null; count?: number; error?: string }>(`/products/faire-availability/${encodeURIComponent(style)}`),
  getProductStats: () => request("/products/stats", { timeoutMs: 20000 }),
  getTopPerformers: (limit = 5) => request(`/products/top-performers?limit=${limit}`, { timeoutMs: 20000 }),
  getHighReturns: () => request("/products/high-returns", { timeoutMs: 20000 }),
  getVendors: () => request("/products/vendors", { timeoutMs: 20000 }),
  getTargetedGmcSummary: (productIds: string[], country = "all") =>
    request<Record<string, any>>("/products/gmc-targeted-summary", {
      method: "POST",
      body: JSON.stringify({ product_ids: productIds, country }),
    }),
  getTags: () => request<{ tag: string; count: number }[]>("/products/tags"),
  getTagCounts: (params?: Record<string, string>) => {
    const cleanParams = Object.fromEntries(Object.entries(params || {}).filter(([_, v]) => v !== "" && v !== undefined && v !== null));
    const qs = new URLSearchParams(cleanParams).toString();
    return request<{ tag: string; count: number }[]>(`/products/tag-counts${qs ? `?${qs}` : ""}`);
  },
  getGoogleLabels: () => request<{ label: string; count: number }[]>("/products/google-labels"),
  addCustomTag: (tag: string) =>
    request("/products/tags", { method: "POST", body: JSON.stringify({ tag }) }),
  deleteCustomTag: (tag: string) =>
    request(`/products/tags?tag=${encodeURIComponent(tag)}`, { method: "DELETE" }),
  getMasterProductLabels: () => request<string[]>("/products/master-product-labels"),
  addMasterProductLabel: (label: string) =>
    request("/products/master-product-labels", { method: "POST", body: JSON.stringify({ label }) }),
  deleteMasterProductLabel: (label: string) =>
    request(`/products/master-product-labels?label=${encodeURIComponent(label)}`, { method: "DELETE" }),
  getSkuAnalysis: () => request("/products/sku-analysis"),

  // Internal Tags
  getAllInternalTags: () =>
    request<string[]>("/products/internal-tags"),
  getInternalTags: (styleNumber: string) =>
    request<string[]>(`/products/internal-tags/${encodeURIComponent(styleNumber)}`),
  addInternalTag: (styleNumber: string, tag: string) =>
    request<{ success: boolean; message?: string }>(`/products/internal-tags`, { method: "POST", body: JSON.stringify({ style_number: styleNumber, tag }) }),
  deleteInternalTag: (styleNumber: string, tag: string) =>
    request<{ success: boolean; message?: string }>(`/products/internal-tags/${encodeURIComponent(styleNumber)}/${encodeURIComponent(tag)}`, { method: "DELETE" }),
  bulkInternalTag: (styleNumbers: string[], action: "add" | "remove", tag: string) =>
    request<{ success: boolean; message?: string }>("/products/internal-tags/bulk", {
      method: "POST",
      body: JSON.stringify({ style_numbers: styleNumbers, action, tag }),
    }),
  globalSearch: (query: string) =>
    request<Array<{
      style_number: string;
      vendor: string;
      image_url: string;
      internal_tags: string[];
      active_sections: string[];
      section_counts?: Record<string, number>;
      section_destinations?: Record<string, { label: string; path: string; param?: string }[]>;
    }>>(`/products/global-search?query=${encodeURIComponent(query)}`),

  suggestProductStyles: (query: string) =>
    request<Array<{ style_number: string; vendor: string; product_name: string }>>(
      `/products/style-suggest?query=${encodeURIComponent(query)}&limit=8`,
    ),
  // Notes & Todos
  upsertNote: (data: { style_number: string; note: string }) =>
    request("/products/notes", { method: "PUT", body: JSON.stringify(data) }),
  upsertNotesBulk: (items: { style_number: string; note: string }[]) =>
    request("/products/notes/bulk", { method: "PUT", body: JSON.stringify(items), timeoutMs: 15000 }),
  updateLocalTags: (styleNumber: string, tags: string) =>
    request("/products/tags", { method: "PUT", body: JSON.stringify({ style_number: styleNumber, tags }) }),
  getAllNotes: () => request("/products/notes"),
  getProductCosts: () => request<Record<string, number | null>>("/products/costs"),
  updateProductCost: (data: { style_number: string; cost: number | null }) =>
    request<{ success: boolean }>("/products/cost", { method: "PUT", body: JSON.stringify(data) }),
  updateProductCostsBulk: (items: { style_number: string; cost: number | null }[]) =>
    request<{ success: boolean; updated: number }>("/products/cost/bulk", { method: "PUT", body: JSON.stringify(items), timeoutMs: 15000 }),
  getSheetNote: () =>
    request<{ spreadsheet_id: string; sheet_gid: number; sheet_name: string; headers: string[]; rows: { sheet_row: number; values: string[] }[]; google_sheet_url: string }>("/products/sheet-note", { timeoutMs: 120000 }),
  updateSheetNoteCell: (data: { sheet_row: number; col_index: number; value: string }) =>
    request<{ ok: boolean }>("/products/sheet-note/cell", { method: "PATCH", body: JSON.stringify(data), timeoutMs: 120000 }),
  addSheetNoteRow: (values: string[] = []) =>
    request<{ ok: boolean }>("/products/sheet-note/row", { method: "POST", body: JSON.stringify({ values }), timeoutMs: 120000 }),
  deleteSheetNoteRow: (sheetRow: number) =>
    request<{ ok: boolean }>(`/products/sheet-note/row/${sheetRow}`, { method: "DELETE", timeoutMs: 120000 }),
  addSheetNoteColumn: (name: string) =>
    request<{ ok: boolean }>("/products/sheet-note/column", { method: "POST", body: JSON.stringify({ name }), timeoutMs: 120000 }),
  renameSheetNoteColumn: (colIndex: number, name: string) =>
    request<{ ok: boolean }>(`/products/sheet-note/column/${colIndex}`, { method: "PUT", body: JSON.stringify({ name }), timeoutMs: 120000 }),
  deleteSheetNoteColumn: (colIndex: number) =>
    request<{ ok: boolean }>(`/products/sheet-note/column/${colIndex}`, { method: "DELETE", timeoutMs: 120000 }),
  addTodo: (data: { style_number: string; text: string; product_url?: string }) =>
    request("/products/todos", { method: "POST", body: JSON.stringify(data) }),
  getAllTodos: () => request("/products/todos"),
  toggleTodo: (id: number) =>
    request(`/products/todos/${id}/toggle`, { method: "PUT" }),
  deleteTodo: (id: number) =>
    request(`/products/todos/${id}`, { method: "DELETE" }),

  // Shopify push — now with store param
  pushTag: (data: { style_number: string; admin_link: string; action: string; tag: string; store?: string }) =>
    request("/products/shopify/push-tag", { method: "POST", body: JSON.stringify(data) }),
  pushPrice: (data: { style_number: string; admin_link: string; new_price: string; compare_at_price?: string; store?: string }) =>
    request("/products/shopify/push-price", { method: "POST", timeoutMs: 120000, body: JSON.stringify(data) }),
  pushCustomGoogleLabel: (data: { style_number: string; admin_link: string; label: string; store?: string; key?: string }) =>
    request("/products/shopify/push-custom-google-label", { method: "POST", body: JSON.stringify(data) }),
  pushFairePrice: (data: { style_number: string; new_price: string; retail_price?: string }) =>
    request("/products/faire/push-price", { method: "POST", body: JSON.stringify(data) }),
  pushFaireImPrice: (data: { style_number: string; new_price: string; retail_price?: string }) =>
    request("/products/faire-im/push-price", { method: "POST", body: JSON.stringify(data) }),
  pushStatus: (data: { style_number: string; admin_link: string; status: string; store?: string }) =>
    request("/products/shopify/push-status", { method: "POST", body: JSON.stringify(data) }),
  publishChannels: (data: { style_number: string; admin_link: string; store?: string; publication_ids?: string[] }) =>
    request("/products/shopify/publish-channels", { method: "POST", timeoutMs: 120000, body: JSON.stringify(data) }),
  getShopifyPublications: (store = "tdo") => request(`/products/shopify/publications?store=${encodeURIComponent(store)}`),
  getProductPublicationStatus: (style: string, store = "tdo") =>
    request<ProductPublicationStatus>(`/products/shopify/publication-status/${encodeURIComponent(style)}?store=${encodeURIComponent(store)}`, { cache: "no-store" }),
  getShopifyQueue: (status = "pending") => request(`/products/shopify/queue?status=${status}`),
  getShopifyPushHistory: (params: {
    date?: string;
    start_date?: string;
    end_date?: string;
    action?: string;
    status?: string;
    style_number?: string;
    store?: string;
    search?: string;
    sync_fields?: string;
    limit?: number;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.date) qs.set("date", params.date);
    if (params.start_date) qs.set("start_date", params.start_date);
    if (params.end_date) qs.set("end_date", params.end_date);
    if (params.action) qs.set("action", params.action);
    if (params.status) qs.set("status", params.status);
    if (params.style_number) qs.set("style_number", params.style_number);
    if (params.store) qs.set("store", params.store);
    if (params.search) qs.set("search", params.search);
    if (params.sync_fields) qs.set("sync_fields", params.sync_fields);
    if (params.limit) qs.set("limit", String(params.limit));
    return request<any>(`/products/shopify/push-history${qs.toString() ? `?${qs.toString()}` : ""}`);
  },
  getProductConnectedStores: () =>
    request<{ stores: Array<{ id: string; name: string; platform: string; domain: string }>; total: number; status_basis: "configured" }>("/products/connected-stores"),
  getProductConnectionDiagnostics: () => request<{
    checked_at: string;
    status_basis: "saved_data";
    sources: Array<{
      id: string; name: string; used_in: string[]; message: string;
      status: "saved_data" | "no_data" | "not_verified" | "unavailable";
      record_count: number | null; last_saved_at: string | null;
    }>;
  }>("/products/connection-diagnostics", { cache: "no-store", timeoutMs: 30000 }),
  getShopifyIngestionStatus: () =>
    request<{
      stores: {
        store: string;
        name: string;
        type: string;
        count: number;
        last_synced: string;
        status: string;
      }[];
      catalog: {
        total_styles: number;
        last_inventory_check?: string | null;
      };
      queue_today: {
        total: number;
        done: number;
        failed: number;
        pending: number;
        last_push?: string | null;
      };
    }>("/products/shopify/ingestion-status"),
  syncShopifyPushHistoryToSheet: (data: { date?: string } = {}) =>
    request<{ success: boolean; synced: number; date: string; message: string }>("/products/shopify/push-history/sync-sheet", { method: "POST", body: JSON.stringify(data), timeoutMs: 180000 }),
  logPushHistoryEntry: (data: {
    style_number: string;
    admin_link?: string;
    action_type?: string;
    status?: string;
    result_message: string;
    store?: string;
    pushed_by?: string;
    sync_fields?: Partial<Record<"stock" | "retail" | "wholesale" | "google_label" | "tags", string | number | string[]>>;
    store_results?: Array<{
      store: string;
      status: "synced" | "failed" | "missing" | "pending";
      fields?: string[];
      message?: string;
    }>;
  }) =>
    request<{ success: boolean }>("/products/shopify/push-history/log", { method: "POST", body: JSON.stringify(data) }),
  processQueue: () => request("/products/shopify/process-queue", { method: "POST" }),

  // Approval
  updateApproval: (data: { style_number: string; approval: string; row_index: number }) =>
    request("/products/approval", { method: "PUT", body: JSON.stringify(data) }),

  // Product analytics (pageview chart in card)
  getProductPageviewsForStyle: async (style: string, days = 7, live = false, store?: string) => {
    const res = await request<{ data: any[]; source: string; error?: string }>(
      `/products/analytics/${encodeURIComponent(style)}?days=${days}${live ? "&live=true" : ""}${store ? `&store=${encodeURIComponent(store)}` : ""}`
    );
    // Backend now returns {data, source, error?}
    if (res && typeof res === "object" && "data" in res) {
      if (res.error) console.warn(`[GA4] ${style}: ${res.error} (source=${res.source})`);
      return res.data;
    }
    // Backwards compat: if backend returns bare array
    return res as any;
  },

  getCollectionGa4Chart: (url: string, days = 30) =>
    request<{ points: Array<{ date: string; views?: number }>; start_date?: string; end_date?: string }>(
      `/collections/ga4-chart?url=${encodeURIComponent(url)}&days=${days}`,
    ),

  // Daily sold data (Shopify live)
  getDailySold: (style: string, days = 7, live = false, store?: string) => {
    const qs = new URLSearchParams({ days: String(days) });
    if (live) qs.set("live", "true");
    if (store) qs.set("store", store);
    return request<{ daily: { date: string; sold: number }[]; by_sku?: Record<string, number> }>(
      `/products/sold-daily/${encodeURIComponent(style)}?${qs.toString()}`
    );
  },
  getFaireDailySold: (style: string, days = 7) =>
    request<{ daily: { date: string; sold: number }[]; by_sku?: Record<string, number>; source?: string }>(
      `/products/faire-sold-daily/${encodeURIComponent(style)}?days=${days}`
    ),
  getDailyReturns: (style: string, days = 7) =>
    request<{ daily: { date: string; returns: number }[]; source?: string; error?: string }>(
      `/products/returns-daily/${encodeURIComponent(style)}?days=${days}`,
      { timeoutMs: 120000 },
    ),

  // Per-SKU sold data (Shopify live)
  getSkuSold: (style: string, days = 30, store?: string) => {
    const qs = new URLSearchParams({ days: String(days) });
    if (store) qs.set("store", store);
    return request<Record<string, number>>(
      `/products/sku-sold/${encodeURIComponent(style)}?${qs.toString()}`
    );
  },

  // Variant sync — now with store param
  syncVariants: (style: string, store: string = "tdo") =>
    request(`/products/sync-variants/${encodeURIComponent(style)}?store=${store}`, { method: "POST" }),

  // Content
  getContentDashboard: () => request("/content/dashboard-data"),
  getContentPipeline: () => request("/content/pipeline"),
  getWorkLogs: () => request("/content/work-logs"),
  addWorkLog: (data: Record<string, unknown>) =>
    request("/content/work-logs", { method: "POST", body: JSON.stringify(data) }),
  getSopTemplateSheet: (tab?: string) =>
    request<{
      spreadsheet_id: string;
      sheet_gid: number;
      sheet_title: string;
      headers: string[];
      rows: { sheet_row: number; values: string[] }[];
    }>(`/sop-template/sheet${tab ? `?tab=${encodeURIComponent(tab)}` : ""}`),

  // ── SOP (Listings SOP) ──────────────────────────────────────
  getSopSheet: (params?: { date?: string; refresh?: boolean }) => {
    const query = new URLSearchParams();
    if (params?.date) query.set("date", params.date);
    if (params?.refresh) query.set("refresh", "1");
    const qs = query.toString();
    return request<SopSheetResponse>(`/sop/sheet${qs ? `?${qs}` : ""}`);
  },
  /** Wholesale Customer Service — same response shape as getSopSheet, so the
   *  SOP table renders it unchanged. */
  getWholesaleCsSheet: (params?: { date?: string; refresh?: boolean }) => {
    const query = new URLSearchParams();
    if (params?.date) query.set("date", params.date);
    if (params?.refresh) query.set("refresh", "1");
    const qs = query.toString();
    return request<SopSheetResponse>(`/sop/wholesale-cs/sheet${qs ? `?${qs}` : ""}`);
  },
  /** SOP Activity — server-held daily counts and per-row owner. */
  getSopActivityState: (key: string, start: string, end: string) =>
    request<{ counts: { row_key: string; day: string; count: number }[]; owners: Record<string, string>; frequencies?: Record<string, string>; priorities?: Record<string, string>; notes?: Record<string, string>; agent_notes?: Record<string, string> }>(
      `/sop/activity/state?key=${encodeURIComponent(key)}&start=${start}&end=${end}`),
  saveSopActivityDaily: (data: { sop_task_key: string; row_key: string; day: string; count: number }) =>
    request<{ success: boolean; count: number }>("/sop/activity/daily", { method: "POST", body: JSON.stringify(data) }),
  saveSopActivityOwner: (data: { sop_task_key: string; row_key: string; owner?: string; frequency?: string; priority?: string; notes?: string; agent_notes?: string; spot_checker?: string; description?: string; escalation_owner?: string }) =>
    request<{ success: boolean; owner?: string; frequency?: string; priority?: string; notes?: string; agent_notes?: string; spot_checker?: string; description?: string; escalation_owner?: string }>("/sop/activity/owner", { method: "POST", body: JSON.stringify(data) }),
  getSopActivityLog: (key: string) =>
    request<{ id: number; row_key: string; task_name: string; activity_date: string; assigned: string; frequency: string; priority: string; notes: string; created_at: string }[]>(`/sop/activity/log?key=${encodeURIComponent(key)}`),
  createSopActivityLog: (data: { sop_task_key: string; row_key: string; task_name: string; activity_date: string; assigned: string; frequency: string; priority: string; notes: string }) =>
    request<{ id: number; row_key: string; task_name: string; activity_date: string; assigned: string; frequency: string; priority: string; notes: string; created_at: string }>("/sop/activity/log", { method: "POST", body: JSON.stringify(data) }),
  setSopDailyStatus: (data: { task: string; subtask?: string; status: string; date?: string }) =>
    request<{ ok: boolean; date: string; status: string }>("/sop/daily/status", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  editSopCell: (data: { sheet_row: number; field: string; value: string; tab?: string }) =>
    request<{ ok: boolean; cell: string; value: string }>("/sop/cell", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  setSopCell: (data: { sheet_row: number; field: string; value: string; tab?: string }) =>
    request<{ ok: boolean; cell: string; value: string }>("/sop/cell", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  createSopTask: (data: { task: string; description?: string; owner?: string; often?: string; length?: string; spot_checker?: string }) =>
    request<{ ok: boolean; task: any }>("/sop/task", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  getSopConnection: () =>
    request<{ spreadsheet_id: string; sheet_tab: string; google_sheet_url: string; connected: boolean; source: string }>("/sop/connection"),

  // ── TDO SOP Responsibility Tracker ──────────────────────────
  getTdoSopSheet: (params?: { owner?: string; doer?: string; department?: string; frequency?: string; week_start?: string; refresh?: boolean; page?: number; page_size?: number; q?: string }) => {
    const qs = params
      ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(params)
            .filter(([_, v]) => v !== "" && v !== undefined && v !== null && v !== false)
            .map(([k, v]) => [k, String(v)])
        ) as Record<string, string>
      ).toString()
      : "";
    return request<{
      spreadsheet_id: string;
      headers: string[];
      rows: { sheet_row: number; values: string[] }[];
      total?: number;
      page?: number;
      page_size?: number;
      synced_at?: string | null;
      warning?: string;
      filters: { owners: string[]; doers: string[]; departments: string[]; frequencies: string[] };
      cs_metrics?: any[];
      cs_week_days?: { date: string; weekday: string; short: string }[];
    }>(`/tdo-sop/sheet${qs}`, { timeoutMs: 120000 });
  },
  getTdoSopPriorities: () =>
    request<{ priorities: Record<string, string> }>("/tdo-sop/priorities"),
  updateTdoSopPriority: (data: { task_key: string; priority: string }) =>
    request<{ ok: boolean; task_key: string; priority: string }>("/tdo-sop/priority", {
      method: "PUT",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  updateTdoSopCell: (data: { sheet_row: number; col_index: number; value: string }) =>
    request<{ ok: boolean; cell: string; value: string }>("/tdo-sop/cell", {
      method: "PUT",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  updateTdoSopTextCell: (data: { sheet_row: number; col_index: number; value: string }) =>
    request<{ ok: boolean; cell: string; value: string }>("/tdo-sop/text-cell", {
      method: "PUT",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  // ── TDO SOP · AI Team sheet ──────────────────────────────────
  getAiTeamSheet: (params?: { owner?: string; frequency?: string; refresh?: boolean }) => {
    const qs = params
      ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(params)
            .filter(([_, v]) => v !== "" && v !== undefined && v !== null && v !== false)
            .map(([k, v]) => [k, String(v)])
        ) as Record<string, string>
      ).toString()
      : "";
    return request<{
      spreadsheet_id: string;
      sheet_tab: string;
      headers: string[];
      rows: { sheet_row: number; values: string[] }[];
      filters: { owners: string[]; frequencies: string[] };
    }>(`/tdo-sop/ai-team${qs}`, { timeoutMs: 120000 });
  },
  updateAiTeamCell: (data: { sheet_row: number; col_index: number; value: string }) =>
    request<{ ok: boolean; cell: string; value: string }>("/tdo-sop/ai-team/cell", {
      method: "PUT",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  addAiTeamRow: (data?: { task?: string; owner?: string; changes_required?: string; links?: string; frequency?: string; notes?: string }) =>
    request<{ ok: boolean; sheet_row: number }>("/tdo-sop/ai-team/row", {
      method: "POST",
      timeoutMs: 120000,
      body: JSON.stringify(data || {}),
    }),
  deleteAiTeamRow: (data: { sheet_row: number }) =>
    request<{ ok: boolean; deleted_row: number }>("/tdo-sop/ai-team/row/delete", {
      method: "POST",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  // ── TDO SOP · Customer Service insights (Freshdesk Manager Log) ──
  getCsInsights: (params?: { refresh?: boolean; days?: number; date_from?: string; date_to?: string }) => {
    const qs = params
      ? new URLSearchParams(
        Object.fromEntries(
          Object.entries(params)
            .filter(([_, v]) => v !== '' && v !== undefined && v !== null && v !== false)
            .map(([k, v]) => [k, String(v)])
        ) as Record<string, string>
      ).toString()
      : '';
    return request<{
      spreadsheet_id: string;
      common_issues: { category: string; count: number }[];
      common_issues_total: number;
      common_issues_run: string;
      repeat_questions: { rank: number; category: string; question: string; answer: string; count: number }[];
      repeat_questions_run: string;
      issues_columns?: { name: string; col_index: number; letter?: string }[];
      issues: { run_timestamp: string; date: string; tag: string; item: string; cause: string; suggested_fix: string; ticket_link: string; status: string; values?: string[];[key: string]: any }[];
      issues_run: string;
    }>('/tdo-sop/cs-insights' + (qs ? '?' + qs : ''), { timeoutMs: 120000 });
  },
  // ── TDO SOP · daily hourly work log ───────────────────────────
  getTdoHourlySheet: (params: { date: string; refresh?: boolean }) => {
    const query = new URLSearchParams({ date: params.date });
    if (params.refresh) query.set("refresh", "true");
    return request<TdoHourlySheetResponse>(`/tdo-sop/hourly?${query.toString()}`, {
      timeoutMs: 120000,
    });
  },
  updateTdoHourlyCell: (data: { sheet_row: number; employee_id: number | null; col_index: number; value: string; work_date: string }) =>
    request<{ ok: boolean; cell: string; value: string }>("/tdo-sop/hourly/cell", {
      method: "PUT",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  deleteTdoHourlyRow: (data: { sheet_row: number; employee_id: number | null; work_date: string }) =>
    request<{ ok: boolean; deleted_row: number; work_date: string }>("/tdo-sop/hourly/row/delete", {
      method: "POST",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  addTdoHourlyRow: (data: { employee_id?: number | null; employee_name?: string; work_date: string }) =>
    request<{ ok: boolean; employee_id: number | null; work_date: string }>("/tdo-sop/hourly/row", {
      method: "POST",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  getEmployeeRankingReviews: (reviewDate: string) =>
    request<TdoEmployeeRankingReviewResponse>(`/tdo-sop/employee-ranking-reviews?review_date=${encodeURIComponent(reviewDate)}`, {
      timeoutMs: 120000,
    }),
  updateEmployeeRankingReview: (data: TdoEmployeeRankingReview) =>
    request<{ ok: boolean; review: TdoEmployeeRankingReview }>("/tdo-sop/employee-ranking-reviews", {
      method: "PUT",
      timeoutMs: 120000,
      body: JSON.stringify(data),
    }),
  // ── Customer Service Dashboard (CEO weekly tracker) ──
  getCsDashboardWeek: (weekStart?: string, department?: string, refresh = false) => {
    const p = new URLSearchParams();
    if (weekStart) p.set("week_start", weekStart);
    if (department) p.set("department", department);
    if (refresh) p.set("refresh", "true");
    const s = p.toString();
    return request<{
      week_start: string;
      week_end: string;
      days: { date: string; weekday: string; short: string }[];
      department: string;
      metrics: {
        key: string;
        label: string;
        type: "data" | "checkbox" | "blank";
        status: string;
        note: string;
        department: string;
        days: { date: string; value: number | null; checked: boolean | null }[];
        total: number | null;
      }[];
    }>(`/cs-dashboard/week${s ? "?" + s : ""}`, { timeoutMs: 90000 });
  },
  getCsDashboardDepartments: () =>
    request<{ departments: string[] }>("/cs-dashboard/departments"),
  updateCsDashboardCheckbox: (data: { metric_key: string; day: string; checked: boolean }) =>
    request<{ ok: boolean; metric_key: string; day: string; checked: boolean }>("/cs-dashboard/checkbox", {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  getCsDashboardTickets: (day: string) =>
    request<{ day: string; count: number; tickets: { id: number; subject: string; status_label: string; agent_name: string; created: string; resolved: string; closed: string }[] }>(`/cs-dashboard/tickets?day=${encodeURIComponent(day)}`),

  // Pull content_data fresh from the Google Sheet (primary data path).
  syncContentFromSheet: () =>
    request(`/content/data/sync`, { method: "POST" }),

  // Backfill AI/Human detection for content rows, optionally scoped by date.
  backfillAiHumanDetection: (params?: { date_from?: string; date_to?: string; overwrite?: boolean }) => {
    const qs = params
      ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(params).filter(([_, v]) => v !== "" && v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)])
        )
      ).toString()
      : "";
    return request<{ total?: number; detected: number; unknown: number; failed: number; skipped: number }>(
      `/content/reviews/backfill-ai-human${qs}`, { method: "POST" });
  },

  // Content pipeline (from content_data table)
  listContentData: (params?: {
    date_from?: string; date_to?: string;
    employee?: string; type?: string; status?: string;
    search?: string;
    date_sort?: "asc" | "desc" | "";
    pageviews_sort?: "asc" | "desc" | "";
    impr_clicks_sort?: "asc" | "desc" | "";
    avg_time_sort?: "asc" | "desc" | "";
    health_score_sort?: "asc" | "desc" | "";
    revenue_sort?: "asc" | "desc" | "";
    semrush_volume_sort?: "asc" | "desc" | "";
    semrush_position_sort?: "asc" | "desc" | "";
    page?: number; per_page?: number;
    include_metrics?: boolean;
  }) => {
    const qs = params
      ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(params).filter(([_, v]) => v !== "" && v !== undefined && v !== null)
        ) as Record<string, string>
      ).toString()
      : "";
    return request(`/content/data${qs}`);
  },

  getContentDailyQuota: (params?: { date?: string; date_from?: string; date_to?: string; employee?: string }) => {
    const qs = params
      ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(params).filter(([_, v]) => v !== "" && v !== undefined && v !== null)
        ) as Record<string, string>
      ).toString()
      : "";
    return request<{
      date: string;
      date_from?: string;
      date_to?: string;
      period_days?: number;
      preferred_date?: string;
      using_fallback_date?: boolean;
      employee: string | null;
      employees: string[];
      items: { type: string; target: number; daily_target?: number; done: number; remaining: number; pct: number }[];
      blog_history?: { date: string; done: number; target: number }[];
      totals: { target: number; done: number; remaining: number; pct: number };
    }>(`/content/daily-quota${qs}`);
  },
  getContentSummaryKpis: (params?: { date_from?: string; date_to?: string; employee?: string }) => {
    const qs = params
      ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(params).filter(([_, v]) => v !== "" && v !== undefined && v !== null)
        ) as Record<string, string>
      ).toString()
      : "";
    return request<{
      date_from: string;
      date_to: string;
      days: number;
      blogs: { posted: number; target: number; views: number };
      collections: { posted: number; target: number; views: number };
      total_views: number;
      ai_human: {
        reviewed: number;
        avg_ai_pct: number | null;
        avg_human_pct: number | null;
        views: Record<string, number>;
        counts: Record<string, number>;
      };
      health_score: { avg: number | null; reviewed: number };
      view_winner: { label: string; views: number };
      top_content: { title: string; url: string; type: string; views: number; ai_human?: string | null } | null;
      summary: string;
    }>(`/content/summary-kpis${qs}`);
  },
  getKlaviyoCustomerIntelligence: (params?: { start_date?: string; end_date?: string; include_ai?: boolean }) => {
    const qs = params
      ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(params)
            .filter(([_, v]) => v !== "" && v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)])
        ) as Record<string, string>
      ).toString()
      : "";
    return request<KlaviyoCustomerIntelligence>(`/klaviyo/customer-intelligence${qs}`);
  },

  getContentBlogRevenueOrders: (params: { url: string; date_from?: string; date_to?: string; days?: number }) => {
    const qs = new URLSearchParams(
      Object.fromEntries(
        Object.entries(params).filter(([_, v]) => v !== "" && v !== undefined && v !== null)
      ) as Record<string, string>
    ).toString();
    return request<{
      url: string;
      path: string;
      total_revenue: number;
      total_orders: number;
      orders: Array<{
        store: string;
        order_id: string;
        order_name: string;
        created_at: string;
        customer_name: string;
        customer_email: string;
        revenue: number;
        currency: string;
        items: Array<{ title: string; sku: string; quantity: number; price: number }>;
      }>;
      error?: string;
    }>(`/content/blog-revenue-orders?${qs}`);
  },

  // AI content review
  triggerContentReview: (id: number) =>
    request(`/content/${id}/review`, { method: "POST" }),
  autoBackfillReviews: () =>
    request(`/content/reviews/auto-backfill`, { method: "POST" }),
  getContentReview: (id: number) =>
    request(`/content/${id}/review`),
  listContentReviews: (params?: {
    status?: string; type?: string; team?: string;
    date_from?: string; date_to?: string;
    limit?: number;
  }) => {
    const qs = params
      ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(params).filter(([_, v]) => v !== "" && v !== undefined && v !== null)
        ) as Record<string, string>
      ).toString()
      : "";
    return request(`/content/reviews${qs}`);
  },

  // Reports — day-level department × employee report
  getDepartmentReport: (department: string, dateFrom?: string, dateTo?: string) => {
    const qs = new URLSearchParams({ department });
    if (dateFrom) qs.set("date_from", dateFrom);
    if (dateTo) qs.set("date_to", dateTo);
    return request<{
      department: string;
      date: string | null;
      date_from?: string | null;
      date_to?: string | null;
      available_dates: string[];
      summary?: {
        total: number;
        posted: number;
        changed: number;
        pending: number;
        reviewed: number;
        days: {
          date: string;
          total: number;
          posted: number;
          changed: number;
          pending: number;
          reviewed: number;
          categories: {
            category: string;
            total: number;
            posted: number;
            changed: number;
            pending: number;
            reviewed: number;
          }[];
        }[];
      };
      employees: {
        id: string;
        name: string;
        role: string;
        totals: {
          reviewed_count: number;
          avg_score: number;
          avg_grade?: string | null;
          posted: number;
          changed: number;
          pending: number;
          recommendations: Record<string, number>;
          top_recommendation?: string | null;
          subscores_avg: Record<string, number>;
          top_issues: string[];
          top_audits: string[];
        };
        tasks: {
          id: string;
          title: string;
          type: string;
          status?: string;
          completion_pct: number;
          assigned_on?: string;
          due_on?: string;
          link?: string | null;
          ai_issues?: { category: string; severity: "low" | "medium" | "high"; message: string; location?: string | null }[] | null;
          audits?: { area: string; score: number; improvement: string }[] | null;
          review?: {
            score: number;
            grade?: string | null;
            recommendation?: string | null;
            strengths?: string[];
            summary?: string;
          } | null;
        }[];
      }[];
    }>(`/content/reports?${qs.toString()}`);
  },

  // Blog topics — AI-generated, Google Trends + Claude
  listBlogTopics: (limit = 30, status?: string) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (status) qs.set("status", status);
    return request<{ id: number; title: string; reason: string; category: string; trending_keyword: string; status: string; created_at: string }[]>(
      `/content/blog-topics?${qs.toString()}`
    );
  },
  generateBlogTopics: (count = 5, custom_keywords?: string[], trend_queries?: { query: string; increase: number }[]) =>
    request<{
      topics: { id: number; title: string; reason: string; category: string; trending_keyword: string; status?: string }[];
      top_queries: string[];
      rising_queries: string[];
      trend_sources?: { keyword: string; google_trends_url?: string }[];
      count: number;
      _meta?: { model: string; input_tokens: number; output_tokens: number };
    }>(`/content/blog-topics/generate?count=${count}`, {
      method: "POST",
      body: custom_keywords || trend_queries ? JSON.stringify({ custom_keywords, trend_queries, count }) : undefined,
    }),
  updateBlogTopicStatus: (id: number, status: string) =>
    request<{ id: number; status: string }>(
      `/content/blog-topics/${id}/status`,
      { method: "POST", body: JSON.stringify({ status }) }
    ),
  getTrendingBlogPosts: (limit = 4, force = false, useAi = true) =>
    request<{
      posts: { title: string; ai_title?: string; url: string; source: string; source_url: string; published_date: string | null }[];
      scraped_at: string;
      errors: Record<string, string>;
    }>(`/content/blog-topics/trending-scrape?days=${limit}&refresh=${force}&ai=${useAi}`),

  // GA4 pageviews for a single content URL, ending at end_date (Reports task chart)
  getUrlPageviews: (url: string, endDate: string, days = 14) => {
    const qs = new URLSearchParams({ url, end_date: endDate, days: String(days) });
    return request<{
      url: string;
      end_date: string;
      days: number;
      data: { date: string; pageviews: number; sessions: number; users: number }[];
      source: string;
      error?: string;
    }>(`/content/url-pageviews?${qs.toString()}`);
  },

  // Analytics
  getPageviews: (days = 30, url?: string) => {
    const qs = url ? `?days=${days}&url=${encodeURIComponent(url)}` : `?days=${days}`;
    return request(`/analytics/pageviews${qs}`);
  },
  getTopPages: (days = 30) => request(`/analytics/top-pages?days=${days}`),
  getAnalyticsSummary: (days = 30) => request(`/analytics/summary?days=${days}`),
  syncAnalytics: (days = 30) =>
    request(`/analytics/sync?days=${days}`, { method: "POST" }),

  // Analytics — blog insights (Add-on Analytics tab)
  syncBlogsFromGA4: (days = 30) =>
    request<{ blogs_synced: number; rows_written: number; days: number; source: string }>(
      `/analytics/sync-blogs?days=${days}`, { method: "POST" }
    ),
  getTopBlogs: (days = 30, limit = 5) =>
    request(`/analytics/top-blogs?days=${days}&limit=${limit}`),
  getBlogInsights: (days = 30, top = 5) =>
    request(`/analytics/blog-insights?days=${days}&top=${top}`),
  getBlogSnapshot: (days = 30, top = 5) =>
    request(`/analytics/blog-snapshot?days=${days}&top=${top}`),
  generateBlogInsightsAI: (days = 30, top = 5, force = false) =>
    request(`/analytics/blog-insights-ai?days=${days}&top=${top}&force=${force}`, { method: "POST" }),
  getCachedBlogInsightsAI: (days = 30, top = 5) =>
    request(`/analytics/blog-insights-ai/cached?days=${days}&top=${top}`),

  // Ads (read queries moved to RTK Query — store/adsApi.ts)
  // Keeping diagnose-events (diagnostic tool, not cached)
  getAdsDiagnoseEvents: (start?: string, end?: string) => {
    const qs = new URLSearchParams();
    if (start) qs.set("start", start);
    if (end) qs.set("end", end);
    const tail = qs.toString() ? `?${qs.toString()}` : "";
    return request(`/ads/diagnose-events${tail}`);
  },

  // Admin
  // Weekly Ooma call review. `refresh` bypasses the server-side cache.
  getMissedCalls: (refresh = false) =>
    request(`/missed-calls${refresh ? "?refresh=true" : ""}`),

  // ── Chargeback Risk ──
  // The queue is cached server-side; everything under /order and /ticket is a
  // live call against Shopify or Freshdesk and is never cached.
  getChargebackRisk: (refresh = false) =>
    request(`/chargeback-risk${refresh ? "?refresh=true" : ""}`),
  getChargebackOrder: (orderNumber: string) =>
    request(`/chargeback-risk/order/${encodeURIComponent(orderNumber)}`),
  getChargebackTimeline: (orderNumber: string) =>
    request(`/chargeback-risk/order/${encodeURIComponent(orderNumber)}/timeline`),
  postChargebackNote: (orderNumber: string, note: string) =>
    request(`/chargeback-risk/order/${encodeURIComponent(orderNumber)}/note`, {
      method: "POST", body: JSON.stringify({ note }),
    }),
  calculateChargebackRefund: (orderNumber: string, body: unknown) =>
    request(`/chargeback-risk/order/${encodeURIComponent(orderNumber)}/refund/calculate`, {
      method: "POST", body: JSON.stringify(body),
    }),
  createChargebackRefund: (orderNumber: string, body: unknown) =>
    request(`/chargeback-risk/order/${encodeURIComponent(orderNumber)}/refund`, {
      method: "POST", body: JSON.stringify(body),
    }),
  getChargebackTracking: (orderNumber: string) =>
    request(`/chargeback-risk/order/${encodeURIComponent(orderNumber)}/tracking`),
  getChargebackAssignees: () => request(`/chargeback-risk/assignees`),
  setChargebackAssignment: (orderNumber: string, assignee: string, note = "") =>
    request(`/chargeback-risk/order/${encodeURIComponent(orderNumber)}/assignment`, {
      method: "PUT", body: JSON.stringify({ assignee, note }),
    }),
  clearChargebackAssignment: (orderNumber: string) =>
    request(`/chargeback-risk/order/${encodeURIComponent(orderNumber)}/assignment`, {
      method: "DELETE",
    }),
  // ── ShipStation Exception Queue ────────────────────────────
  getShipStationExceptions: () =>
    request<ShipStationExceptionsPayload>(`/shipstation-exceptions/exceptions`),
  getShipStationPolicy: () => request<ShipStationPolicyResponse>("/shipstation-exceptions/policy"),
  saveShipStationPolicy: (policy: Omit<ShipStationPolicy, "auto_reconcile_enabled">, revision: number) =>
    request<ShipStationPolicyResponse>(`/shipstation-exceptions/policy?expected_revision=${revision}`, { method: "PUT", body: JSON.stringify(policy) }),
  getShipStationReconciliationPreview: () => request<ShipStationReconciliationPreview>("/shipstation-exceptions/reconciliation/preview"),
  confirmShipStationReconciliation: () => request<ShipStationReconciliationPreview>("/shipstation-exceptions/reconciliation/confirm", { method: "POST" }),
  refreshShipStationExceptions: () =>
    request<ShipStationExceptionsPayload & { success: boolean; total: number; message: string }>(
      `/shipstation-exceptions/refresh`, { method: "POST", timeoutMs: 120000 },
    ),
  setShipStationAssignment: (
    orderNumber: string,
    body: ShipStationWorkflowUpdate,
  ) =>
    request<ShipStationExceptionAssignment>(
      `/shipstation-exceptions/exceptions/${encodeURIComponent(orderNumber)}/assignee`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),
  bulkSetShipStationAssignment: (
    orders: ShipStationOrderIdentity[] | string[],
    body: Omit<ShipStationWorkflowUpdate, "store">,
  ) =>
    request<ShipStationExceptionAssignment[]>(`/shipstation-exceptions/exceptions/bulk-assign`, {
      method: "POST",
      body: JSON.stringify({
        ...(typeof orders[0] === "string" ? { order_numbers: orders } : { orders }),
        ...body,
      }),
    }),
  getShipStationHistory: (orderNumber: string, store: string) =>
    request<{ events: ShipStationActivityEvent[] }>(
      `/shipstation-exceptions/exceptions/${encodeURIComponent(orderNumber)}/history?store=${encodeURIComponent(store)}`,
    ),

  // ── Wholesale OOS ──────────────────────────────────────────
  getWholesaleOos: (refresh = false) =>
    request(`/wholesale-oos${refresh ? "?refresh=true" : ""}`),
  getWholesaleOosOrder: (sheetRow: number) =>
    request(`/wholesale-oos/order/${sheetRow}`),
  getWholesaleOosInventory: (sku: string, stores = "", refresh = false) =>
    request(
      `/wholesale-oos/inventory?sku=${encodeURIComponent(sku)}` +
      `${stores ? `&stores=${encodeURIComponent(stores)}` : ""}` +
      `${refresh ? "&refresh=true" : ""}`,
    ),
  getWholesaleOosShopifyOrder: (sheetRow: number) =>
    request(`/wholesale-oos/order/${sheetRow}/shopify`),
  postWholesaleOosShopifyNote: (sheetRow: number, note: string) =>
    request(`/wholesale-oos/order/${sheetRow}/shopify/note`, {
      method: "POST", body: JSON.stringify({ note }),
    }),
  addWholesaleOosShopifyItem: (
    sheetRow: number,
    body: {
      variant_id: string;
      quantity: number;
      expected_order_id: string;
      notify_customer?: boolean;
      staff_note?: string;
    },
  ) =>
    request(`/wholesale-oos/order/${sheetRow}/shopify/add-item`, {
      method: "POST", body: JSON.stringify(body),
    }),
  setWholesaleOosDecision: (sheetRow: number, body: unknown) =>
    request(`/wholesale-oos/order/${sheetRow}/decision`, {
      method: "PUT", body: JSON.stringify(body),
    }),
  getWholesaleOosAssignees: () => request(`/wholesale-oos/assignees`),
  setWholesaleOosAssignment: (
    sheetRow: number,
    assignee: string,
    note = "",
    extra: { assignee_id?: number | null; create_task?: boolean; deadline?: string } = {},
  ) =>
    request(`/wholesale-oos/order/${sheetRow}/assignment`, {
      method: "PUT", body: JSON.stringify({ assignee, note, ...extra }),
    }),
  clearWholesaleOosAssignment: (sheetRow: number) =>
    request(`/wholesale-oos/order/${sheetRow}/assignment`, { method: "DELETE" }),

  getChargebackTicket: (ticketId: number) =>
    request(`/chargeback-risk/ticket/${ticketId}`),
  postChargebackTicketNote: (ticketId: number, body: string, reply = false) =>
    request(`/chargeback-risk/ticket/${ticketId}/note`, {
      method: "POST", body: JSON.stringify({ body, reply }),
    }),
  setChargebackTicketStatus: (ticketId: number, status: number) =>
    request(`/chargeback-risk/ticket/${ticketId}/status`, {
      method: "PUT", body: JSON.stringify({ status }),
    }),
  getVisibility: () => request<VisibilityUserRules[]>("/admin/visibility"),
  getPermissionCatalog: () => request<{ sections: string[]; view_fields: Record<string, string[]>; features?: Record<string, DashboardFeature[]> }>("/admin/permission-catalog"),
  updateVisibility: (rules: unknown[]) =>
    request("/admin/visibility", { method: "PUT", body: JSON.stringify({ rules }) }),
  getMySections: () => request("/admin/my-sections", { timeoutMs: 15000 }),
  getStores: () => request("/admin/stores"),
  refreshTokens: (storeName?: string) => request<{ success: boolean; results: { store_name: string; success: boolean; error?: string }[] }>(
    `/admin/stores/refresh-tokens${storeName ? `?store_name=${encodeURIComponent(storeName)}` : ""}`, { method: "POST" }),
  getSyncLog: (limit = 50, offset = 0) => request<any[]>(`/admin/sync-log?limit=${limit}&offset=${offset}`),

  forceSyncProducts: () => request("/products/sync?force=true", { method: "POST" }),

  // ── Customer Service ───────────────────────────────────────
  csSync: (lookback_days?: number) => {
    const qs = lookback_days ? `?lookback_days=${lookback_days}` : "";
    return request<{ queued: boolean; message: string }>(
      `/customer-service/sync${qs}`, { method: "POST" }
    );
  },
  csSyncStatus: () => request<{
    last_sync: {
      id: number; sync_type: string; status: string;
      tickets_imported: number; agents_imported: number;
      error?: string; started_at: string; completed_at?: string;
    } | null;
  }>("/customer-service/sync/status"),
  csTicketLogSheet: (params: { limit?: number; days?: number; date_from?: string; date_to?: string } = { limit: 100 }) => {
    const filtered: Record<string, string> = { limit: String(params.limit ?? 100) };
    for (const [k, v] of Object.entries(params)) {
      if (k !== "limit" && v !== undefined && v !== "") filtered[k] = String(v);
    }
    const qs = new URLSearchParams(filtered).toString();
    return request<{
      headers: string[];
      rows: Record<string, string | number>[];
    }>(`/customer-service/ticket-log-sheet?${qs}`);
  },
  csOverview: (params: { days?: number; date_from?: string; date_to?: string } = { days: 30 }) => {
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") filtered[k] = String(v);
    const qs = new URLSearchParams(filtered).toString();
    return request<{
      window_days: number;
      kpis: {
        total_tickets: number; solved_tickets: number; open_tickets: number;
        avg_first_response_secs: number | null;
        avg_resolution_secs: number | null;
        csat_score: number | null;
        csat_source: "freshdesk" | "ai-sentiment" | null;
        csat_sample_size: number;
        active_agents: number; solved_today: number; tickets_today: number;
      };
      trend: { date: string; count: number }[];
      response_time_trend: {
        date: string;
        first_response_clock_mins: number | null;
        resolution_clock_mins: number | null;
        first_response_count: number;
        resolution_count: number;
      }[];
    }>(`/customer-service/overview?${qs}`);
  },
  csEmployees: (params: { days?: number; date_from?: string; date_to?: string } = { days: 30 }) => {
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") filtered[k] = String(v);
    const qs = new URLSearchParams(filtered).toString();
    return request<{
      window_days: number;
      employees: {
        agent_id: number; name: string; email: string;
        avatar_url: string | null; active: boolean;
        total_assigned: number; resolved: number; open: number;
        avg_first_response_secs: number | null;
        avg_resolution_secs: number | null;
        csat_score: number | null;
        csat_source: "freshdesk" | "ai-sentiment" | null;
        csat_sample_size: number;
        resolution_rate: number; escalation_rate: number;
      }[];
    }>(`/customer-service/employees?${qs}`);
  },
  csEstimateCsatEmployees: (days = 30) => request<{
    per_agent: { name: string; csat_score: number; sample_count: number; confidence: "low" | "medium" | "high" }[];
    rationale?: string;
    source: "ai-sentiment";
    window_days: number;
    _meta?: Record<string, unknown>;
  }>(`/customer-service/csat-estimate-employees?days=${days}`, { method: "POST" }),
  csEstimateCsat: (days = 30) => request<{
    csat_score: number; sample_count: number;
    breakdown: { satisfied: number; neutral: number; unsatisfied: number };
    confidence: "low" | "medium" | "high";
    rationale: string;
    source: "ai-sentiment";
    window_days: number;
    _meta?: Record<string, unknown>;
  }>(`/customer-service/csat-estimate?days=${days}`, { method: "POST" }),
  csTickets: (params: {
    days?: number; date_from?: string; date_to?: string;
    status?: number; priority?: number;
    category?: string; agent_id?: number; source?: number;
    exclude_tags?: string; group_name?: string;
    support_email?: string;
    sort?: "all" | "by-category" | "by-priority" | "peak-hours"
    | "daily-trends" | "resolution-trends" | "most-escalated"
    | "opened_desc" | "opened_asc" | "closed_desc" | "closed_asc";
    limit?: number; offset?: number;
  } = {}) => {
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") filtered[k] = String(v);
    }
    const qs = new URLSearchParams(filtered).toString();
    return request<{
      total: number; limit: number; offset: number;
      tickets: {
        id: number; subject: string;
        status: number; status_label: string;
        priority_label: string; category: string | null;
        agent_name: string | null;
        created_at: string;
        resolved_at: string | null;
        closed_at: string | null;
        first_response_secs: number | null;
        resolution_secs: number | null;
        requester_email: string | null;
        support_email: string | null;
        group_name: string | null;
        tags: string | null;
        source: number | null;
      }[];
    }>(`/customer-service/tickets?${qs}`);
  },
  csTicketConversations: (ticketId: number, forceRefresh = false) =>
    request<{
      ticket_id: number;
      from_cache: boolean;
      conversations: {
        id: number; ticket_id: number;
        is_agent: boolean; author_name: string;
        body_text: string; created_at: string;
        incoming: boolean;
      }[];
    }>(`/customer-service/tickets/${ticketId}/conversations${forceRefresh ? '?force_refresh=true' : ''}`),
  csReplyToTicket: (ticketId: number, body: string) =>
    request<{ ticket_id: number; sent: boolean }>(`/customer-service/tickets/${ticketId}/reply`, {
      method: "POST",
      body: JSON.stringify({ body }),
    }),
  csUpdateTicket: (ticketId: number, patch: { status?: number; priority?: number }) =>
    request<{
      ticket: {
        id: number; subject: string; status: number; status_label: string;
        priority_label: string; category: string | null; agent_name: string | null;
        created_at: string; resolved_at: string | null; closed_at: string | null;
        first_response_secs: number | null; resolution_secs: number | null;
        requester_email: string | null; support_email: string | null;
        group_name: string | null; tags: string | null; source: number | null;
      }
    }>(`/customer-service/tickets/${ticketId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  csGroupNames: () => request<string[]>("/customer-service/group-names"),
  csSupportEmails: () => request<string[]>("/customer-service/support-emails"),
  csCategories: (params: { days?: number; date_from?: string; date_to?: string } = { days: 30 }) => {
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") filtered[k] = String(v);
    const qs = new URLSearchParams(filtered).toString();
    return request<{ category: string; count: number }[]>(`/customer-service/categories?${qs}`);
  },
  csAnalytics: (params: { days?: number; date_from?: string; date_to?: string; category?: string } = { days: 30 }) => {
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "" && v !== "All") filtered[k] = String(v);
    const qs = new URLSearchParams(filtered).toString();
    return request<{
      window_days: number;
      category_filter: string | null;
      by_category: { category: string; count: number }[];
      by_priority: { priority: string; count: number }[];
      peak_hours: { hour: number; count: number }[];
      daily_trend: { date: string; opened: number; resolved: number }[];
      most_escalated: { category: string; escalated: number; total: number }[];
    }>(`/customer-service/analytics?${qs}`);
  },
  csAiInsights: (days = 30, refresh = false) => request<{
    cached: boolean;
    generated_at?: string;
    headline: string;
    common_issues: { issue: string; frequency: string; examples: string[]; severity: string }[];
    pain_points: { category: string; summary: string; ticket_count: number }[];
    delayed_response_categories: { category: string; avg_response_hours: number; ticket_count: number; why: string }[];
    high_escalation_topics: { topic: string; escalation_rate_pct: number; ticket_count: number; examples: string[] }[];
    products_with_most_complaints: { product: string; complaint_count: number; main_issue: string }[];
    overloaded_agents: { name: string; ticket_count: number; avg_response_hours: number; reason: string }[];
    automation_candidates: {
      category: string; rationale: string; ticket_count: number;
      automation_type: "chatbot" | "FAQ-article" | "auto-reply" | "self-service-portal" | "knowledge-base";
    }[];
    suggestions: {
      title: string; action: string; expected_impact: string;
      effort: string;
      /** Array of one or more reduction goals. Older cached responses may
       *  return a single pipe-delimited string like "ticket-volume|response-time".
       *  Use `normalizeReduces()` in the UI to handle both shapes. */
      reduces: string | string[];
    }[];
    watch_outs: string[];
    _meta?: Record<string, unknown>;
  }>(`/customer-service/ai-insights?days=${days}&refresh=${refresh}`),
  csFaq: (days = 60) => request<{
    cached: boolean;
    generated_at?: string;
    faq: { question: string; answer: string; category: string; frequency: number }[];
  }>(`/customer-service/faq?days=${days}`),
  // SEO read queries moved to RTK Query — store/seoApi.ts
  // (getSEOOverview, getSEOCollections, getSEOAIInsights, getAuditRuns,
  //  getAuditSummary, getAuditIssues, getAuditPages)

  // ── Listing ────────────────────────────────────────────────
  getListingOverview: (refresh = false) =>
    request<{
      total_products: number;
      total_inventory: number;
      stores: Record<string, {
        label: string;
        total_products: number;
        active: number;
        draft: number;
        missing: number;
        inventory: number;
      }>;
      new_today: number;
      new_this_week: number;
      top_vendors: { vendor: string; count: number }[];
      vendor_count: number;
      zero_inventory: number;
      avg_inventory: number;
    }>(`/listing/overview${refresh ? "?refresh=true" : ""}`),

  getVendorSync: (days: number = 1) =>
    request<{
      days: number;
      vendors: {
        vendor: string;
        total_styles: number;
        total_inventory: number;
        new_in_period: number;
        inventory_added_in_period: number;
        last_inventory_updated: string | null;
        days_since_inventory_update: number | null;
        last_listing_date: string | null;
        days_since_listing: number | null;
        store_counts: Record<string, number>;
      }[];
    }>(`/listing/vendor-sync?days=${days}`),

  productErrorsVendorSync: <T>(days = 7, refresh = false, range?: { start: string; end: string }) => {
    const params = new URLSearchParams({ days: String(days), refresh: String(refresh) });
    if (range) {
      params.set("date_from", range.start);
      params.set("date_to", range.end);
    }
    return request<ProductErrorsSnapshot<T>>(`/listing/vendor-sync/product-errors?${params}`, { cache: "no-store" });
  },
  productErrorsVendorTracker: <T>(refresh = false) =>
    request<ProductErrorsSnapshot<T>>(`/operations/vendor-tracker/product-errors-snapshot?refresh=${refresh}`, { cache: "no-store" }),

  runVendorAuditSync: (force = false, days?: number) => {
    const qs = new URLSearchParams();
    if (force) qs.set("force", "true");
    if (days) qs.set("days", String(days));
    return request<{ message: string }>(`/listing/vendor-audit-sync?${qs.toString()}`, {
      method: 'POST',
    });
  },

  /** SSE stream for vendor audit sync + post-sync enrichment */
  streamVendorAuditSync: (force = false): EventSource => {
    const token = localStorage.getItem("tdo_token");
    const qs = new URLSearchParams();
    if (force) qs.set("force", "true");
    qs.set("token", token || "");
    return new EventSource(`/api/listing/vendor-audit-sync/stream?${qs.toString()}`);
  },

  getVendorSyncStatus: () =>
    request<{ is_syncing: boolean }>('/listing/sync-status', {
      method: 'GET',
    }),

  competitorChat: (message: string, vendor?: string) =>
    request<{ reply: string; model: string }>("/listing/competitor/chat", {
      method: "POST",
      body: JSON.stringify({ message, vendor }),
    }),

  competitorScrape: (vendor: string, competitor_url = "https://www.newyorkdress.com") =>
    request<{
      vendor: string;
      competitor_url: string;
      our_style_count: number;
      missing_count: number;
      missing_styles: {
        title: string;
        link: string;
        image: string;
        style_number: string;
        on_our_site: boolean;
      }[];
      search_url: string;
      error?: string;
    }>("/listing/competitor/scrape", {
      method: "POST",
      body: JSON.stringify({ vendor, competitor_url }),
    }),
  // ── Listing AI Audit ─────────────────────────────────────────
  getProductFeedAudit: (forceRefresh = false) =>
    request<{
      headers: string[];
      rows: Array<{
        id: string;
        main_category: string;
        subcategory: string;
        error_what_to_check: string;
        exact_tool_where_to_look: string;
        what_it_means_what_to_count: string;
        pass_criteria: string;
        priority: string;
        audit_completion: string;
        result_error_found: string;
        evidence_scope: string;
        recommended_fix_next_action: string;
        source_report: string;
        audit_date: string;
        access_needed_remaining_verification: string;
        sheet_row: string;
      }>;
      summary: Record<string, number>;
      source_url: string;
      sheet_name: string;
      fetched_at: string;
      run: ProductFeedAuditRun | null;
    }>(`/listing/audit/product-feed?force_refresh=${forceRefresh}`, { cache: "no-store" }),

  // Products → Product Sync: Grokbot sweep health, read from the Grok Dashboard Sync sheet.
  getProductSync: (refresh = false) =>
    request<ProductSyncPayload>(`/products/product-sync?refresh=${refresh}`, { cache: "no-store" }),

  startProductFeedAudit: () =>
    request<{ run: ProductFeedAuditRun }>("/listing/audit/product-feed/runs", { method: "POST" }),

  terminateProductFeedAudit: (runId: number) =>
    request<{ run: ProductFeedAuditRun }>(`/listing/audit/product-feed/runs/${runId}/terminate`, { method: "POST" }),

  runListingAudit: (auditType: string, days: number = 30) =>
    request<{
      audit_id: number;
      audit_type: string;
      window_days: number;
      status: string;
      local: any;
      flagged_items: any[];
      flagged_count: number;
      ai_analysis: any;
      error?: string;
    }>(`/listing/audit/run?audit_type=${auditType}&days=${days}`, { method: "POST" }),

  getListingAuditResults: (auditType: string, days: number = 30, limit: number = 1) =>
    request<{
      audit_type: string;
      window_days: number;
      results: {
        id: number;
        status: string;
        summary: any;
        flagged_items: any[];
        flagged_count: number;
        error?: string;
        started_at: string;
        completed_at: string;
      }[];
    }>(`/listing/audit/results/${auditType}?days=${days}&limit=${limit}`),

  getListingAuditLatest: (days: number = 30) =>
    request<{
      days: number;
      results: Record<string, {
        current: {
          id: number;
          status: string;
          summary: any;
          flagged_items: any[];
          flagged_count: number;
          impact_metrics: any;
          severity_breakdown: any;
          vendor_ranking: any[];
          local: any;
          error?: string;
          started_at: string;
          completed_at: string;
        } | null;
        previous: any;
        history: { completed_at: string; flagged_count: number }[];
        source_window: number;
        exact_match: boolean;
      } | null>;
      requested_window: number;
    }>(`/listing/audit/latest?days=${days}`),

  getDeadStockProducts: (days: number = 90, store: string = "All", vendor?: string, search?: string, page: number = 1, limit: number = 30) => {
    let url = `/listing/audit/dead-stock-products?days=${days}&store=${store}&page=${page}&limit=${limit}`;
    if (vendor) url += `&vendor=${encodeURIComponent(vendor)}`;
    if (search) url += `&search=${encodeURIComponent(search)}`;
    return request<{
      total: number;
      page: number;
      limit: number;
      items: {
        store_name: string;
        brand_vendor: string;
        style: string;
        title: string;
        inventory: number;
        age_days: number;
        created_at?: string;
      }[];
    }>(url);
  },

  getDeadStockVendors: (days: number = 90, store: string = "All") => {
    return request<string[]>(`/listing/audit/dead-stock-vendors?days=${days}&store=${store}`);
  },

  getAuditSyncStatus: () =>
    request<{
      refund_sync: { last_synced: string | null; total_rows: number; with_product_id: number; product_id_pct: number; note: string | null };
      vendor_audit_sync: { last_synced: string | null; image_count_populated: number; image_count_pct: number; note: string | null };
      order_revenue: { products_with_actual_revenue: number; revenue_pct: number };
      reviews: { products_with_reviews: number; reviews_pct: number };
    }>("/listing/audit/sync-status"),

  askAuditCopilot: (question: string, days = 30) =>
    request<{ answer: string; chart: any; suggestions: string[]; sources: string[] }>(`/listing/audit/ask?question=${encodeURIComponent(question)}&days=${days}`, { method: "POST" }),
  generateExecutiveReport: (days = 30) =>
    request<any>(`/listing/audit/report?days=${days}`, { method: "POST" }),
  runVisionAuditForProduct: (style: string, forceRefresh = false, detail = "low") =>
    request<any>(`/listing/audit/vision/product?style=${encodeURIComponent(style)}&force_refresh=${forceRefresh}&detail=${detail}`, { method: "POST" }),
  runVisionAuditBatch: (limit = 50, vendor?: string, forceRefresh = false, detail = "low") => {
    const vParam = vendor ? `&vendor=${encodeURIComponent(vendor)}` : "";
    return request<any>(`/listing/audit/vision/batch?limit=${limit}${vParam}&force_refresh=${forceRefresh}&detail=${detail}`, { method: "POST" });
  },

  downloadAuditReportPdf: async (days = 30) => {
    const token = localStorage.getItem("tdo_token");
    const res = await fetch(`/api/listing/audit/report/pdf?days=${days}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error(await res.text());
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit_report_${days}d_${new Date().toISOString().slice(0, 10)}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  // SEO Technical Audit (read queries moved to RTK Query — store/seoApi.ts)
  // Keeping only mutation/write operations here
  triggerAuditRun: (store = "tdo", days = 7, limit?: number, force = false) => {
    const limitParam = limit !== undefined ? `&limit=${limit}` : "";
    return request<any>(`/seo/audit/run?store=${store}&days=${days}${limitParam}&force=${force}`, { method: "POST" });
  },
  deleteAuditRun: (runId: number) =>
    request<any>(`/seo/audit/run/${runId}`, { method: "DELETE" }),
  generateAiIssues: (runId: number, limit = 100) =>
    request<{ run_id: number; status: string; message: string }>(`/seo/audit/ai-issues/${runId}?limit=${limit}`, { method: "POST" }),
  cancelAiIssues: (runId: number) =>
    request<{ run_id: number; status: string; message: string }>(`/seo/audit/ai-issues/${runId}/cancel`, { method: "POST" }),
  cancelAuditRun: (runId: number) =>
    request<{ run_id: number; status: string; message: string }>(`/seo/audit/run/${runId}/cancel`, { method: "POST" }),
  generateSeoRewrite: (url: string, issueType?: string) =>
    request<{
      success: boolean;
      url: string;
      issue_type?: string;
      error?: string;
      current: { title: string; meta_description: string; h1: string; body: string; images_without_alt?: string[] };
      optimized: {
        title: string; meta_description: string; h1: string; body: string;
        alt_texts?: { image_url: string; alt_text: string }[];
        hreflangs?: string[];
      };
    }>("/seo/audit/rewrite", { method: "POST", body: JSON.stringify({ url, issue_type: issueType }) }),

  // SEO AI Insights read moved to RTK Query — store/seoApi.ts
  triggerSEOAIInsightsRefresh: (days = 30) =>
    request<any>(`/seo/ai-insights/refresh?days=${days}`, { method: "POST" }),

  // Klaviyo read queries moved to RTK Query — store/klaviyoApi.ts
  // (getKlaviyoTotals, getKlaviyoMessages, getKlaviyoRecommendations, syncKlaviyo)

  // Shipping
  getShippingTotals: (startDate?: string, endDate?: string) => {
    const qs = new URLSearchParams();
    if (startDate) qs.set("start_date", startDate);
    if (endDate) qs.set("end_date", endDate);
    const tail = qs.toString() ? `?${qs.toString()}` : "";
    return request<import("../types").ShippingDailyTotal[]>(`/shipping/totals${tail}`);
  },
  getShippingCarrier: (params?: { carrier?: string; limit?: number; offset?: number }) => {
    const filtered: Record<string, string> = {};
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== "") filtered[k] = String(v);
      }
    }
    const qs = new URLSearchParams(filtered).toString();
    const tail = qs ? `?${qs}` : "";
    return request<import("../types").ShippingCarrierPerformance[]>(`/shipping/carrier${tail}`);
  },
  syncShipping: () =>
    request<{ success: boolean; counts: Record<string, number> }>("/shipping/sync", { method: "POST" }),
  getOOSShipments: (sortBy = "unit_price", sortDir = "desc", days = 30) =>
    request<import("../types").ShipStationOOSShipment[]>(`/shipping/oos-shipments?sort_by=${sortBy}&sort_dir=${sortDir}&days=${days}`),
  syncOOSShipments: () =>
    request<{ success: boolean; inserted: number; total_shipments: number }>("/shipping/sync-oos", { method: "POST" }),
  getOosFlags: () =>
    request<Record<string, { confirmed_by_manu: boolean; recount: boolean }>>("/shipping/oos-flags"),
  saveOosFlag: (row_key: string, confirmed_by_manu: boolean, recount: boolean) =>
    request<{ success: boolean }>("/shipping/oos-flags", {
      method: "POST",
      body: JSON.stringify({ row_key, confirmed_by_manu, recount }),
    }),

  // ── Work Orders ──────────────────────────────────────────────
  /* Catalog gaps against verified competitor sources. Reads hit the local
     mirror and are quick; `sync` walks nine sheet tabs and is not. */
  missingItems: {
    list: (params: {
      search?: string;
      vendor?: string;
      competitor?: string;
      status?: string;
      include_resolved?: boolean;
      new_since?: string;
      sort_by?: string;
      sort_dir?: "asc" | "desc";
      page?: number;
      page_size?: number;
    } = {}) => {
      const qs = new URLSearchParams(
        Object.entries(params)
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => [k, String(v)]),
      ).toString();
      return request<any>(`/v1/missing-items${qs ? `?${qs}` : ""}`, { timeoutMs: 180000 });
    },
    stats: () => request<any>("/v1/missing-items/stats", { timeoutMs: 180000 }),
    vendors: () => request<any>("/v1/missing-items/vendors", { timeoutMs: 180000 }),
    sources: () => request<any>("/v1/missing-items/sources", { timeoutMs: 180000 }),
    syncState: () => request<any>("/v1/missing-items/sync-state", { timeoutMs: 180000 }),
    /* The sheet walk is ~35s and runs in a worker thread server-side; the
       default 45s client timeout would abort a slow-but-healthy run. */
    sync: () => request<any>("/v1/missing-items/sync", { method: "POST", timeoutMs: 180000 }),
    /* Both fields optional: the backend updates only what is actually sent, so
       hiding a row no longer wipes whatever note was on it. */
    resolve: (id: number, body: { is_resolved?: boolean; notes?: string | null }) =>
      request<any>(`/v1/missing-items/${id}/resolve`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
  },

  customTasks: {
    departments: () => request<Array<{ id: number; name: string }>>("/custom-tasks/departments"),
    departmentAssignees: (department: string) =>
      request<{ department: string; assignees: string[] }>(
        `/custom-tasks/department-assignees?department=${encodeURIComponent(department)}`
      ),
    list: (params?: {
      department?: string;
      workflow?: string;
      search?: string;
      status?: string;
      priority?: string;
      assignee_id?: number;
      page?: number;
      per_page?: number;
    }) => {
      const qs = params
        ? "?" +
        new URLSearchParams(
          Object.fromEntries(
            Object.entries(params).filter(([_, v]) => v !== "" && v !== undefined && v !== null)
          ) as Record<string, string>
        ).toString()
        : "";
      return request<import("../types/customTasks").CustomTaskList>(`/custom-tasks${qs}`);
    },
    create: (data: import("../types/customTasks").CustomTaskCreate) =>
      request<{ id: number; work_order_id: number }>("/custom-tasks", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    get: (id: number) =>
      request<import("../types/customTasks").CustomTask>(`/custom-tasks/${id}`),
    update: (id: number, data: import("../types/customTasks").CustomTaskUpdate) =>
      request<any>(`/custom-tasks/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    retrySync: (id: number) =>
      request<any>(`/custom-tasks/${id}/retry-sync`, {
        method: "POST",
      }),
    delete: (id: number) =>
      request<{ ok: boolean; message: string; id: number }>(`/custom-tasks/${id}`, {
        method: "DELETE",
      }),
  },

  workOrders: {
    capabilities: () => request<Record<string, boolean>>("/work-orders/capabilities"),
    assignees: () => request<AdminUserOut[]>("/work-orders/assignees"),
    list: (filters?: { status?: string; assigned_to?: number; priority?: string; include_archived?: boolean; imported_from?: string }) => {
      const qs = filters ? "?" + new URLSearchParams(
        Object.fromEntries(
          Object.entries(filters).filter(([_, v]) => v !== "" && v !== undefined && v !== null)
        ) as Record<string, string>
      ).toString() : "";
      return request<import("../types/workOrders").WorkOrderOut[]>(`/work-orders${qs}`);
    },
    get: (id: number) => request<import("../types/workOrders").WorkOrderOut>(`/work-orders/${id}`),
    create: (data: import("../types/workOrders").WorkOrderCreatePayload) =>
      request<import("../types/workOrders").WorkOrderOut>("/work-orders", { method: "POST", body: JSON.stringify(data) }),
    update: (id: number, data: import("../types/workOrders").WorkOrderUpdatePayload) =>
      request<import("../types/workOrders").WorkOrderOut>(`/work-orders/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    updateStatus: (id: number, data: {
      status: string;
      note?: string;
      time_spent_minutes?: number;
      pending_reason?: string;
      started_at?: string | null;
      amount_target?: number;
      amount_done?: number;
      amount_unit?: string | null;
      progress_percent?: number | null;
    }) =>
      request<import("../types/workOrders").WorkOrderOut>(`/work-orders/${id}/status`, { method: "PATCH", body: JSON.stringify(data) }),
    delete: (id: number) => request<{ message: string }>(`/work-orders/${id}`, { method: "DELETE" }),
    stats: () => request<{ open: number; in_progress: number; on_hold: number; completed: number; total: number }>("/work-orders/stats/summary"),
    myOpenCount: () => request<{ count: number }>("/work-orders/my-open-count"),
    getAttachments: (id: number, category?: "assigned" | "employee") =>
      request<import("../types/workOrders").AttachmentOut[]>(`/work-orders/${id}/attachments${category ? `?category=${category}` : ""}`),
    addAttachmentUrl: (id: number, url: string, title: string, category?: "assigned" | "employee") =>
      request<import("../types/workOrders").AttachmentOut>(`/work-orders/${id}/attachments/url`, { method: "POST", body: JSON.stringify({ url, title, category }) }),
    deleteAttachment: (id: number, attachmentId: number) =>
      request<{ message: string }>(`/work-orders/${id}/attachments/${attachmentId}`, { method: "DELETE" }),
    uploadAttachment: async (id: number, file: File, category?: "assigned" | "employee") => {
      const formData = new FormData();
      formData.append("file", file);
      if (category) formData.append("category", category);
      const token = localStorage.getItem("tdo_token");
      const res = await fetch(`/api/work-orders/${id}/attachments`, {
        method: "POST",
        headers: token ? { "Authorization": `Bearer ${token}` } : {},
        body: formData
      });
      if (!res.ok) throw new Error("Upload failed");
      return res.json() as Promise<import("../types/workOrders").AttachmentOut>;
    },
    getActivity: (id: number) => request<import("../types/workOrders").ActivityOut[]>(`/work-orders/${id}/activity`),
    getComments: (id: number) => request<import("../types/workOrders").CommentOut[]>(`/work-orders/${id}/comments`),
    postComment: (id: number, message: string) => request<import("../types/workOrders").CommentOut>(`/work-orders/${id}/comments`, { method: "POST", body: JSON.stringify({ message }) }),
    deleteComment: (id: number, commentId: number) => request<{ message: string }>(`/work-orders/${id}/comments/${commentId}`, { method: "DELETE" }),
    archive: (id: number) => request<import("../types/workOrders").WorkOrderOut>(`/work-orders/${id}/archive`, { method: "PATCH" }),
    unarchive: (id: number) => request<import("../types/workOrders").WorkOrderOut>(`/work-orders/${id}/unarchive`, { method: "PATCH" }),

    // ── Subtasks ──────────────────────────────────────────────────
    subtasks: {
      list: (workOrderId: number) => request<import("../types/workOrders").SubtaskOut[]>(`/work-orders/${workOrderId}/subtasks`),
      create: (workOrderId: number, data: import("../types/workOrders").SubtaskCreate) =>
        request<import("../types/workOrders").SubtaskOut>(`/work-orders/${workOrderId}/subtasks`, { method: "POST", body: JSON.stringify(data) }),
      update: (workOrderId: number, subtaskId: number, data: import("../types/workOrders").SubtaskUpdate) =>
        request<import("../types/workOrders").SubtaskOut>(`/work-orders/${workOrderId}/subtasks/${subtaskId}`, { method: "PATCH", body: JSON.stringify(data) }),
      delete: (workOrderId: number, subtaskId: number) =>
        request<{ message: string }>(`/work-orders/${workOrderId}/subtasks/${subtaskId}`, { method: "DELETE" }),
    },


    // ── Performance & Analytics ───────────────────────────────────
    performance: {
      summary: () => request<import("../types/workOrders").UserPerformanceOut[]>("/admin/performance/summary"),
    },

    // ── Imports ───────────────────────────────────────────────────
    import: {
      spreadsheet: async (file: File) => {
        const formData = new FormData();
        formData.append("file", file);
        const token = localStorage.getItem("tdo_token");
        const res = await fetch("/api/work-orders/import/spreadsheet", {
          method: "POST",
          headers: token ? { "Authorization": `Bearer ${token}` } : {},
          body: formData
        });
        if (!res.ok) throw new Error("Import failed");
        return res.json() as Promise<import("../types/workOrders").ImportResult>;
      },
      url: (url: string) =>
        request<import("../types/workOrders").ImportResult>("/work-orders/import/url", { method: "POST", body: JSON.stringify({ url }) }),
    },
    importSpreadsheet: (file: File) => api.workOrders.import.spreadsheet(file),
    importUrl: (url: string) => api.workOrders.import.url(url),
  },

  // ── Authentication (Change Password) ───────────────────────────
  auth: {
    changePassword: (data: { current_password: string; new_password: string }) =>
      request<{ message: string }>("/auth/change-password", { method: "POST", body: JSON.stringify(data) }),
  },

  // ── Admin: Departments ─────────────────────────────────────────
  admin: {
    departments: {
      list: () => request<import("../types/workOrders").Department[]>("/admin/departments"),
      create: (data: { name: string; description?: string }) =>
        request<import("../types/workOrders").Department>("/admin/departments", { method: "POST", body: JSON.stringify(data) }),
      update: (id: number, data: { name?: string; description?: string }) =>
        request<import("../types/workOrders").Department>(`/admin/departments/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
      delete: (id: number) =>
        request<{ message: string }>(`/admin/departments/${id}`, { method: "DELETE" }),
    },

    // ── Admin: Users ────────────────────────────────────────────
    users: {
      list: (departmentId?: number) => {
        const qs = departmentId ? `?department_id=${departmentId}` : "";
        return request<import("../types/workOrders").AdminUser[]>(`/admin/users${qs}`);
      },
      create: (data: { username: string; email: string; password: string; role?: string; department_id?: number }) =>
        request<import("../types/workOrders").AdminUser>("/admin/users", { method: "POST", body: JSON.stringify(data) }),
      update: (id: number, data: { username?: string; email?: string; role?: string; department_id?: number | null; expected_department_id?: number | null; is_active?: boolean; visibility_rules?: unknown[] }) =>
        request<import("../types/workOrders").AdminUser>(`/admin/users/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
      resetPassword: (id: number, data: { new_password: string }) =>
        request<{ message: string }>(`/admin/users/${id}/reset-password`, { method: "PATCH", body: JSON.stringify(data) }),
      delete: (id: number) =>
        request<{ message: string }>(`/admin/users/${id}`, { method: "DELETE" }),
    },
    performance: {
      summary: (userId?: number, days?: number) => {
        const qs = userId ? `?user_id=${userId}&days=${days ?? 30}` : `?days=${days ?? 30}`;
        return request<import("../types/workOrders").UserPerformanceOut[]>(`/admin/performance/summary${qs}`);
      },
      aiReview: (userId: number, days?: number, refresh?: boolean) =>
        request<import("../types/workOrders").AIPerformanceReview>(`/admin/performance/ai-review?user_id=${userId}&days=${days ?? 30}${refresh ? "&refresh=true" : ""}`),
      taskHistory: (userId: number, days?: number) =>
        request<import("../types/workOrders").TaskHistoryItem[]>(`/admin/performance/task-history?user_id=${userId}&days=${days ?? 30}`),
      snapshots: (userId: number) =>
        request<{ snapshot_date: string; activity_score: number }[]>(`/admin/performance/snapshots?user_id=${userId}`),
      teamAiReview: (days?: number, refresh?: boolean) =>
        request<import("../types/workOrders").TeamAiReviewResponse>(`/admin/performance/team-ai-review`, {
          method: "POST",
          body: JSON.stringify({ days: days ?? 30, refresh: refresh ?? false }),
        }),
      sendReport: (data: import("../types/workOrders").SendReportRequest) =>
        request<{ success: boolean; message: string }>(`/admin/performance/send-report`, {
          method: "POST",
          body: JSON.stringify(data),
        }),
      sendAllReports: (days?: number) =>
        request<{ success: boolean; sent: number; failed: number; skipped: number; results: any[] }>(`/admin/performance/send-all-reports`, {
          method: "POST",
          body: JSON.stringify({ days: days ?? 30 }),
        }),
      sendOwnerDailyReport: (ownerEmail?: string, ownerName?: string) =>
        request<{ success: boolean; message: string; team_summary: any }>(`/admin/performance/send-owner-daily-report`, {
          method: "POST",
          body: JSON.stringify({
            owner_email: ownerEmail ?? "engineer.dtlamarketing@gmail.com",
            owner_name: ownerName ?? "Owner",
          }),
        }),
    },
  },

  // ── Notifications ─────────────────────────────────────────────
  notifications: {
    list: () => request<import("../types/workOrders").NotificationOut[]>("/notifications/"),
    unreadCount: () => request<{ count: number }>("/notifications/unread-count"),
    markRead: (id: number) => request<{ message: string }>(`/notifications/${id}/read`, { method: "PATCH" }),
    markAllRead: () => request<{ message: string }>("/notifications/read-all", { method: "PATCH" }),
    markWorkOrderRead: (workOrderId: number) => request<{ message: string }>(`/notifications/work-order/${workOrderId}/read`, { method: "PATCH" })
  },

  // ── CS Audit ──────────────────────────────────────────────────
  csAudit: {
    overview: (days = 7) =>
      request<{
        window_days: number;
        refunds: {
          count: number; orders: number; total_amount: number;
          wow_count_pct: number | null; wow_amount_pct: number | null; wow_orders_pct: number | null;
        };
        tickets: { count: number; wow_pct: number | null };
        sla: {
          first_response_pct: number | null; resolution_pct: number | null;
          target_response_secs: number; target_resolution_secs: number; sample_size: number;
        };
        outcomes: { revenue_saved: number };
        fraud: { unreviewed_flags: number };
      }>(`/cs-audit/overview?days=${days}`),

    ticketMetrics: (days = 7) =>
      request<{
        window_days: number;
        daily_trend: { date: string; count: number }[];
        by_category: { category: string; count: number }[];
        by_type: { type: string; count: number }[];
        avg_resolution_secs: number;
        median_resolution_secs: number;
        longest_unresolved: { id: number; subject: string; created_at: string; open_secs: number } | null;
      }>(`/cs-audit/ticket-metrics?days=${days}`),

    refundSummary: (days = 7) =>
      request<{
        window_days: number;
        by_reason: { reason: string; count: number; total_amount: number; orders: number; wow_amount_pct: number | null }[];
        by_category: { category: string; count: number; total_amount: number }[];
        daily_trend: { date: string; count: number; total_amount: number }[];
      }>(`/cs-audit/refund-summary?days=${days}`),

    listRefunds: (params: { days?: number; reason?: string; limit?: number; offset?: number } = {}) => {
      const qs = new URLSearchParams(
        Object.fromEntries(
          Object.entries(params)
            .filter(([_, v]) => v !== undefined && v !== "")
            .map(([k, v]) => [k, String(v)])
        )
      ).toString();
      return request<{
        total: number; limit: number; offset: number;
        refunds: {
          id: number; order_id: string; order_name: string; customer_email: string | null;
          refund_amount: number; refund_reason: string | null; product_title: string | null;
          product_category: string | null; refund_date: string;
        }[];
      }>(`/cs-audit/refunds${qs ? "?" + qs : ""}`);
    },

    highValueCustomers: (limit = 25) =>
      request<{
        customers: {
          email: string; first_name: string | null; last_name: string | null;
          orders_count: number; total_spent: number; refund_count: number;
          refund_total: number; refund_rate: number; last_order_date: string | null;
          ticket_count: number;
        }[];
      }>(`/cs-audit/customers/high-value?limit=${limit}`),

    repeatReturners: (params: { min_refunds?: number; days?: number; limit?: number } = {}) => {
      const qs = new URLSearchParams(
        Object.fromEntries(
          Object.entries(params)
            .filter(([_, v]) => v !== undefined)
            .map(([k, v]) => [k, String(v)])
        )
      ).toString();
      return request<{
        window_days: number; min_refunds: number;
        returners: {
          customer_email: string; refund_count: number; total_refund_amount: number;
          first_refund_date: string; last_refund_date: string;
          orders_count: number | null; total_spent: number | null;
          first_name: string | null; last_name: string | null;
        }[];
      }>(`/cs-audit/customers/repeat-returners${qs ? "?" + qs : ""}`);
    },

    listFraudFlags: (params: { severity?: string; reviewed?: boolean; limit?: number; offset?: number } = {}) => {
      const filtered: Record<string, string> = {};
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== "") filtered[k] = String(v);
      }
      const qs = new URLSearchParams(filtered).toString();
      return request<{
        total: number; limit: number; offset: number;
        flags: {
          id: number; customer_email: string; rule_name: string; severity: string;
          details: Record<string, unknown>; flagged_at: string; reviewed: number;
          review_status: string | null; review_note: string | null;
          reviewed_by: string | null; reviewed_at: string | null;
          first_name: string | null; last_name: string | null;
          orders_count: number | null; total_spent: number; refund_count: number | null; refund_total: number;
        }[];
      }>(`/cs-audit/fraud-flags${qs ? "?" + qs : ""}`);
    },

    reviewFraudFlag: (flagId: number, data: { review_status: string; review_note?: string }) =>
      request<{ id: number; reviewed: boolean; review_status: string }>(
        `/cs-audit/fraud-flags/${flagId}/review`,
        { method: "PUT", body: JSON.stringify(data) }
      ),

    listOutcomes: (days = 7) =>
      request<{
        window_days: number;
        summary: { outcome: string; count: number; total_value: number }[];
        revenue_saved: number;
        unconfirmed: number;
        recent_outcomes: {
          id: number; ticket_id: number; outcome: string; confidence: string;
          customer_email: string | null; order_value: number; resolution_method: string | null;
          recorded_at: string; recorded_by: string | null; ticket_subject: string | null;
        }[];
      }>(`/cs-audit/outcomes?days=${days}`),

    recordOutcome: (data: {
      ticket_id: number; outcome: string; customer_email?: string;
      order_id?: string; order_value?: number; resolution_method?: string;
    }) =>
      request<{ ticket_id: number; outcome: string; recorded_by: string }>(
        "/cs-audit/outcomes",
        { method: "POST", body: JSON.stringify(data) }
      ),

    autoInferOutcomes: (days = 30) =>
      request<{ inferred: number; skipped: number; window_days: number }>(
        `/cs-audit/outcomes/auto-infer?days=${days}`,
        { method: "POST" }
      ),

    triggerSync: (lookback_days = 90) =>
      request<{ queued: boolean; message: string }>(
        `/cs-audit/sync?lookback_days=${lookback_days}`,
        { method: "POST" }
      ),

    /** SSE stream for refund sync + fraud detection */
    streamSync: (lookback_days = 90): EventSource => {
      const token = localStorage.getItem("tdo_token");
      return new EventSource(`/api/cs-audit/sync/stream?lookback_days=${lookback_days}&token=${token || ""}`);
    },

    getAIInsights: (days = 7, force = false) =>
      request<any>(`/cs-audit/ai-insights?days=${days}&force=${force}`),
  },

  // ── Customer Master ─────────────────────────────────────────
  frontendSync: {
    status: () =>
      request<{ running: boolean; latest: any | null }>("/collections/frontend-sync/status", { timeoutMs: 120000 }),
    logs: (limit = 10, refresh = false) =>
      request<{ runs: any[] }>(`/collections/frontend-sync/logs?limit=${limit}${refresh ? "&refresh=true" : ""}`, { timeoutMs: 120000 }),
    settings: () =>
      request<{
        settings: Array<{ key: string; value: string; is_secret: boolean; updated_at?: string | null; updated_by?: string | null }>;
        required_keys: string[];
        json_keys: string[];
        secret_keys: string[];
        key_order: string[];
      }>("/collections/frontend-sync/settings", { timeoutMs: 120000 }),
    saveSettings: (settings: Array<{ key: string; value: string; is_secret?: boolean }>) =>
      request<{ success: boolean; settings: Array<{ key: string; value: string; is_secret: boolean; updated_at?: string | null; updated_by?: string | null }> }>("/collections/frontend-sync/settings", {
        method: "PUT",
        timeoutMs: 120000,
        body: JSON.stringify({ settings }),
      }),
    run: (mode?: "dryrun" | "update") =>
      request<{ success: boolean; running: boolean; latest: any | null }>("/collections/frontend-sync/run", {
        method: "POST",
        timeoutMs: 900000,
        body: JSON.stringify(mode ? { mode } : {}),
      }),
  },
  collectionNotes: {
    list: () =>
      request<Record<string, {
        manager_note?: string | null;
        manager_updated_at?: string | null;
        manager_updated_by?: string | null;
        agent_note?: string | null;
        agent_updated_at?: string | null;
        agent_updated_by?: string | null;
      }>>("/collections/notes"),
    update: (data: { collection_key: string; manager_note?: string; agent_note?: string }) =>
      request<{ success: boolean }>("/collections/notes", { method: "PUT", body: JSON.stringify(data) }),
  },

  /** The Recycle Bin. Reading is restricted to the primary admin server-side;
   *  `record` is open to anyone, because it is the DELETER who calls it. */
  recycleBin: {
    whoami: () =>
      request<{ is_primary_admin: boolean; primary_admin_email: string }>("/recycle-bin/meta/whoami"),
    record: (entry: { entity_type: string; entity_id: string; label: string; surface?: string; payload?: unknown }) =>
      request<{ success: boolean; id: number | null }>("/recycle-bin", { method: "POST", body: JSON.stringify(entry) }),
    list: (opts: { actor?: string; actor_missing?: boolean; entity_type?: string; include_restored?: boolean; restored_only?: boolean; search?: string; limit?: number; offset?: number } = {}) => {
      const qs = new URLSearchParams();
      if (opts.actor) qs.set("actor", opts.actor);
      if (opts.entity_type) qs.set("entity_type", opts.entity_type);
      if (opts.include_restored) qs.set("include_restored", "true");
      if (opts.restored_only) qs.set("restored_only", "true");
      if (opts.actor_missing) qs.set("actor_missing", "true");
      if (opts.search?.trim()) qs.set("search", opts.search.trim());
      if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
      if (opts.offset !== undefined) qs.set("offset", String(opts.offset));
      const q = qs.toString();
      return request<{
        items: {
          id: number; entity_type: string; entity_id: string; label: string; surface: string | null;
          actor_id: number | null; actor_name: string | null; actor_email: string | null; actor_role: string | null;
          deleted_at: string; restored_at: string | null; restored_by: string | null; restorable: boolean;
        }[];
        people: { actor_email: string | null; actor_name: string | null; actor_role: string | null; n: number; last_at: string }[];
        kinds: { entity_type: string; n: number }[];
        total: number; offset: number; limit: number;
      }>(`/recycle-bin${q ? `?${q}` : ""}`);
    },
    detail: (id: number) =>
      request<{ id: number; entity_type: string; label: string; payload: unknown; restorable: boolean }>(`/recycle-bin/${id}`),
    restore: (id: number) =>
      request<{ success: boolean; put_back?: boolean; entity_type: string; entity_id: string; label: string; surface: string | null; payload: unknown }>(`/recycle-bin/${id}/restore`, { method: "POST" }),
    purge: (id: number) =>
      request<{ success: boolean }>(`/recycle-bin/${id}`, { method: "DELETE" }),
    empty: (itemIds: number[]) =>
      request<{ success: boolean; removed: number }>("/recycle-bin?confirm=true", {
        method: "DELETE", body: JSON.stringify({ item_ids: itemIds, expected_count: itemIds.length }),
      }),
  },

  customerMaster: {
    /** The popup's Order Details tab: every order flattened to line items,
     *  joined to refunds, with a summary rollup. Separate from
     *  `customerOrders` below, which returns the raw stored shape and has its
     *  own callers — this one is a view and is allowed to change shape. */
    /** Stock for just the styles a sheet is drawing, refreshable on its own.
     *  Split out of `orderDetails` because that response is cached for the life
     *  of the tab: order history barely changes, stock does, and the two were
     *  sharing one cache entry with no expiry. */
    styleStock: (styles: string[], store?: string | null) =>
      request<{
        stock_by_style: Record<string, StyleStockEntry>;
        store: string | null;
        index_built_at: number | null;
      }>(
        `/customer-master/style-stock?styles=${encodeURIComponent(styles.join(","))}${store ? `&store=${encodeURIComponent(store)}` : ""
        }`,
      ),
    orderDetails: (customerName: string, customerIds: number[]) =>
      request<CustomerOrderDetailsResponse>(
        `/customer-master/order-details?customer_name=${encodeURIComponent(customerName)}` + customerIds.map(id => `&customer_ids=${id}`).join(""),
      ),
    /** Full order history for one customer — fetched when a popup opens,
     *  because `list({ slim: true })` deliberately does not carry it. */
    customerOrders: (customerName: string, customerIds: number[]) =>
      request<{ customer_name: string; orders: any[]; count: number }>(
        `/customer-master/orders?customer_name=${encodeURIComponent(customerName)}` + customerIds.map(id => `&customer_ids=${id}`).join(""),
      ),
    /** Every garment inside one wholesale draft (D735 -> its 47 pieces).
     *  A paid draft arrives as ONE custom line on the order, so this is the
     *  only way to see what was really bought. Fetched on demand when a draft
     *  row is expanded, and cached server-side for six hours. */
    draftOrder: (store: string, ref: string, orderName = "") =>
      request<DraftOrderDetail>(
        `/customer-master/draft-order?store=${encodeURIComponent(store)}&ref=${encodeURIComponent(ref)}` +
        (orderName ? `&order_name=${encodeURIComponent(orderName)}` : ""),
      ),
    /** Every drafted order one customer has placed, answered from `app.db`
     *  alone so it can be called when the Analytics tab opens. Drafts not yet
     *  cached come back as index entries and are warmed server-side, so by the
     *  time one is clicked it is usually already on disk. */
    draftOrders: (customerName: string, customerIds: number[]) =>
      request<{ customer_name: string; count: number; cached: number; drafts: DraftOrderDetail[] }>(
        `/customer-master/draft-orders?customer_name=${encodeURIComponent(customerName)}` + customerIds.map(id => `&customer_ids=${id}`).join(""),
      ),
    list: (params: {
      store?: string; health?: string; persona?: string; country?: string;
      assignee?: string;
      recommendation?: string; search?: string;
      /** "__has_drafts__" or "__no_drafts__" — reads an indexed column, so it
       *  costs nothing per page. */
      drafts?: string;
      limit?: number; offset?: number;
      sort_by?: CustomerSortKey; sort_dir?: SortDir;
      group_by_identity?: boolean;
      /** Trim each row's order history to the one entry the table cell reads.
       *  ~84% of a page's bytes are that column; the full history for a single
       *  customer comes from `customerOrders` below. */
      slim?: boolean;
    } = {}, requestOptions: ApiRequestInit = {}) => {
      const qs = new URLSearchParams();
      if (params.store) qs.set("store", params.store);
      if (params.health) qs.set("health", params.health);
      if (params.persona) qs.set("persona", params.persona);
      if (params.drafts) qs.set("drafts", params.drafts);
      if (params.country) qs.set("country", params.country);
      if (params.assignee) qs.set("assignee", params.assignee);
      if (params.recommendation) qs.set("recommendation", params.recommendation);
      if (params.search) qs.set("search", params.search);
      if (params.limit) qs.set("limit", String(params.limit));
      if (params.offset) qs.set("offset", String(params.offset));
      if (params.slim) qs.set("slim", "true");
      if (params.sort_by) qs.set("sort_by", params.sort_by);
      if (params.sort_dir) qs.set("sort_dir", params.sort_dir);
      if (params.group_by_identity) qs.set("group_by_identity", "true");
      return request<{
        total: number;
        assignees: string[];
        has_unassigned: boolean;
        last_synced: string | null;
        store_sync: { store: string; status: string; last_success_at: string | null; error: string | null; incomplete_customers: number }[];
        stats: {
          total: number; stores: number; total_spend: number; avg_spend: number;
          growth_opportunity: number; nurture: number; at_risk: number; flagged: number;
        };
        customers: {
          id: number; store: string; customer_name: string; customer_email?: string | null; customer_phone?: string | null;
          registered_at?: string | null; source_registered_at?: string | null;
          customer_city?: string | null; customer_province?: string | null; customer_zip?: string | null;
          order_metrics_status?: string | null; order_metrics_error?: string | null; metrics_as_of?: string | null;
          customer_company?: string | null; customer_address?: string | null; customer_country?: string | null;
          /** How many of this customer's orders were payments against a
           *  wholesale draft, and which. Derived at sync time. */
          draft_order_count?: number | null; draft_refs?: string | null;
          communication_preference?: string | null; communication_notes?: string | null; customer_links?: string | null; primary_persona: string;
          reach_out_channels?: string[];
          total_spend_365d: number; aov: number; frequency: number;
          last_order_date: string; health_status: string;
          anomaly_risk: string | null; recommendation: string | null;
          manager_notes?: string | null; agent_notes?: string | null;
          shopify_revenue_generated?: number | null; shopify_orders_count?: number | null;
          shopify_top_order_name?: string | null; shopify_top_order_value?: number | null;
          shopify_revenue_daily?: string | null; shopify_top_orders?: string | null;
          custom_values?: Record<string, string>;
        }[];
        custom_columns?: { id: number; name: string; position: number; created_at?: string }[];
        limit: number; offset: number;
      }>(`/customer-master?${qs.toString()}`, { timeoutMs: 90000, ...requestOptions });
    },

    stores: () => request<string[]>("/customer-master/stores"),
    countries: () => request<string[]>("/customer-master/countries"),
    recommendations: () => request<string[]>("/customer-master/recommendations"),
    newCustomerLeads: (forceRefresh = false) =>
      request<{
        total: number;
        headers: string[];
        rows: Array<{
          sheet_row: number;
          phone_number?: string;
          date?: string;
          contacted?: string;
          language?: string;
          note?: string;
          name?: string;
          email?: string;
          raw: Record<string, string>;
        }>;
        sheet_title?: string;
        source_url: string;
      }>(`/customer-master/new-customer-leads${forceRefresh ? "?force_refresh=true" : ""}`),
    updateNewCustomerLeadCell: (data: { sheet_row: number; header: string; value: string }) =>
      request<{ ok: boolean; cell: string; value: string }>("/customer-master/new-customer-leads/cell", {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    addNewCustomerLeadRow: (values: Record<string, string> = {}) =>
      request<{ ok: boolean }>("/customer-master/new-customer-leads/row", {
        method: "POST",
        body: JSON.stringify({ values }),
      }),
    addNewCustomerLeadColumn: (name: string) =>
      request<{ ok: boolean; column: string; cell: string }>("/customer-master/new-customer-leads/column", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    resolveOrderStyleHints: (
      store: string,
      orderName: string,
      products: { title?: string; sku?: string; variant_title?: string; product_id?: string | number | null; variant_id?: string | number | null }[] = []
    ) => {
      return request<{
        success: boolean;
        store: string;
        shopify_store: string;
        order_name: string;
        found?: boolean;
        error?: string;
        products: { title: string; sku?: string; variant_title?: string; product_id?: string | number | null; variant_id?: string | number | null; style?: string | null }[];
      }>(`/customer-master/order-style-hints`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store, order_name: orderName, products }),
        timeoutMs: 120000,
      });
    },

    syncStatus: () => request<{
      last_synced_at: string | null;
      is_fresh: boolean;
      hours_since_sync?: number;
      cache_ttl_hours: number;
      live: { running: boolean; error?: string | null; step?: string; pct?: number };
      stores: { store: string; status: string; error: string | null }[];
    }>("/customer-master/sync-status"),

    streamSync: (force = false, store?: string): EventSource => {
      const token = localStorage.getItem("tdo_token");
      const qs = new URLSearchParams({ token: token || "" });
      if (force) qs.set("force", "true");
      if (store) qs.set("store", store);
      return new EventSource(`/api/customer-master/stream?${qs.toString()}`);
    },
    updateDetails: (data: {
      customer_name: string;
      customer_ids?: number[];
      customer_email?: string;
      customer_phone?: string;
      customer_company?: string;
      customer_address?: string;
      customer_country?: string;
      /** Hand-typed "Customer Since". Stored apart from `first_order_date`,
       *  which the sync recomputes every run, so an edit here survives a sync.
       *  Send "" to clear it and let the synced date show again. */
      customer_since_override?: string;
    }) =>
      /* PARTIAL UPDATE. The route writes only the keys actually present in this
         object, so a single-field card may send one field without blanking the
         rest — which is exactly what the old route did. Never spread a whole
         customer in here to "be safe": an explicit "" is a deliberate clear. */
      request<{ success: boolean; updated?: number }>("/customer-master/details", { method: "PUT", body: JSON.stringify(data) }),
    updateNotes: (data: { customer_name: string; manager_notes?: string; agent_notes?: string; communication_preference?: string; communication_notes?: string }) =>
      request<{ success: boolean }>("/customer-master/notes", { method: "PUT", body: JSON.stringify(data) }),
    updateLinks: (data: {
      customer_name: string;
      customer_ids?: number[];
      /** Omit to leave stored custom fields untouched; pass a list to replace
       *  them. The Link tab omits it, Customer Info sends it. */
      custom_fields?: { label: string; value: string }[];
      /** Hand-made corrections to the Extra Customer Details boxes, keyed by
       *  the Faire sheet's own column name. Omit to leave them untouched; an
       *  empty value clears that correction and hands the box back to the
       *  sheet. */
      extra_details?: Record<string, string>;
      second_email?: string;
      second_phone?: string;
      instagram_link?: string;
      website_link?: string;
      facebook_link?: string;
      tiktok_link?: string;
      other_link?: string;
      other_address?: string;
      notes?: string;
    }) =>
      request<{ success: boolean; updated?: number; customer_links?: Record<string, string> }>("/customer-master/links", { method: "PUT", body: JSON.stringify(data) }),
    getAllPrivateNotes: () =>
      request<Record<string, { customer_key: string; note?: string | null; updated_at?: string; updated_by?: string }>>("/customer-master/private-notes"),
    upsertPrivateNote: (data: { customer_key: string; note: string }) =>
      request<{ success: boolean }>("/customer-master/private-notes", { method: "PUT", body: JSON.stringify(data) }),
    /** Active employees for the Reach Outs "Assigned" dropdown. */
    listTeamMembers: (options: ApiRequestInit = {}) =>
      request<{ members: { id: number; name: string; custom?: boolean }[] }>("/customer-master/team-members", options),
    /** Channels the team added beyond the five built-in ones. */
    listReachOutChannels: (options: ApiRequestInit = {}) =>
      request<{ channels: { key: string; label: string }[] }>("/customer-master/reach-out-channels", options),
    deleteReachOutChannel: (key: string) =>
      request<{ success: boolean }>(`/customer-master/reach-out-channels/${encodeURIComponent(key)}`, { method: "DELETE" }),
    deleteReachOutAssignee: (name: string) =>
      request<{ success: boolean }>(`/customer-master/reach-out-assignees?name=${encodeURIComponent(name)}`, { method: "DELETE" }),
    addReachOutChannel: (label: string) =>
      request<{ success: boolean; key: string; label: string }>("/customer-master/reach-out-channels", { method: "POST", body: JSON.stringify({ label }) }),
    /** Reach Outs "What happened?" — the extras the team added. The five
     *  built-in outcomes live in the client, which owns their pill colours, so
     *  only the hand-added ones travel. Same trio as the channels above. */
    listReachOutOutcomes: (options: ApiRequestInit = {}) =>
      request<{ outcomes: { key: string; label: string; system?: boolean }[] }>("/customer-master/reach-out-outcomes", options),
    /** Rename an outcome. The KEY never changes — every logged reach out is
     *  stored against it, so a rename re-labels history rather than orphaning it. */
    renameReachOutOutcome: (key: string, label: string) =>
      request<{ success: boolean; key: string; label: string }>(`/customer-master/reach-out-outcomes/${encodeURIComponent(key)}`, { method: "PUT", body: JSON.stringify({ label }) }),
    addReachOutOutcome: (label: string) =>
      request<{ success: boolean; key: string; label: string }>("/customer-master/reach-out-outcomes", { method: "POST", body: JSON.stringify({ label }) }),
    deleteReachOutOutcome: (key: string) =>
      request<{ success: boolean }>(`/customer-master/reach-out-outcomes/${encodeURIComponent(key)}`, { method: "DELETE" }),
    /** Add a name to the Reach Outs "Assigned" roster (idempotent). */
    addReachOutAssignee: (name: string) =>
      request<{ success: boolean; name: string }>("/customer-master/reach-out-assignees", { method: "POST", body: JSON.stringify({ name }) }),
    /** Reach Outs — team-shared outreach log for one customer (W-List popup). */
    reachOutSummaries: (customerIds: number[]) =>
      request<{ customers: { id: number; communication_preference: string | null; reach_out_channels?: string[]; last_reach_out_at: string | null; reach_out_count: number; reach_out_unverified_count: number; reach_out_days: string | null }[] }>("/customer-master/reach-out-summaries", { method: "POST", body: JSON.stringify({ customer_ids: customerIds }), timeoutMs: 20000 }),
    listReachOuts: (customerId: number, options: { limit: number; offset: number; sort_by: string; sort_dir: string; review?: boolean }, signal?: AbortSignal) =>
      request<ReachOutPage>(`/customer-master/reach-outs?${new URLSearchParams({ customer_id: String(customerId), ...Object.fromEntries(Object.entries(options).map(([key, value]) => [key, String(value)])) })}`, { signal, cache: "no-store", timeoutMs: 20000 }),
    createReachOut: (data: {
      customer_id: number;
      request_id: string;
      customer_key: string;
      occurred_at: string;
      author_name: string;
      channel: string;
      worked: boolean;
      outcome: string;
      notes: string;
    }) =>
      request<{ success: boolean; id: number }>("/customer-master/reach-outs", { method: "POST", body: JSON.stringify(data), timeoutMs: 20000 }),
    deleteReachOut: (reachOutId: number) =>
      request<{ success: boolean }>(`/customer-master/reach-outs/${reachOutId}`, { method: "DELETE", timeoutMs: 20000 }),
    assignReachOutOwner: (reachOutId: number, customerId: number, reason: string) =>
      request<{ success: boolean; id: number; replayed: boolean }>(`/customer-master/reach-outs/${reachOutId}/owner`, { method: "POST", body: JSON.stringify({ customer_id: customerId, reason }), timeoutMs: 20000 }),
    addColumn: (data: { name: string }) =>
      request<{ success: boolean; column: { id: number; name: string; position: number; created_at?: string } }>("/customer-master/columns", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    deleteColumn: (columnId: number) =>
      request<{ success: boolean }>(`/customer-master/columns/${columnId}`, { method: "DELETE" }),
    updateColumnValue: (columnId: number, data: { customer_id: number; value: string }) =>
      request<{ success: boolean }>(`/customer-master/columns/${columnId}/value`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
  },




  // ── Customer Reviews ────────────────────────────────────────
  reviews: {
    get: (force = false) => request<any>(`/reviews?force=${force}`),
  },

  // ── Returns (Redo API) ────────────────────────────────────────────────────
  returns: {
    sync: (forceFull = false, params?: { days?: number; startDate?: string; endDate?: string }) => {
      const qs = new URLSearchParams({ force_full: String(forceFull) });
      if (params?.days) qs.set("days", String(params.days));
      if (params?.startDate) qs.set("start_date", params.startDate);
      if (params?.endDate) qs.set("end_date", params.endDate);
      return (
        request<{
          queued: boolean;
          message: string;
          force_full?: boolean;
          days?: number;
          start_date?: string | null;
          end_date?: string | null;
          status: {
            last_sync_at: string | null;
            sync_start_date?: string | null;
            sync_end_date?: string | null;
            is_syncing?: boolean;
            sync_started_at?: string | null;
            sync_finished_at?: string | null;
            sync_error?: string;
            total_items: number;
            total_orders: number;
            min_date: string | null;
            max_date: string | null;
            has_data: boolean;
          };
        }>(`/merchandising/returns/sync?${qs.toString()}`, { method: "POST", timeoutMs: 600000 })
      );
    },

    syncStatus: () =>
      request<{
        last_sync_at: string | null;
        sync_start_date?: string | null;
        sync_end_date?: string | null;
        is_syncing?: boolean;
        sync_started_at?: string | null;
        sync_finished_at?: string | null;
        sync_error?: string;
        total_items: number;
        total_orders: number;
        min_date: string | null;
        max_date: string | null;
        has_data: boolean;
      }>("/merchandising/returns/sync-status"),

    topStyles: (startDate: string, endDate: string, limit = 20) =>
      request<{
        start_date: string;
        end_date: string;
        total_items: number;
        styles: { style: string; count: number; pct: number; image_src?: string }[];
      }>(`/merchandising/returns/top-styles?start_date=${startDate}&end_date=${endDate}&limit=${limit}`, { timeoutMs: 600000 }),

    topReasons: (startDate: string, endDate: string, limit = 20) =>
      request<{
        start_date: string;
        end_date: string;
        total_items: number;
        reasons: { reason: string; count: number; pct: number }[];
      }>(`/merchandising/returns/top-reasons?start_date=${startDate}&end_date=${endDate}&limit=${limit}`, { timeoutMs: 600000 }),

    byStyle: (startDate: string, endDate: string) =>
      request<{
        start_date: string;
        end_date: string;
        total_items: number;
        total_orders?: number;
        sold_orders?: number;
        return_rate_returned_orders?: number;
        return_rate?: number | null;
        by_style: {
          style: string;
          count: number;
          last_return_date: string;
          image_src?: string;
          details: {
            return_id: string;
            order_id?: string;
            order_number: string;
            date: string;
            product_name?: string;
            sku: string;
            size: string;
            quantity?: number;
            price?: number | string;
            currency?: string;
            customer_email?: string;
            reason: string;
            status: string;
          }[];
        }[];
      }>(`/merchandising/returns/by-style?start_date=${startDate}&end_date=${endDate}`, { timeoutMs: 600000 }),

    connection: () =>
      request<{
        status: string;
        api_name: string;
        base_url: string;
        store_id: string;
        token_configured: boolean;
      }>("/merchandising/returns/connection"),

    rawData: (startDate?: string, endDate?: string, days = 30, live = false) => {
      const params = new URLSearchParams();
      if (startDate) params.set("start_date", startDate);
      if (endDate) params.set("end_date", endDate);
      if (days) params.set("days", String(days));
      if (live) params.set("live", "true");
      return request<{
        start_date: string;
        end_date: string;
        days: number;
        total_items: number;
        total_orders: number;
        total_amount: number;
        top_reason: string;
        items: {
          return_id: string;
          order_id?: string;
          order_number: string;
          date: string;
          return_date?: string;
          image_src?: string;
          product_name?: string;
          product_id?: string;
          variant_name?: string;
          sku: string;
          style: string;
          size: string;
          quantity?: number;
          price?: number | string;
          currency?: string;
          customer_email?: string;
          customer_name?: string;
          reason: string;
          status: string;
          return_type?: string;
          customer_comment?: string;
          order_total?: string | number;
          order_discounts?: string | number;
          shipping_cost?: string | number;
          taxes?: string | number;
        }[];
      }>(`/merchandising/returns/raw-data?${params.toString()}`, { timeoutMs: 600000 });
    }
  },

  templateSheet: {
    getWorkflowExample: (sheetRow: number) =>
      request<{ image: { url: string; filename: string; mime_type: string; byte_size: number; updated_at: string; updated_by: string } | null }>(`/merchandising/template-sheet/viktor_logs/workflow-example/${sheetRow}`),
    uploadWorkflowExample: (sheetRow: number, file: File) =>
      uploadApiFile<{ ok: boolean; image: { url: string; filename: string; mime_type: string; byte_size: number; updated_at: string; updated_by: string } }>(`/merchandising/template-sheet/viktor_logs/workflow-example/${sheetRow}`, file),
    deleteWorkflowExample: (sheetRow: number) =>
      request<{ ok: boolean }>(`/merchandising/template-sheet/viktor_logs/workflow-example/${sheetRow}`, { method: "DELETE" }),
    uploadWorkflowInputFile: (sheetRow: number, file: File) =>
      uploadApiFile<{ ok: boolean; file: { filename: string; url: string; mime_type: string; byte_size: number } }>(`/merchandising/template-sheet/viktor_logs/workflow-input-file/${sheetRow}`, file),
    invoiceConfig: () =>
      request<{ stores: any[]; templates: any[] }>("/merchandising/template-sheet/viktor_logs/invoice-config"),
    uploadInvoiceTemplate: (fileName: string, content: string) =>
      request<{ ok: boolean; template: any }>("/merchandising/template-sheet/viktor_logs/invoice-template", {
        method: "POST",
        body: JSON.stringify({ file_name: fileName, content }),
      }),
    deleteInvoiceTemplate: (templateKey: string) =>
      request<{ ok: boolean; template_key: string }>(`/merchandising/template-sheet/viktor_logs/invoice-template/${encodeURIComponent(templateKey)}`, {
        method: "DELETE",
      }),
    invoiceOrders: (storeKey: string, query = "", options: { signal?: AbortSignal } = {}) =>
      request<{ orders: any[] }>(`/merchandising/template-sheet/viktor_logs/invoice-orders?store_key=${encodeURIComponent(storeKey)}&query=${encodeURIComponent(query)}`, options),
    createInvoiceRequest: (data: {
      dashboard_row: number;
      store_key: string;
      template_key: string;
      order_name: string;
      invoice_data: Record<string, any>;
      action: "preview" | "finalize";
      revision_of?: string;
      discount_type?: string;
      discount_value?: string;
      refresh_data?: boolean;
    }) => request<{ ok: boolean; request_id: string; status: string; action: string }>("/merchandising/template-sheet/viktor_logs/invoice-request", {
      method: "POST",
      body: JSON.stringify(data),
    }),
    createNewTaskRequest: (data: { task_goal: string; detailed_prompt: string; links_files?: string }) =>
      request<{ ok: boolean; request_id: string; sheet_row: number | null; status: string; previous_process_run_ids: string[] }>("/merchandising/template-sheet/viktor_logs/new-task-request", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    getProcessLog: (params: {
      run_id?: string;
      request_id?: string;
      dashboard_row?: number;
      sheet_row?: number;
      since?: string;
      request_input?: string;
      exclude_run_ids?: string[];
      allow_ambiguous?: boolean;
    }, options: { signal?: AbortSignal } = {}) => {
      const q = new URLSearchParams();
      if (params.run_id) q.set("run_id", params.run_id);
      if (params.request_id) q.set("request_id", params.request_id);
      if (params.dashboard_row !== undefined && params.dashboard_row !== null) q.set("dashboard_row", String(params.dashboard_row));
      if (params.sheet_row !== undefined && params.sheet_row !== null) q.set("sheet_row", String(params.sheet_row));
      if (params.since) q.set("since", params.since);
      if (params.request_input) q.set("request_input", params.request_input);
      if (params.exclude_run_ids?.length) q.set("exclude_run_ids", params.exclude_run_ids.join(","));
      if (params.allow_ambiguous) q.set("allow_ambiguous", "true");
      // Process Logs is live execution state. A unique poll value plus
      // `no-store` prevents browsers and intermediary caches from replaying
      // an earlier snapshot for an otherwise identical run_id URL.
      q.set("_poll", String(Date.now()));
      return request<ProcessLogResponse>(`/merchandising/template-sheet/viktor_logs/process-log?${q.toString()}`, { ...options, cache: "no-store" });
    },
    approveViktorProcessLog: (params: { run_id: string; sheet_row?: number }) => {
      return request<{ ok: boolean; approved: boolean; sheet_row: number; run_id: string }>(
        `/merchandising/template-sheet/viktor_logs/process-log/approve`,
        {
          method: "POST",
          body: JSON.stringify(params),
        }
      );
    },
    forSheet: (sheetKey = "template", tabName?: string) => {
      const base = `/merchandising/template-sheet/${encodeURIComponent(sheetKey)}`;
      const qs = tabName ? `?tab=${encodeURIComponent(tabName)}` : "";
      return {
        get: ({ refresh = false, metadata = false, live = false, ...options }: { signal?: AbortSignal; refresh?: boolean; metadata?: boolean; live?: boolean } = {}) =>
          request<{ headers: string[]; columns?: { name: string; col_index: number; letter?: string }[]; rows: any[]; spreadsheet_id: string; sheet_name: string; source_url?: string }>(`${base}${qs}${refresh || metadata || live ? `${qs ? "&" : "?"}${[refresh ? "refresh=true" : "", metadata ? "metadata=true" : "", live ? "live=true" : ""].filter(Boolean).join("&")}` : ""}`, { ...options, ...(sheetKey === "viktor_logs" ? { cache: "no-store" as const } : {}) }),
        updateCell: (data: { sheet_row: number; col_index: number; value: any }) =>
          request<{ ok: boolean; cell: string; value: any }>(`${base}/cell${qs}`, {
            method: "PUT",
            body: JSON.stringify(data),
          }),
        batchUpdate: (data: { updates: { sheet_row: number; col_index: number; value: any }[] }) =>
          request<{ ok: boolean; count: number }>(`${base}/batch-update${qs}`, {
            method: "PUT",
            body: JSON.stringify(data),
          }),
        runWorkflow: (data: { sheet_row: number; input_value: string; custom_changes?: string }) =>
          request<{ ok: boolean; sheet_row: number; input_value: string; custom_changes: string; run_it: boolean; previous_process_run_ids?: string[]; started_at?: string }>(`${base}/run-workflow${qs}`, {
            method: "POST",
            body: JSON.stringify(data),
          }),
        addRow: (data: { values: any[]; sheet_row?: number }) =>
          request<{ ok: boolean; sheet_row?: number; row?: any }>(`${base}/row${qs}`, {
            method: "POST",
            body: JSON.stringify(data),
          }),
        addColumn: (data: { name: string }) =>
          request<{ ok: boolean; column: string; cell: string }>(`${base}/column${qs}`, {
            method: "POST",
            body: JSON.stringify(data),
          }),
        deleteRow: (sheetRow: number) =>
          request<{ ok: boolean }>(`${base}/row/${sheetRow}${qs}`, {
            method: "DELETE",
          }),
        deleteColumn: (colIndex: number) =>
          request<{ ok: boolean }>(`${base}/column/${colIndex}${qs}`, {
            method: "DELETE",
          }),
        updateColumn: (data: { col_index: number; name: string }) =>
          request<{ ok: boolean }>(`${base}/column${qs}`, {
            method: "PUT",
            body: JSON.stringify(data),
          }),
      };
    },
    get: () =>
      request<{ headers: string[]; columns?: { name: string; col_index: number; letter?: string }[]; rows: any[]; spreadsheet_id: string; sheet_name: string }>("/merchandising/template-sheet"),
    updateCell: (data: { sheet_row: number; col_index: number; value: any }) =>
      request<{ ok: boolean; cell: string; value: any }>("/merchandising/template-sheet/cell", {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    addRow: (data: { values: any[] }) =>
      request<{ ok: boolean }>("/merchandising/template-sheet/row", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    addColumn: (data: { name: string }) =>
      request<{ ok: boolean; column: string; cell: string }>("/merchandising/template-sheet/column", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    deleteRow: (sheetRow: number) =>
      request<{ ok: boolean }>("/merchandising/template-sheet/row/" + sheetRow, {
        method: "DELETE",
      }),
    deleteColumn: (colIndex: number) =>
      request<{ ok: boolean }>("/merchandising/template-sheet/column/" + colIndex, {
        method: "DELETE",
      }),
    updateColumn: (data: { col_index: number; name: string }) =>
      request<{ ok: boolean }>("/merchandising/template-sheet/column", {
        method: "PUT",
        body: JSON.stringify(data),
      }),
  },

  manualReturnsSheet: {
    get: (refresh = false) =>
      request<{ headers: string[]; columns?: { name: string; col_index: number; letter?: string }[]; rows: any[]; spreadsheet_id: string; sheet_name: string }>(`/merchandising/returns/manual-sheet${refresh ? "?refresh=true" : ""}`),
    updateCell: (data: { sheet_row: number; col_index: number; value: any }) =>
      request<{ ok: boolean; cell: string; value: any }>("/merchandising/returns/manual-sheet/cell", {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    addRow: (data: { values: any[] }) =>
      request<{ ok: boolean }>("/merchandising/returns/manual-sheet/row", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    addColumn: (data: { name: string }) =>
      request<{ ok: boolean; column: string; cell: string }>("/merchandising/returns/manual-sheet/column", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    deleteRow: (sheetRow: number) =>
      request<{ ok: boolean }>("/merchandising/returns/manual-sheet/row/" + sheetRow, {
        method: "DELETE",
      }),
    deleteColumn: (colIndex: number) =>
      request<{ ok: boolean }>("/merchandising/returns/manual-sheet/column/" + colIndex, {
        method: "DELETE",
      }),
    updateColumn: (data: { col_index: number; name: string }) =>
      request<{ ok: boolean }>("/merchandising/returns/manual-sheet/column", {
        method: "PUT",
        body: JSON.stringify(data),
      }),
  },

  productivity: {
    getData: (force = false) =>
      request<{
        spreadsheet_id: string;
        dashboard: {
          headers: string[];
          columns?: { name: string; col_index: number; letter?: string }[];
          rows: Record<string, any>[];
        };
        unproductive_details: {
          headers: string[];
          rows: Record<string, any>[];
        };
      }>(`/productivity/data${force ? "?force=true" : ""}`, force ? { cache: "no-store" } : undefined),
    addDashboardColumn: (data: { name: string }) =>
      request<{ ok: boolean; column: string; cell: string; col_index: number; letter: string }>("/productivity/dashboard/column", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    deleteDashboardColumn: (colIndex: number) =>
      request<{ ok: boolean }>(`/productivity/dashboard/column/${colIndex}`, {
        method: "DELETE",
      }),
    updateDashboardCell: (data: { sheet_row: number; col_index: number; value: any }) =>
      request<{ ok: boolean; cell: string; value: any }>("/productivity/dashboard/cell", {
        method: "PUT",
        body: JSON.stringify(data),
      }),
  },

  customSheets: {
    create: (data: { section_group: string; label: string; sheet_url: string; tab_name: string; viewer_emails?: string; editor_emails?: string; fields?: string[]; initial_rows?: number }) =>
      request<{ sheet_key: string; section_group: string; label: string; sheet_url: string; tab_name: string; viewer_emails: string; editor_emails: string }>("/merchandising/template-sheet/custom", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    list: () =>
      request<any[]>("/merchandising/template-sheet/custom"),
    delete: (sheetKey: string) =>
      request<{ ok: boolean }>(`/merchandising/template-sheet/custom/${sheetKey}`, {
        method: "DELETE",
      }),
    getMeta: (sheetKey: string) =>
      request<any>(`/merchandising/template-sheet/custom/meta/${sheetKey}`),
    update: (sheetKey: string, data: { label: string; sheet_url: string; tab_name: string; viewer_emails: string; editor_emails: string }) =>
      request<{ ok: boolean }>(`/merchandising/template-sheet/custom/${sheetKey}`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    getTabs: (spreadsheetId: string) =>
      request<{ tabs: string[] }>(`/merchandising/template-sheet/custom/tabs?spreadsheet_id=${spreadsheetId}`),
    getPermissions: (spreadsheetId: string) =>
      request<{
        permissions: { id?: string; email: string; role: string }[];
        service_account_email?: string;
        has_edit_access?: boolean;
        service_account_role?: string;
        sa_status?: "not_added" | "viewer_only" | "editor";
        error?: string | null;
      }>(`/merchandising/template-sheet/custom/permissions?spreadsheet_id=${spreadsheetId}`),
    addPermission: (spreadsheetId: string, email: string, role: string) =>
      request<{ ok: boolean; permission: any }>("/merchandising/template-sheet/custom/permissions/add", {
        method: "POST",
        body: JSON.stringify({ spreadsheet_id: spreadsheetId, email, role }),
      }),
    updatePermission: (spreadsheetId: string, permissionId: string, role: string) =>
      request<{ ok: boolean; permission: any }>("/merchandising/template-sheet/custom/permissions/update", {
        method: "PUT",
        body: JSON.stringify({ spreadsheet_id: spreadsheetId, permission_id: permissionId, role }),
      }),
    removePermission: (spreadsheetId: string, permissionId: string) =>
      request<{ ok: boolean }>(`/merchandising/template-sheet/custom/permissions/remove?spreadsheet_id=${spreadsheetId}&permission_id=${permissionId}`, {
        method: "DELETE",
      }),
  },

  userUiPrefs: {
    /** Current user's own Products prefs (columns + bulk_tabs visibility) */
    getMe: () =>
      request<{ user_id: number; prefs: Record<string, Record<string, boolean>> }>("/user-ui-prefs/me"),

    /** Admin: fetch all non-admin users with their prefs */
    getAll: () =>
      request<{ user_id: number; name: string; email: string; role: string; is_active: boolean; prefs: Record<string, Record<string, boolean>> }[]>("/user-ui-prefs/all"),

    /** Admin: save one user's prefs */
    save: (userId: number, prefs: Record<string, Record<string, boolean>>) =>
      request<{ user_id: number; prefs: Record<string, Record<string, boolean>> }>(`/user-ui-prefs/${userId}`, {
        method: "PUT",
        body: JSON.stringify({ prefs }),
      }),

    /** Admin: save all users' prefs in one batch call */
    saveBatch: (items: { user_id: number; prefs: Record<string, Record<string, boolean>> }[]) =>
      request<{ saved: number }>("/user-ui-prefs/batch", {
        method: "PUT",
        body: JSON.stringify(items),
      }),
  },

  workfolio: {
    getProductivity: (forceRefresh?: boolean, startDate?: string, endDate?: string) => {
      const params = new URLSearchParams({ force_refresh: forceRefresh ? "true" : "false" });
      if (startDate) params.set("start_date", startDate);
      if (endDate) params.set("end_date", endDate);
      return request<any>(`/workfolio/productivity?${params.toString()}`);
    },
    getApps: (startDate: string, endDate: string, email: string, forceRefresh?: boolean) => {
      const params = new URLSearchParams({
        start_date: startDate,
        end_date: endDate,
        email,
        force_refresh: forceRefresh ? "true" : "false",
      });
      return request<{
        email: string;
        appDays: Record<string, { p: number; n: number; u: number; apps: { app: string; dur: string; durMin: number; cls: string }[] }>;
        weeklyApps: { app: string; dur: string; durMin: number; cls: string }[];
        apps_status: string;
        apps_notice: string | null;
      }>(`/workfolio/apps?${params.toString()}`);
    },
    getDirectory: () =>
      request<{ available: boolean; limitation: string | null; employees: { name: string; email: string }[] }>("/workfolio/directory"),
    getScreenshots: (email: string, date: string, offset = 0, limit = 24) => {
      const params = new URLSearchParams({
        date,
        offset: String(offset),
        limit: String(limit),
      });
      if (email) params.set("email", email);
      return request<{
        available: boolean;
        email: string;
        date: string;
        screenshots: { email: string; image_url: string; app_title: string; captured_at: string | null }[];
        next_offset: number | null;
        has_more: boolean;
        limitation: string | null;
      }>(`/workfolio/screenshots?${params.toString()}`);
    },
    getScreenshotVerdicts: (hour?: string) =>
      request<any>(`/workfolio/screenshot-verdicts${hour ? `?hour=${encodeURIComponent(hour)}` : ""}`),
    getScreenshotMonitoring: () =>
      request<WorkfolioScreenshotMonitoring>("/workfolio/screenshot-monitoring", { cache: "no-store" }),
    setScreenshotMonitoring: (enabled: boolean) =>
      request<WorkfolioScreenshotMonitoring>("/workfolio/screenshot-monitoring", {
        method: "PUT",
        body: JSON.stringify({ enabled }),
      }),
    getProductivityRules: (email: string) =>
      request<{ email: string; rules: WorkfolioProductivityRule[] }>(
        `/workfolio/productivity-rules${email ? `?email=${encodeURIComponent(email)}` : ""}`,
        { cache: "no-store" },
      ),
    createProductivityRule: (rule: {
      employee_email: string;
      classification: "productive" | "unproductive";
      match_type: "domain" | "app" | "keyword";
      value: string;
    }) => request<WorkfolioProductivityRule>("/workfolio/productivity-rules", {
      method: "POST",
      body: JSON.stringify(rule),
    }),
    updateProductivityRule: (
      id: number,
      changes: { classification?: "productive" | "unproductive"; enabled?: boolean },
    ) => request<WorkfolioProductivityRule>(`/workfolio/productivity-rules/${id}`, {
      method: "PATCH",
      body: JSON.stringify(changes),
    }),
    deleteProductivityRule: (id: number) =>
      request<{ deleted: boolean }>(`/workfolio/productivity-rules/${id}`, { method: "DELETE" }),
    getUnproductive: (email: string, date: string) => {
      const params = new URLSearchParams({ email, date });
      return request<{
        email: string;
        date: string;
        count: number;
        scan_started_at: string | null;
        last_scan_at: string | null;
        results: { id: number; captured_at: string | null; app: string; reason: string; image_url: string }[];
      }>(`/workfolio/unproductive?${params.toString()}`, { cache: "no-store" });
    },
    getUnproductiveImage: async (id: number) => {
      const token = getToken();
      const res = await fetch(`${BASE}/workfolio/unproductive/${id}/image`, {
        cache: "no-store",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: res.statusText }));
        throw new ApiError(responseErrorMessage(err.detail, "Unable to load screenshot"), res.status);
      }
      return res.blob();
    },
  },

  listingHealth: {
    getListingHealth: (forceRefresh?: boolean) =>
      request<any>(`/products/listing-health?force_refresh=${forceRefresh ? "true" : "false"}`),
    getGmcStatus: (parentSku: string, variantSkus: string[]) =>
      request<any>("/products/listing-health/gmc-status", {
        method: "POST",
        timeoutMs: 120000,
        body: JSON.stringify({ parentSku, variantSkus }),
      }),
    getUsers: () =>
      request<any>("/products/listing-health/users"),
    assignIssue: (payload: {
      parentSku: string;
      userId: number | null;
      productTitle: string;
      vendor: string;
      issues: any[];
      health: string;
    }) =>
      request<any>("/products/listing-health/assign", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
  },

  riskyOrders: {
    getData: (force = false, metadata = false) =>
      request<any>(`/risky-orders/data${force || metadata ? `?${[force ? "force=true" : "", metadata ? "metadata=true" : ""].filter(Boolean).join("&")}` : ""}`, force ? { cache: "no-store", timeoutMs: 60000 } : { timeoutMs: 60000 }),
    updateCell: (payload: { sheet_row: number; col_index: number; value: string }) =>
      request<any>("/risky-orders/cell", {
        method: "PUT",
        body: JSON.stringify(payload),
        timeoutMs: 120000,
      }),
  },
  /* Renamed from `faireCustomerDetails` on 16 Sep 2026. It reads four stores'
     directories now — FAIRE, TDO, WDO and KOS — and a name that says "faire"
     for a call that fetches a KOS shop is the kind of small lie that costs
     somebody an afternoon a year from now. */
  customerDirectory: {
    /** One customer's enrichment. `details` is null when no sheet has a row
     *  for them, which is the ordinary case rather than an error.
     *
     *  `store` is not optional in practice: 114 KOS customer names also exist
     *  in WDO as different people, and without it the lookup can hand back the
     *  wrong shop's storefront. It is typed optional only because the backend
     *  still resolves a bare name for any caller not yet passing one. */
    /* `customerIds` is every `customer_master` id behind the W List row — one
       for an ordinary customer, one per store for a merged one — so each
       store's directory row is checked against that store's own customer. */
    get: (customerName: string, store?: string, customerIds: number[] = []) =>
      request<{ details: CustomerDirectoryDetails | null }>(
        `/customer-master/directory-details?customer_name=${encodeURIComponent(customerName)}`
        + (store ? `&store=${encodeURIComponent(store)}` : "")
        + customerIds.filter(id => Number.isInteger(id) && id > 0).map(id => `&customer_ids=${id}`).join(""),
      ),
    /** Re-read the sheets and replace the local copy. Needs W List edit rights.
     *  Omit `store` for all of them. One store failing does not fail the rest —
     *  read `errors` as well as `stores`. */
    sync: (store?: string) =>
      request<{
        stores: Record<string, { store: string; stored: number; sheet_rows: number; dropped_no_findings: number }>;
        errors: Record<string, string>;
        stored: number; sheet_rows: number; synced_at: string | null; ok: boolean;
      }>(
        `/customer-master/directory-details/sync${store ? `?store=${encodeURIComponent(store)}` : ""}`,
        { method: "POST" },
      ),
    /** What the Connections tab prints: one line per store — which workbook,
     *  how many customers are cached and when it was last read. */
    status: () =>
      request<{
        rows: number; synced_at: string | null;
        stores: {
          store: string; label: string; rows: number; synced_at: string | null;
          sheet_url: string; tabs: { gid: string; url: string }[]; env_var: string;
        }[];
        sheet_url: string; sheet_tab: string; sheet_gid: string; env_var: string;
        refresh_hours: number; columns: string[];
      }>(
        "/customer-master/directory-details/status",
      ),
  },

  vendorTracker: {
    getData: <T = unknown>(force = false) =>
      request<T>(
        `/operations/vendor-tracker${force ? "?force=true" : ""}`,
        force ? { cache: "no-store", timeoutMs: 60000 } : { timeoutMs: 60000 },
      ),
  },
  preorderDashboard: {
    getData: () =>
      request<any>(`/preorder-dashboard/data?_poll=${Date.now()}`, { cache: "no-store" }),
    getConfig: () =>
      request<any>("/preorder-dashboard/config"),
    updateConfig: (sheetUrl: string) =>
      request<any>("/preorder-dashboard/config", {
        method: "POST",
        body: JSON.stringify({ sheet_url: sheetUrl }),
      }),
    updateCell: (payload: { sheet_url?: string; sheet_row: number; col_index: number; col_name: string; value: string }) =>
      request<any>("/preorder-dashboard/update-cell", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    addColumn: (payload: { sheet_url?: string; name: string }) =>
      request<any>("/preorder-dashboard/add-column", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    renameColumn: (payload: { sheet_url?: string; col_index: number; old_name: string; new_name: string }) =>
      request<any>("/preorder-dashboard/rename-column", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    deleteColumn: (payload: { sheet_url?: string; col_index: number; col_name: string }) =>
      request<any>("/preorder-dashboard/delete-column", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    addRow: (payload: any) =>
      request<any>("/preorder-dashboard/add-row", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    deleteRow: (payload: { sheet_url?: string; sheet_row: number }) =>
      request<any>("/preorder-dashboard/delete-row", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
  },
  customPages: {
    listReachOutUsers: () => request<{
      users: Array<{ id: number; name: string; email: string }>;
    }>("/custom-pages/reach-out-users"),
    getConnectionCatalog: () => request<{
      providers: Array<{ id: string; group: "shopify" | "ga4" | "google_sheets" | "gmc" | "database" | "klaviyo" | "meta_ads"; label: string; description: string; unique_key: string; can_insert: boolean }>;
      templates: Array<{ id: CustomPageTemplateType; label: string; capabilities: Record<string, unknown> }>;
      stores: Array<{ value: string; label: string; collections_url?: string }>;
      page_presets: Array<{
        id: string; label: string; template_type: CustomPageTemplateType; source_type: "sheet" | "database";
        columns: Array<{ name: string; type: "text" | "number" | "date" | "url" | "boolean"; required: boolean; filterable: boolean }>;
        providers: string[]; default_providers: string[];
        default_tabs?: Array<{ id: string; label: string; columns: string[] }>;
        shared_key_column?: string;
      }>;
      data_sources: Array<{
        id: string; label: string; description: string; source_type: "sheet" | "database";
        columns: Array<{ name: string; type: "text" | "number" | "date" | "url" | "boolean"; required: boolean; filterable: boolean }>;
        providers: string[]; default_providers: string[];
        default_tabs?: Array<{ id: string; label: string; columns: string[] }>;
        shared_key_column?: string; recommended_template: CustomPageTemplateType;
      }>;
    }>("/custom-pages/connection-catalog"),
    list: () => request<Array<{
      id: string;
      title: string;
      icon: string;
      template_type: CustomPageTemplateType;
      data_source_id: string;
      source_type: "sheet" | "database";
      sheet_url: string;
      tab_name: string;
      sources: Array<{ id: string; sheet_url: string; tab_name: string; label: string }>;
      filter_config: { columns: string[]; default_filters: Record<string, string> } | null;
      database_config: { columns: Array<{ name: string; type: "text" | "number" | "date" | "url" | "boolean"; required: boolean; filterable: boolean }>; default_filters: Record<string, string> } | null;
      tools_config: { search: boolean; filter: boolean; table: boolean; columns: boolean; sorting: boolean; pagination: boolean };
      sidebar_section: string | null;
      updated_at: string | null;
    }>>("/custom-pages"),
    create: (payload: {
      title: string;
      icon?: string;
      template_type?: CustomPageTemplateType;
      data_source_id?: string;
      source_type?: "sheet" | "database";
      sheet_url?: string;
      tab_name?: string;
      sources?: Array<{ id?: string; sheet_url: string; tab_name: string; label?: string }>;
      database_config?: { columns: Array<{ name: string; type: "text" | "number" | "date" | "url" | "boolean"; required: boolean; filterable: boolean }>; default_filters: Record<string, string> };
      filter_config?: { columns: string[]; default_filters: Record<string, string> };
      confirm_source_change?: boolean;
      reach_out_user_ids?: number[];
      tools_config: { search: boolean; filter: boolean; table: boolean; columns: boolean; sorting: boolean; pagination: boolean };
    }) => request<{ id: string; title: string }>("/custom-pages", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
    update: (id: string, payload: {
      title: string;
      icon?: string;
      template_type?: CustomPageTemplateType;
      data_source_id?: string;
      source_type?: "sheet" | "database";
      sheet_url?: string;
      tab_name?: string;
      sources?: Array<{ id?: string; sheet_url: string; tab_name: string; label?: string }>;
      database_config?: { columns: Array<{ name: string; type: "text" | "number" | "date" | "url" | "boolean"; required: boolean; filterable: boolean }>; default_filters: Record<string, string> };
      filter_config?: { columns: string[]; default_filters: Record<string, string> };
      confirm_source_change?: boolean;
      reach_out_user_ids?: number[];
      tools_config: { search: boolean; filter: boolean; table: boolean; columns: boolean; sorting: boolean; pagination: boolean };
    }) => request<{ id: string; title: string }>(`/custom-pages/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
    delete: (id: string) => request<{ status: string; id: string }>(`/custom-pages/${id}`, {
      method: "DELETE",
    }),
    updateSidebarPlacement: (id: string, section: string | null) => request<{ id: string; sidebar_section: string | null }>(`/custom-pages/${id}/sidebar-placement`, {
      method: "PATCH",
      body: JSON.stringify({ section }),
    }),
    previewSheetColumns: (sources: Array<{ id?: string; sheet_url: string; tab_name: string; label?: string }>) => request<{
      headers: string[];
      columns: Array<{ name: string; type: "text" | "integer" | "number" | "currency" | "percentage" | "date" | "datetime" | "boolean" | "url" | "image" | "video" | "email" | "phone" | "json"; confidence: number; sample_count: number; unique_count: number }>;
      column_types: Record<string, string>;
    }>("/custom-pages/preview-sheet-columns", {
      method: "POST",
      body: JSON.stringify({ sources }),
    }),
    addColumn: (id: string, payload: { name: string; type?: "text" | "number" | "date" | "url" | "boolean"; column_type?: "dropdown" | "text" | "boolean" | "emoji" | "color" | "date" | "url"; options?: string[]; initial_value?: string; source_id?: string }) => request<{
      ok: boolean; source_type: "sheet" | "database"; column: { name: string; type: string; ui_type?: string; options?: string[] }; source_id?: string;
    }>(`/custom-pages/${id}/columns`, {
      method: "POST", body: JSON.stringify(payload),
    }),
    updateColumn: (id: string, column: string, payload: { name: string; type: "text" | "number" | "date" | "url" | "boolean"; column_type: "dropdown" | "text" | "boolean" | "emoji" | "color" | "date" | "url"; options?: string[]; required?: boolean; filterable?: boolean; source_id?: string }) => request<{
      ok: boolean; source_type: "sheet" | "database"; old_name: string; column: { name: string; type: string; ui_type?: string; options?: string[]; required?: boolean; filterable?: boolean }; source_id?: string;
    }>(`/custom-pages/${id}/columns/${encodeURIComponent(column)}`, {
      method: "PATCH", body: JSON.stringify(payload),
    }),
    addColumnOption: (id: string, column: string, value: string) => request<{ ok: boolean; column: string; value: string; options: string[] }>(`/custom-pages/${id}/columns/${encodeURIComponent(column)}/options`, {
      method: "POST", body: JSON.stringify({ value }),
    }),
    deleteColumnOption: (id: string, column: string, value: string) => request<{ ok: boolean; column: string; value: string; options: string[] }>(`/custom-pages/${id}/columns/${encodeURIComponent(column)}/options/${encodeURIComponent(value)}`, {
      method: "DELETE",
    }),
    clearColumnValues: (id: string, column: string, sourceId?: string) => request<{ ok: boolean; source_type: "sheet" | "database"; column: string; source_id?: string; cleared: number }>(`/custom-pages/${id}/columns/${encodeURIComponent(column)}/clear${sourceId ? `?source_id=${encodeURIComponent(sourceId)}` : ""}`, {
      method: "POST",
    }),
    applyColumnValue: (id: string, column: string, value: string, sourceId?: string) => request<{ ok: boolean; source_type: "sheet" | "database"; column: string; source_id?: string; value: string; updated: number }>(`/custom-pages/${id}/columns/${encodeURIComponent(column)}/apply${sourceId ? `?source_id=${encodeURIComponent(sourceId)}` : ""}`, {
      method: "POST", body: JSON.stringify({ value }),
    }),
    deleteColumn: (id: string, column: string, sourceId?: string) => request<{ ok: boolean; source_type: "sheet" | "database"; column: string; source_id?: string; already_deleted?: boolean }>(`/custom-pages/${id}/columns/${encodeURIComponent(column)}${sourceId ? `?source_id=${encodeURIComponent(sourceId)}` : ""}`, {
      method: "DELETE",
    }),
    updateSheetCells: (id: string, updates: Array<{ row_id: string; column: string; value: string }>) => request<{ ok: boolean; updated: number }>(`/custom-pages/${id}/sheet/cells`, {
      method: "PUT", body: JSON.stringify({ updates }),
    }),
    getTagCatalog: (id: string, sourceId: string | undefined, recordKey: string, recordName: string) => {
      const params = new URLSearchParams({ record_key: recordKey, record_name: recordName });
      if (sourceId) params.set("source_id", sourceId);
      return request<{
        exists: boolean; record_exists: boolean; tab_name: string; sheet_url: string; source_id: string; categories: Array<{ name: string; tags: string[] }>; selected_tags: string[];
      }>(`/custom-pages/${id}/tag-catalog?${params.toString()}`);
    },
    initializeTagCatalog: (id: string, sourceId?: string) => request<{
      ok: boolean; exists: boolean; tab_name: string; source_id: string; created: boolean;
    }>(`/custom-pages/${id}/tag-catalog/initialize${sourceId ? `?source_id=${encodeURIComponent(sourceId)}` : ""}`, {
      method: "POST",
    }),
    saveTagCatalog: (id: string, payload: { categories: Array<{ name: string; tags: string[] }>; previous_category_names: string[]; record_key: string; record_name: string; selected_tags: string[] }, sourceId?: string) => request<{
      ok: boolean; exists: boolean; record_exists: boolean; tab_name: string; sheet_url: string; source_id: string; categories: Array<{ name: string; tags: string[] }>; selected_tags: string[];
    }>(`/custom-pages/${id}/tag-catalog${sourceId ? `?source_id=${encodeURIComponent(sourceId)}` : ""}`, {
      method: "PUT", body: JSON.stringify(payload),
    }),
    createRow: (id: string, values: Record<string, string>) => request<{ id: string; values: Record<string, string> }>(`/custom-pages/${id}/rows`, {
      method: "POST",
      body: JSON.stringify({ values }),
    }),
    saveRowsBulk: (id: string, rows: Array<{ id?: string; values: Record<string, string> }>) => request<{ created: number; updated: number; skipped: number; created_ids: string[]; updated_ids: string[] }>(`/custom-pages/${id}/rows/bulk`, {
      method: "POST",
      body: JSON.stringify({ rows, skip_duplicates: true }),
    }),
    updateRow: (id: string, rowId: string, values: Record<string, string>) => request<{ id: string; values: Record<string, string> }>(`/custom-pages/${id}/rows/${rowId}`, {
      method: "PUT",
      body: JSON.stringify({ values }),
    }),
    deleteRowsBulk: (id: string, rowIds: string[]) => request<{ status: string; deleted_count: number }>(`/custom-pages/${id}/rows/delete-bulk`, {
      method: "POST",
      body: JSON.stringify({ row_ids: rowIds }),
    }),
    deleteRow: (id: string, rowId: string) => request<{ status: string; id: string }>(`/custom-pages/${id}/rows/${rowId}`, {
      method: "DELETE",
    }),
    importSheet: (id: string, payload: { sheet_url: string; tab_name: string; skip_duplicates?: boolean }) => request<{ imported: number; skipped: number; total_sheet_rows: number; matched_columns: string[] }>(`/custom-pages/${id}/import-sheet`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
    listConnections: (id: string) => request<Array<{
      id: string; page_id: string; name: string; kind: "sheet" | "api" | "webhook"; enabled: boolean;
      config: Record<string, any>; has_secret: boolean; schedule_minutes: number; sync_mode: "append" | "upsert" | "refresh";
      unique_key: string | null; last_status: string | null; last_error: string | null; last_run_at: string | null;
      next_run_at: string | null; webhook_url?: string;
    }>>(`/custom-pages/${id}/connections`),
    createConnection: (id: string, payload: Record<string, any>) => request<any>(`/custom-pages/${id}/connections`, {
      method: "POST", body: JSON.stringify(payload),
    }),
    updateConnection: (id: string, connectionId: string, payload: Record<string, any>) => request<any>(`/custom-pages/${id}/connections/${connectionId}`, {
      method: "PUT", body: JSON.stringify(payload),
    }),
    deleteConnection: (id: string, connectionId: string) => request<{ status: string; id: string }>(`/custom-pages/${id}/connections/${connectionId}`, {
      method: "DELETE",
    }),
    syncConnection: (id: string, connectionId: string, cachedOnly = false, bootstrapOnly = false) => request<any>(`/custom-pages/${id}/connections/${connectionId}/sync${cachedOnly ? "?cached_only=true" : bootstrapOnly ? "?bootstrap_only=true" : ""}`, {
      method: "POST",
    }),
    startConnectionSync: (id: string, connectionId: string) => request<{ id: string; status: string; already_running: boolean }>(`/custom-pages/${id}/connections/${connectionId}/sync/start`, {
      method: "POST",
    }),
    startProductSync: (id: string) => request<{ runs: Array<{ connection_id: string; id: string }> }>(`/custom-pages/${id}/connections/sync-products`, {
      method: "POST",
    }),
    connectionRuns: (id: string, connectionId: string) => request<Array<{
      id: string; trigger_type: string; status: string; rows_read: number; rows_inserted: number; rows_updated: number;
      rows_skipped: number; error_message: string | null; started_at: string; completed_at: string | null;
    }>>(`/custom-pages/${id}/connections/${connectionId}/runs`),
    getConnectionRun: (id: string, connectionId: string, runId: string) => request<{
      id: string; trigger_type: string; status: "running" | "success" | "failed"; rows_read: number; rows_inserted: number; rows_updated: number;
      rows_skipped: number; error_message: string | null; started_at: string; completed_at: string | null;
    }>(`/custom-pages/${id}/connections/${connectionId}/runs/${runId}`),
    getWorkspace: (id: string) => request<{ config: Record<string, any> }>(`/custom-pages/${id}/workspace`),
    saveWorkspace: (id: string, config: Record<string, any>) => request<{ config: Record<string, any> }>(`/custom-pages/${id}/workspace`, {
      method: "PUT", body: JSON.stringify({ config }),
    }),
    patchWorkspace: (id: string, config: Record<string, any>) => request<{ config: Record<string, any> }>(`/custom-pages/${id}/workspace`, {
      method: "PUT", body: JSON.stringify({ config, merge: true }),
    }),
    getAdsHierarchy: (id: string, rowId: string) => request<{ ads: Record<string, any>[]; start: string; end: string }>(
      `/custom-pages/${encodeURIComponent(id)}/ads-hierarchy?row_id=${encodeURIComponent(rowId)}`,
    ),
    getRowContent: (id: string, sourceKey: string, rowId: string) => request<{
      items: Record<string, { kind: string; value: Record<string, any>; updated_at?: string }>;
    }>(`/custom-pages/${id}/row-content?source_key=${encodeURIComponent(sourceKey)}&row_id=${encodeURIComponent(rowId)}`),
    saveRowContent: (id: string, payload: { source_key: string; row_id: string; content_id: string; content_kind: string; value: Record<string, any> }) => request<{ ok: boolean; content_id: string }>(`/custom-pages/${id}/row-content`, {
      method: "PUT", body: JSON.stringify(payload),
    }),
    saveOrderWorkState: (id: string, recordKey: string, payload: { source_tab: string; order_number?: string; sku?: string; group_name?: string; work_status: string; assignee_id?: number | null; notes?: string; source_status?: string }) => request<{ ok: boolean; record_key: string; work_status: string; assignee_id: number | null; assignee: string; notes: string; source_status_snapshot: string; updated_at: string }>(`/custom-pages/${id}/order-work-state/${encodeURIComponent(recordKey)}`, {
      method: "PUT", body: JSON.stringify(payload),
    }),
    getCharts: (id: string, params: { source_id?: string; search?: string; filters?: Record<string, string>; date_from?: string; date_to?: string }) => {
      const qs = new URLSearchParams();
      if (params.source_id) qs.set("source_id", params.source_id);
      if (params.search) qs.set("search", params.search);
      if (params.filters) qs.set("filters", JSON.stringify(params.filters));
      if (params.date_from) qs.set("date_from", params.date_from);
      if (params.date_to) qs.set("date_to", params.date_to);
      return request<{ charts: Array<{ title: string; x: string; y: string[]; missing: string[]; points: Array<{ x: string; y0?: number; y1?: number }> }> }>(`/custom-pages/${encodeURIComponent(id)}/charts?${qs}`);
    },
    getData: (id: string, params?: { source_id?: string; search?: string; page?: number; limit?: number; sort_col?: string; sort_dir?: string; filters?: Record<string, string>; date_from?: string; date_to?: string; product_store?: string; analytics_window?: 7 | 14 | 30 | 60 | 90 | 365; refresh?: boolean }) => {
      const qs = new URLSearchParams();
      if (params?.source_id) qs.set("source_id", params.source_id);
      if (params?.search) qs.set("search", params.search);
      if (params?.page) qs.set("page", String(params.page));
      if (params?.limit) qs.set("limit", String(params.limit));
      if (params?.sort_col) qs.set("sort_col", params.sort_col);
      if (params?.sort_dir) qs.set("sort_dir", params.sort_dir);
      if (params?.filters !== undefined) qs.set("filters", JSON.stringify(params.filters));
      if (params?.date_from) qs.set("date_from", params.date_from);
      if (params?.date_to) qs.set("date_to", params.date_to);
      if (params?.product_store && params.product_store !== "all") qs.set("product_store", params.product_store);
      if (params?.analytics_window) qs.set("analytics_window", String(params.analytics_window));
      if (params?.refresh) qs.set("refresh", "true");
      const queryStr = qs.toString() ? `?${qs.toString()}` : "";
      return request<{
        id: string;
        title: string;
        template_type: CustomPageTemplateType;
        data_source_id: string;
        source_type: "sheet" | "database";
        sheet_url: string;
        tab_name: string;
        sources: Array<{ id: string; sheet_url: string; tab_name: string; label: string }>;
        database_config: { columns: Array<{ name: string; type: "text" | "number" | "date" | "url" | "boolean"; required: boolean; filterable: boolean }>; default_filters: Record<string, string> } | null;
        filter_config: { columns: string[]; default_filters: Record<string, string> };
        active_source_id: string | null;
        headers: string[];
        columns: Array<{ name: string; type: "text" | "integer" | "number" | "currency" | "percentage" | "date" | "datetime" | "boolean" | "url" | "image" | "video" | "email" | "phone" | "json"; confidence: number; sample_count: number; unique_count: number }>;
        column_types: Record<string, "text" | "integer" | "number" | "currency" | "percentage" | "date" | "datetime" | "boolean" | "url" | "image" | "video" | "email" | "phone" | "json">;
        rows: Array<Record<string, string>>;
        filter_options: Record<string, string[]>;
        source_total_rows: number;
        total_rows: number;
        page: number;
        limit: number;
        total_pages: number;
        tools_config: { search: boolean; filter: boolean; table: boolean; columns: boolean; sorting: boolean; pagination: boolean };
        reach_out_users: Array<{ id: number; name: string }>;
        warning?: string | null;
        last_successful_refresh?: string | null;
        initial_sync_pending?: boolean;
        order_lookup_pending?: boolean;
        queue_counts?: Record<string, { pending: number; completed: number; total: number }>;
        oos_summary?: { styles: number; skus: number; orders: number; quantity: number } | null;
        oos_status_counts?: { all: number; out_of_stock: number; low_stock: number; back_in_stock: number } | null;
        analytics_window: 7 | 14 | 30 | 60 | 90 | 365 | null;
        date_filter_column: string | null;
        updated_at: string | null;
        read_only_source?: boolean;
        source_notice?: string;
      }>(`/custom-pages/${id}/data${queryStr}`);
    },
  },
  customPageWorkfolio: {
    getProductivity: (pageId: string, startDate: string, endDate: string, forceRefresh = false, signal?: AbortSignal) => {
      const params = new URLSearchParams({ start_date: startDate, end_date: endDate, force_refresh: String(forceRefresh) });
      return workfolioRead<WorkfolioSnapshot>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/productivity?${params}`, signal);
    },
    getApps: async (pageId: string, startDate: string, endDate: string, email: string, forceRefresh = false, includeRecords = false, signal?: AbortSignal): Promise<WorkfolioAppHistory> => {
      const params = new URLSearchParams({ start_date: startDate, end_date: endDate, email, force_refresh: String(forceRefresh), resumable: "true" });
      if (includeRecords) params.set("include_records", "true");
      let restarted = false;
      const seen = new Set<string>();
      for (;;) {
        signal?.throwIfAborted();
        let result: WorkfolioAppHistory;
        try {
          result = await workfolioRead<WorkfolioAppHistory>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/apps?${params}`, signal);
        } catch (reason) {
          if (reason instanceof ApiError && reason.status === 409 && !restarted) {
            restarted = true;
            params.delete("continuation");
            seen.clear();
            continue;
          }
          throw reason;
        }
        if (!result.continuation) return result;
        if (seen.has(result.continuation) || seen.size >= 500) throw new Error("App history did not complete. Select a shorter reporting range and retry.");
        seen.add(result.continuation);
        params.set("continuation", result.continuation);
        params.set("force_refresh", "false");
      }
    },
    listReviews: (pageId: string, startDate: string, endDate: string, signal?: AbortSignal) => {
      const params = new URLSearchParams({ start_date: startDate, end_date: endDate });
      return workfolioRead<WorkfolioReviewResponse>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/reviews?${params}`, signal);
    },
    getReviewSummary: (pageId: string, startDate: string, endDate: string, signal?: AbortSignal) => {
      const params = new URLSearchParams({ start_date: startDate, end_date: endDate });
      return workfolioRead<WorkfolioReviewSummary & { source_fetched_at?: string; cache_age_seconds?: number; freshness_ttl_seconds?: number; source_stale?: boolean }>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/review-summary?${params}`, signal);
    },
    saveRules: (pageId: string, rules: WorkfolioReviewRules) => request<WorkfolioReviewRules>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/rules`, {
      method: "PUT", body: JSON.stringify(rules),
    }),
    saveReview: (pageId: string, flagKey: string, update: WorkfolioReviewUpdate) => request<WorkfolioReviewFlag>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/reviews/${encodeURIComponent(flagKey)}`, {
      method: "PUT", body: JSON.stringify(update),
    }),
    getMonitoring: (pageId: string) => request<WorkfolioMonitoringStatus>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/monitoring`, { cache: "no-store" }),
    setMonitoring: (pageId: string, enabled: boolean) => request<WorkfolioMonitoringStatus>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/monitoring`, {
      method: "PUT", body: JSON.stringify({ enabled }),
    }),
    getCaptureAnalysis: (pageId: string, email: string, date: string) => {
      const params = new URLSearchParams({ email, date });
      return request<WorkfolioCaptureAnalysisResponse>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/capture-analysis?${params}`, { cache: "no-store" });
    },
    getScreenshots: (pageId: string, email: string, date: string, offset = 0, limit = 24, forceRefresh = false, signal?: AbortSignal) => {
      const params = new URLSearchParams({ email, date, offset: String(offset), limit: String(limit), force_refresh: String(forceRefresh) });
      return workfolioRead<WorkfolioScreenshotPage>(`/custom-pages/${encodeURIComponent(pageId)}/workfolio/screenshots?${params}`, signal);
    },
  },

  customPageListing: {
    getWorkspace: (pageId: string) => request<ListingWorkspace>(`/custom-pages/${encodeURIComponent(pageId)}/listing`, { cache: "no-store" }),
    getBatch: (pageId: string, batchId: string) => request<{ batch: ListingBatch }>(`/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}`, { cache: "no-store" }),
    createBatch: (pageId: string, payload: ListingBatchCreate) => request<{ batch: ListingBatch }>(`/custom-pages/${encodeURIComponent(pageId)}/listing/batches`, {
      method: "POST", body: JSON.stringify(payload),
    }),
    updateBatch: (pageId: string, batchId: string, payload: { owner: string }) => request<{ batch: ListingBatch }>(`/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}`, {
      method: "PATCH", body: JSON.stringify(payload),
    }),
    uploadSource: (pageId: string, batchId: string, file: File, sourceType?: "upload" | "inventory" | "image") => uploadApiFile<{ source: { id: string; source_type: string; name: string; url: string; content_hash: string } }>(
      `/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/sources/upload${sourceType ? `?source_type=${encodeURIComponent(sourceType)}` : ""}`, file,
    ),
    syncSources: (pageId: string, batchId: string) => request<{ sources_added: number }>(
      `/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/sources/sync`, { method: "POST" },
    ),
    downloadSource: (pageId: string, batchId: string, sourceId: string, filename: string) => downloadApiFile(
      `/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/sources/${encodeURIComponent(sourceId)}/file`, filename,
    ),
    downloadLineSheet: (pageId: string, batchId: string) => downloadApiFile(
      `/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/line-sheet.csv`,
      "listing-line-sheet.csv",
    ),
    downloadInventoryDiscovery: (pageId: string, batchId: string) => downloadApiFile(
      `/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/inventory-discovery.csv`,
      "inventory-discovery.csv",
    ),
    promoteInventoryCandidates: (pageId: string, batchId: string, candidateIds: string[]) => request<{ promoted: number; style_ids: string[] }>(
      `/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/inventory-candidates/promote`, {
      method: "POST", body: JSON.stringify({ candidate_ids: candidateIds }),
    },
    ),
    updateStyle: (pageId: string, batchId: string, styleId: string, payload: ListingStyleUpdate) => request<{ style: Pick<ListingStyle, "id" | "version"> }>(`/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/styles/${encodeURIComponent(styleId)}`, {
      method: "PATCH", body: JSON.stringify(payload),
    }),
    startRun: (pageId: string, batchId: string, payload: { stage: import("./listingCustomTemplate").ListingAuditStage; style_ids?: string[]; retry_run_id?: string; plan_hash?: string }) => request<{ run: ListingRun; created: boolean }>(`/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/runs`, {
      method: "POST", body: JSON.stringify(payload), timeoutMs: 600000,
    }),
    getRun: (pageId: string, batchId: string, runId: string) => request<{ run: ListingRun }>(`/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/runs/${encodeURIComponent(runId)}`, { cache: "no-store" }),
    reviewPlan: (pageId: string, batchId: string, planHash: string, payload: { decision: "approve" | "reject"; style_ids?: string[]; reason?: string }) => request<{ plan: ListingRun }>(`/custom-pages/${encodeURIComponent(pageId)}/listing/batches/${encodeURIComponent(batchId)}/plans/${encodeURIComponent(planHash)}/review`, {
      method: "POST", body: JSON.stringify(payload),
    }),
  },

  customPageShipping: {
    refreshTracking: (pageId: string, shipmentIds: string[]) => request<CustomPageShippingData>(`/custom-page-shipping/${encodeURIComponent(pageId)}/tracking`, {
      method: "POST", body: JSON.stringify({ shipment_ids: shipmentIds }),
    }),
    controlSync: (pageId: string, action: "start" | "stop") => request<CustomPageShippingData>(`/custom-page-shipping/${encodeURIComponent(pageId)}/sync/${action}`, { method: "POST" }),
    getDependencies: () => request<{
      shipstation_configured: boolean;
    }>("/custom-page-shipping/dependencies"),
    prepare: (pageId: string) => request<CustomPageShippingData>(`/custom-page-shipping/${encodeURIComponent(pageId)}/prepare`, {
      method: "POST",
    }),
    getData: (pageId: string, refresh = false, search = "", forceTracking = false) => request<CustomPageShippingData>(`/custom-page-shipping/${encodeURIComponent(pageId)}?${new URLSearchParams({ ...(refresh ? { refresh: "true" } : {}), ...(search ? { search } : {}), ...(forceTracking ? { force_tracking: "true" } : {}) })}`),
    saveWork: (pageId: string, shipmentId: string, payload: { assignee_id: number | null; work_status: string; note: string; next_action: string; expected_version?: string }) => request<{ assignee_id: number | null; work_status: string; note: string; next_action: string; updated_at: string }>(`/custom-page-shipping/${encodeURIComponent(pageId)}/orders/${encodeURIComponent(shipmentId)}/work`, {
      method: "PUT", body: JSON.stringify(payload),
    }),
  },
  customPageOos: {
    getStyle: (pageId: string, style: string) => request<{
      style: Record<string, string>;
      items: Array<{ SKU: string; Color: string; Size: string; "Order #": string; "Order Date": string; "Date Reported": string; Qty: string; Status: string; Inventory: string }>;
      note: string;
    }>(`/custom-page-oos/${encodeURIComponent(pageId)}/styles/${encodeURIComponent(style)}`),
    saveNote: (pageId: string, style: string, note: string) => request<{ style: string; note: string; updated_at: string }>(`/custom-page-oos/${encodeURIComponent(pageId)}/styles/${encodeURIComponent(style)}/note`, {
      method: "PUT", body: JSON.stringify({ note }),
    }),
  },
  dashboardSheetConnections: {
    get: (dashboardId: string) => request<{
      can_manage: boolean;
      connections: Array<{ id: string; name: string; spreadsheet_id: string; sheet_url: string; is_default: boolean; tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }> }>;
    }>(`/dashboard-sheet-connections/${encodeURIComponent(dashboardId)}`),
    getData: (dashboardId: string) => request<{
      active_connection_id: string;
      connections: Array<{ id: string; name: string; spreadsheet_id: string; sheet_url: string; is_default: boolean; tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }> }>;
      dynamic_tabs: Array<{ tab_key: string; title: string; label: string; connection_id: string; connection_name: string; sheet_url: string; headers: string[]; rows: Array<Record<string, string>>; row_count: number }>;
    }>(`/dashboard-sheet-connections/${encodeURIComponent(dashboardId)}/data`),
    discover: (dashboardId: string, sheet_url: string) => request<{
      spreadsheet_id: string; sheet_url: string;
      tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean; headers?: string[]; empty?: boolean }>;
    }>(`/dashboard-sheet-connections/${encodeURIComponent(dashboardId)}/discover`, {
      method: "POST", body: JSON.stringify({ sheet_url }),
    }),
    save: (dashboardId: string, payload: { connection_id?: string; name: string; sheet_url: string; tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }> }) => request<{
      id: string;
      connections: Array<{ id: string; name: string; spreadsheet_id: string; sheet_url: string; is_default: boolean; tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }> }>;
    }>(`/dashboard-sheet-connections/${encodeURIComponent(dashboardId)}`, {
      method: "PUT", body: JSON.stringify(payload),
    }),
    delete: (dashboardId: string, connectionId: string) => request<{ ok: boolean }>(`/dashboard-sheet-connections/${encodeURIComponent(dashboardId)}/${encodeURIComponent(connectionId)}`, { method: "DELETE" }),
  },
  shippingCostControl: {
    getConnection: () => request<{
      id: string; name: string; spreadsheet_id: string; sheet_url: string; configured: boolean; can_manage: boolean;
      connections: Array<{ id: string; name: string; spreadsheet_id: string; sheet_url: string; is_default: boolean; tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }> }>;
      tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }>;
      updated_by?: number | null; updated_at?: string | null;
    }>("/shipping-cost-control/connection"),
    discoverConnection: (sheet_url: string) => request<{
      spreadsheet_id: string; sheet_url: string;
      tabs: Array<{ title: string; label: string; headers: string[]; analytics_compatible: boolean; missing_analytics_fields: string[] }>;
    }>("/shipping-cost-control/connection/discover", {
      method: "POST", body: JSON.stringify({ sheet_url }),
    }),
    saveConnection: (payload: { connection_id?: string; name: string; sheet_url: string; tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }> }) => request<{
      id: string; name: string; spreadsheet_id: string; sheet_url: string; configured: boolean; can_manage: boolean;
      connections: Array<{ id: string; name: string; spreadsheet_id: string; sheet_url: string; is_default: boolean; tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }> }>;
      tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }>;
    }>("/shipping-cost-control/connection", {
      method: "PUT", body: JSON.stringify(payload),
    }),
    deleteConnection: (connectionId: string) => request<{ ok: boolean }>(`/shipping-cost-control/connection/${encodeURIComponent(connectionId)}`, { method: "DELETE" }),
    updateCell: (payload: { connection_id?: string; tab: string; row: number; column: string; value: string }) => request<{
      ok: boolean; tab: string; row: number; column: string; value: string;
    }>("/shipping-cost-control/sheet/cell", {
      method: "PUT", body: JSON.stringify(payload),
    }),
    addColumn: (payload: { connection_id?: string; tab: string; name: string; column_type?: "dropdown" | "text" | "date" | "url"; options?: string[] }) => request<{
      ok: boolean; tab: string; column: string; column_index: number; column_type: "dropdown" | "text" | "date" | "url"; options: string[];
    }>("/shipping-cost-control/sheet/columns", {
      method: "POST", body: JSON.stringify(payload),
    }),
    createTab: (payload: { connection_id?: string; name: string; source: "existing" | "new"; existing_title?: string; columns?: string[] }) => request<{
      id: string; spreadsheet_id: string; sheet_url: string; configured: boolean; created: boolean;
      tab: { title: string; label: string; enabled: boolean; show_as_tab: boolean };
      tabs: Array<{ title: string; label: string; enabled: boolean; show_as_tab: boolean }>;
    }>("/shipping-cost-control/sheet/tabs", {
      method: "POST", body: JSON.stringify(payload),
    }),
    getRowContent: (tab: string, row: number) => request<{
      tab: string; row: number; items: Record<string, { kind: string; value: Record<string, any>; updated_at: string }>;
    }>(`/shipping-cost-control/row-content?tab=${encodeURIComponent(tab)}&row=${row}`),
    saveRowContent: (payload: { tab: string; row: number; content_id: string; content_kind: string; value: Record<string, any> }) => request<{
      ok: boolean; tab: string; row: number; content_id: string; value: Record<string, any>;
    }>("/shipping-cost-control/row-content", {
      method: "PUT", body: JSON.stringify(payload),
    }),
  },
  dashboardCustomizations: {
    get: <T = Record<string, any>>(dashboardId: string) => request<{
      dashboard_id: string; config: T; customized: boolean; can_customize: boolean;
      updated_by?: number | null; updated_at?: string | null;
    }>(`/dashboard-customizations/${encodeURIComponent(dashboardId)}`),
    save: <T = Record<string, any>>(dashboardId: string, config: T) => request<{
      dashboard_id: string; config: T; customized: boolean; can_customize: boolean;
    }>(`/dashboard-customizations/${encodeURIComponent(dashboardId)}`, {
      method: "PUT", body: JSON.stringify({ config }),
    }),
    reset: (dashboardId: string) => request<{ dashboard_id: string; customized: boolean; status: string }>(`/dashboard-customizations/${encodeURIComponent(dashboardId)}`, {
      method: "DELETE",
    }),
  },
};

export function getInternalTagColor(tag: string): { bg: string; text: string; border: string } {
  let hash = 0;
  for (let i = 0; i < tag.length; i++) {
    hash = tag.charCodeAt(i) + ((hash << 5) - hash);
  }
  const colors = [
    { bg: "bg-indigo-500/10", text: "text-indigo-300", border: "border-indigo-500/20" },
    { bg: "bg-emerald-500/10", text: "text-emerald-300", border: "border-emerald-500/20" },
    { bg: "bg-amber-500/10", text: "text-amber-300", border: "border-amber-500/20" },
    { bg: "bg-fuchsia-500/10", text: "text-fuchsia-300", border: "border-fuchsia-500/20" },
    { bg: "bg-cyan-500/10", text: "text-cyan-300", border: "border-cyan-500/20" },
    { bg: "bg-rose-500/10", text: "text-rose-300", border: "border-rose-500/20" },
    { bg: "bg-sky-500/10", text: "text-sky-300", border: "border-sky-500/20" },
    { bg: "bg-violet-500/10", text: "text-violet-300", border: "border-violet-500/20" }
  ];
  const idx = Math.abs(hash) % colors.length;
  return colors[idx];
}

/////
