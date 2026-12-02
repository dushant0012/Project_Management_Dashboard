import { request } from "../../../lib/api";

export type VendorStatus = "needs_review" | "awaiting_freshdesk" | "open" | "received" | "received_complete" | "verified_live" | "unknown";

export interface SourceHealth {
  status: string;
  last_synced_at?: string | null;
  error?: string | null;
  reason?: string | null;
  vendors?: number;
  tickets?: number;
  attachments?: number;
  stores?: number;
  files?: number;
  failed?: number;
}

export interface VendorTrackerReference {
  vendor?: string;
  active_products?: number | string | null;
  available_inventory?: number | string | null;
  total_available_inventory?: number | string | null;
  last_new_listing_added?: string | null;
  last_new_listing_created?: string | null;
  days_since_new_listing?: number | string | null;
  last_inventory_update?: string | null;
  days_since_last_inventory_update?: number | string | null;
  inventory_change?: number | string | null;
  last_listing_updated?: string | null;
  days_since_last_listing_update?: number | string | null;
  notes?: string | null;
  tracker_notes?: string | null;
}

export interface VendorSummary extends VendorTrackerReference {
  vendor: string;
  has_sender_email: boolean;
  requested_files: number;
  matched_files: number;
  awaiting_files: number;
  ambiguous_files: number;
  request_issues: number;
  files: number;
  batches: number;
  total_batches?: number;
  resolved_batches?: number;
  changes: number;
  baseline_checked: number;
  baseline_matches: number;
  baseline_mismatches: number;
  baseline_missing: number;
  baseline_errors: number;
  baseline_blocked: number;
  baseline_pending: number;
  comparison_status: string;
  verified: number;
  issues: number;
  open_batches: number;
  open_styles?: number;
  open_colors?: number;
  new_styles: number;
  new_colors: number;
  last_received: string | null;
  latest_file_id: number | null;
  latest_file: string | null;
  latest_download_url: string | null;
  latest_ticket_id: number | null;
  latest_ticket_url: string | null;
  latest_failure?: string | null;
  latest_verified_at?: string | null;
  open_changes?: number;
  open_items?: number;
  next_action?: string | null;
  owner_name?: string | null;
  confirmed_missing_files?: number;
  received_work_complete?: boolean;
  tracker?: VendorTrackerReference | null;
  reference?: VendorTrackerReference | null;
  expected_frequency_days: number | null;
  inventory_mode: string | null;
  shopify_store: string | null;
  inventory_location_id: string | null;
  status: VendorStatus;
  freshness: string;
}

export interface CoverageOverview {
  summary: {
    vendors: number;
    open: number;
    needs_review: number;
    verified_live: number;
    received_work_complete?: number;
    vendors_with_open_work?: number;
    confirmed_missing_files?: number;
    schedule_unknown?: number;
    requested_files: number;
    awaiting_files: number;
    files: number;
    batches: number;
    comparison_total: number;
    baseline_checked: number;
    baseline_matches: number;
    baseline_mismatches: number;
    baseline_missing: number;
    baseline_errors: number;
    baseline_blocked: number;
    baseline_pending: number;
    comparison_clean: number;
    returns: number;
  };
  vendors: VendorSummary[];
  sources: Record<string, SourceHealth>;
  generated_at: string;
}

export type PipelineStageStatus = "pending" | "running" | "success" | "partial" | "failed" | "cancelled" | "skipped";

export interface PipelineStage {
  id: "freshdesk" | "parse" | "shopify";
  label: string;
  status: PipelineStageStatus;
  message: string;
  error?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  details?: Record<string, unknown>;
}

export interface PipelineRun {
  id: number;
  scope: "all" | "vendor";
  vendor_name: string | null;
  replace_existing: boolean;
  status: "queued" | "running" | "cancelling" | "cancelled" | "success" | "partial" | "failed";
  current_stage: string | null;
  stages: PipelineStage[];
  progress_percent: number;
  error: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  cancel_requested_at?: string | null;
  cancelled_at?: string | null;
  cancelled_by_id?: number | null;
  cancelled_by_name?: string | null;
}

export interface SourceRequest {
  id: number;
  sheet_batch_id: string;
  queue_id: string | null;
  vendor_name: string;
  source_file_name: string;
  source_file_id: number | null;
  match_status: string;
  match_error: string | null;
  updated_at: string;
}

export interface SourceFile {
  id: number;
  source_type: string;
  ticket_id: number | null;
  vendor_name: string;
  sender_email: string | null;
  subject: string | null;
  original_name: string;
  content_type: string | null;
  byte_size: number | null;
  revision: number;
  received_at: string | null;
  parse_status: string;
  classification: string;
  parse_error: string | null;
  parser_method: string;
  parser_metadata: {
    mapping?: { confidence?: number; warnings?: string[] };
    viktor_error?: string;
  };
  conversation?: {
    subject: string;
    messages: Array<{
      id: string;
      direction: "incoming" | "outgoing";
      trusted_sender: boolean;
      sender: string;
      created_at: string | null;
      body_text: string;
    }>;
  } | null;
  download_url: string | null;
}

export interface ExpectedChange {
  id: number;
  source_row: string | null;
  sku: string | null;
  style: string | null;
  color: string | null;
  size: string | null;
  change_type: string;
  field_name: string;
  current_value: string | null;
  expected_value: string | null;
  issue_code: string | null;
  issue_text: string | null;
  approval_status: string;
  execution_status: string;
  viktor_activity_id: number | null;
  baseline_status: string;
  baseline_observed_value: string | null;
  baseline_error: string | null;
  baseline_checked_at: string | null;
  verification_status: string;
  observed_value: string | null;
  last_checked_at: string | null;
  verification_error: string | null;
}

