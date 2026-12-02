export interface ViktorListingQueueProduct {
  id: number;
  batch_id: string;
  queue_id: string;
  source_file: string;
  source_row: string;
  style: string;
  vendor: string | null;
  sku: string;
  color: string;
  size: string;
  source_quantity: string | number | null;
  validation_status: string;
  tdo_match_status: string;
  tdo_product_variant_id: string;
  current_quantity: string | number | null;
  proposed_quantity: string | number | null;
  reason_evidence: string;
  approval_status: string;
  applied_evidence: string;
  active: boolean;
}

export type ViktorListingQueueActionType =
  | "publish_listing"
  | "update_listing"
  | "update_inventory"
  | "review_question";

export interface ViktorListingQueueAttempt {
  id: number;
  activity_id: number;
  attempt_number: number;
  operation: string;
  viktor_run_id: string;
  status: string;
  request_latency_ms: number | null;
  latency_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens?: number;
  usage_reported: boolean;
  credits: number | null;
  cost_usd: number | null;
  cost_source: string | null;
  error_message: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface ViktorListingQueueActivity {
  id: number;
  request_id: string;
  catalog_row_id: number;
  style: string;
  vendor: string | null;
  action_type: ViktorListingQueueActionType;
  action_label: string;
  section: "inventory" | "listings" | "review";
  status: "queued" | "running" | "needs_review" | "partial" | "completed" | "failed" | "timed_out" | "cancelled";
  storefronts: string[];
  instructions: string | null;
  approval_first: boolean;
  policy_version: string | null;
  request_payload: Record<string, unknown>;
  result_summary: string | null;
  result_json: Record<string, unknown> | null;
  error_message: string | null;
  conversation_id: number | null;
  viktor_thread_id: string | null;
  viktor_run_id: string | null;
  provider_status: string | null;
  requires_action_prompt: string | null;
  duration_ms: number | null;
  credits: number | null;
  cost_usd: number | null;
  cost_source: string | null;
  attempts?: ViktorListingQueueAttempt[];
  reconciliation_error?: string;
  created_by: number;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  queue_item: ViktorListingQueueProduct;
}

export interface ViktorListingQueuePage<T> {
  items: T[];
  total: number;
  page: number;
  per_page: number;
  total_pages: number;
}

export interface ViktorListingQueueSummary {
  products: number;
  inventory: number;
  listings: number;
  review: number;
  completed: number;
  completed_today: number;
  completed_week: number;
  completed_month: number;
  completed_year: number;
}

export interface ViktorListingQueueSyncStatus {
  auto_enabled: boolean;
  configured: boolean;
  running: boolean;
  status: "idle" | "running" | "success" | "error";
  schedule_time: string;
  timezone: string;
  sheet_url: string;
  next_sync_at: string | null;
  last_trigger: "manual" | "auto" | null;
  last_started_at: string | null;
  last_completed_at: string | null;
  last_error: string | null;
  last_total_rows: number;
  last_inserted: number;
  last_updated: number;
  last_unchanged: number;
  last_inactive: number;
}

export interface ViktorListingQueueSyncResult {
  total_rows: number;
  inserted: number;
  updated: number;
  unchanged: number;
  inactive: number;
  trigger: "manual" | "auto";
  completed_at: string;
  tab: string;
}

export interface ViktorListingQueueUsageSummary {
  styles: number;
  activities: number;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  credits: number | null;
  known_cost_usd: number | null;
  priced_calls: number;
  unpriced_calls: number;
  token_reported_calls: number;
  completed_calls: number;
  failed_calls: number;
  active_calls: number;
  review_calls: number;
  average_api_latency_ms: number | null;
  average_run_latency_ms: number | null;
}

export interface ViktorListingQueueUsageStyle {
  queue_item_id: number;
  queue_id: string;
  style: string;
  sku: string;
  vendor: string | null;
  latest_at: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  credits: number;
  known_cost_usd: number;
  priced_calls: number;
  unpriced_calls: number;
  activities: ViktorListingQueueActivity[];
}

export interface ViktorListingQueueUsagePage {
  summary: ViktorListingQueueUsageSummary;
  items: ViktorListingQueueUsageStyle[];
  total: number;
  page: number;
  per_page: number;
  total_pages: number;
}

export interface ViktorCreditBreakdown {
  one_off_credits: number;
  scheduled_task_credits: number;
  media_credits: number;
  spaces_credits: number;
}

export interface ViktorUsageWindow {
  period: string;
  start_time: string;
  end_time: string;
  timezone: string;
}

export interface ViktorProviderUsageDay extends ViktorCreditBreakdown {
  date: string;
  total_credits: number;
}

export interface ViktorProviderUsage {
  available: boolean;
  scope: "workspace";
  period: string;
  timezone: string;
  fetched_at: string;
  request_latency_ms?: number;
  error: string | null;
  credits: {
    total_credits: number;
    monthly_credits: number;
    pools: {
      billing_credits: number;
      rollover_credits: number;
      top_up_credits: number;
      reward_credits: number;
    };
    billing_period: { start_time: string; end_time: string };
    burn_rate_credits_per_day: number;
    predicted_runout_at: string | null;
    is_projected_to_run_out: boolean;
  } | null;
  summary: {
    window: ViktorUsageWindow;
    total_credits: number;
    breakdown: ViktorCreditBreakdown;
  } | null;
  daily: {
    window: ViktorUsageWindow;
    total_credits: number;
    days: ViktorProviderUsageDay[];
  } | null;
}