export interface WorkBatch {
  id: number;
  source_file_id: number | null;
  sheet_batch_id: string | null;
  queue_id: string | null;
  vendor_name: string;
  work_type: string;
  status: string;
  owner_id: number | null;
  owner_name: string | null;
  due_date: string | null;
  blocker: string | null;
  approval_status: string;
  viktor_status: string;
  verification_status: string;
  comparison_status: string;
  received_complete: boolean;
  excluded: boolean;
  version: number;
  updated_at: string;
  counts: {
    changes: number;
    comparison_total: number;
    baseline_checked: number;
    baseline_matches: number;
    baseline_mismatches: number;
    baseline_missing: number;
    baseline_errors: number;
    baseline_blocked: number;
    baseline_pending: number;
    verified: number;
    issues: number;
    executed: number;
  };
  changes: ExpectedChange[];
}

export interface VendorSettings {
  canonical_name: string;
  aliases: string[];
  sender_emails: string[];
  sender_domains: string[];
  expected_frequency_days: number | null;
  inventory_mode: "unknown" | "snapshot" | "delta";
  shopify_store: string;
  inventory_location_id: string | null;
  version: number;
}

export interface CoverageEvent {
  id: number;
  batch_id: number | null;
  event_type: string;
  message: string;
  actor_name: string | null;
  created_at: string;
}

export interface LinkedTask {
  id: number;
  display_id: string;
  title: string;
  status: string;
  assignee_id: number | null;
  due_date: string | null;
  source_record_id: string;
}

export interface ReturnItem {
  id: number;
  physical_item_id: string;
  vendor_name: string;
  sku: string | null;
  cost: string;
  expected_price: string;
  inspection_status: string;
  shopify_store: string;
  verification_status: string;
  observed_price: string | null;
  created_at: string;
}

export interface VendorDetail {
  vendor: string;
  pipeline: PipelineRun | null;
  settings: VendorSettings;
  freshness: string;
  tracker?: VendorTrackerReference | null;
  reference?: VendorTrackerReference | null;
  requests: SourceRequest[];
  files: SourceFile[];
  batches: WorkBatch[];
  events: CoverageEvent[];
  tasks: LinkedTask[];
  returns: ReturnItem[];
}

const base = "/viktor/vendor-coverage";

export const vendorCoverageApi = {
  overview: (signal?: AbortSignal) => request<CoverageOverview>(`${base}/overview`, { signal, timeoutMs: 60000 }),
  sync: () => request<PipelineRun>(`${base}/sync`, { method: "POST" }),
  syncVendor: (vendor: string) => request<PipelineRun>(`${base}/vendors/${encodeURIComponent(vendor)}/sync`, { method: "POST" }),
  pipelineStatus: (runId?: number, signal?: AbortSignal) => request<PipelineRun | null>(`${base}/sync/status${runId ? `?run_id=${runId}` : ""}`, { signal }),
  cancelPipeline: (runId: number) => request<PipelineRun>(`${base}/sync/${runId}/cancel`, { method: "POST" }),
  retryPipelineStage: (runId: number, stageId: PipelineStage["id"]) => request<PipelineRun>(`${base}/sync/${runId}/stages/${stageId}/retry`, { method: "POST" }),
  vendor: (vendor: string, signal?: AbortSignal) => request<VendorDetail>(`${base}/vendors/${encodeURIComponent(vendor)}`, { signal, timeoutMs: 60000 }),
  retryFile: (id: number) => request<SourceFile>(`${base}/files/${id}/retry`, { method: "POST", timeoutMs: 180000 }),
  patchBatch: (id: number, body: Record<string, unknown>) => request<WorkBatch>(`${base}/batches/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  decide: (id: number, version: number, decision: "approved" | "excluded" | "pending") => request<WorkBatch>(`${base}/batches/${id}/decision`, { method: "POST", body: JSON.stringify({ version, decision }) }),
  sendToViktor: (id: number) => request<WorkBatch>(`${base}/batches/${id}/send-to-viktor`, { method: "POST", timeoutMs: 60000 }),
  baseline: (id: number) => request<WorkBatch>(`${base}/batches/${id}/baseline`, { method: "POST", timeoutMs: 120000 }),
  verify: (id: number) => request<WorkBatch>(`${base}/batches/${id}/verify`, { method: "POST", timeoutMs: 120000 }),
  note: (id: number, message: string) => request<WorkBatch>(`${base}/batches/${id}/notes`, { method: "POST", body: JSON.stringify({ message }) }),
  settings: (vendor: string, body: VendorSettings) => request<VendorSettings>(`${base}/vendors/${encodeURIComponent(vendor)}/settings`, { method: "PATCH", body: JSON.stringify(body) }),
  returns: (signal?: AbortSignal) => request<ReturnItem[]>(`${base}/returns`, { signal }),
  createReturn: (body: Record<string, unknown>) => request<ReturnItem>(`${base}/returns`, { method: "POST", body: JSON.stringify(body) }),
  verifyReturn: (id: number) => request<ReturnItem>(`${base}/returns/${id}/verify`, { method: "POST", timeoutMs: 120000 }),
  downloadFile: async (id: number, filename: string) => {
    const token = localStorage.getItem("tdo_token");
    const response = await fetch(`/api/viktor/vendor-coverage/files/${id}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new Error("Source file download failed");
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  },
  openFile: async (id: number) => {
    const tab = window.open("about:blank", "_blank");
    if (!tab) throw new Error("Allow pop-ups to open the attachment");
    tab.opener = null;
    try {
      const token = localStorage.getItem("tdo_token");
      const response = await fetch(`/api/viktor/vendor-coverage/files/${id}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error("Source file could not be opened");
      const url = URL.createObjectURL(await response.blob());
      tab.location.replace(url);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (reason) {
      tab.close();
      throw reason;
    }
  },
};
