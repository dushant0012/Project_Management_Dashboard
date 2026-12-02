export interface User {
  id: number;
  email: string;
  name: string;
  role: "admin" | "manager" | "employee";
  department_id?: number | null;
  department_name?: string | null;
}

export interface Token {
  access_token: string;
  token_type: string;
  user: User;
  department_id?: number | null;
  department_name?: string | null;
}

export interface Product {
  id: number;
  style_number: string;
  product_url: string | null;
  admin_link: string | null;
  date_created: string | null;
  vendor: string | null;
  total_reviews?: number | null;
  avg_rating?: number | null;
  page_views_90d: number | null;
  units_sold_90d: number | null;
  views_per_unit: string | null;
  conversion_rate: number | null;
  return_rate_30d?: number | null;
  return_rate_60d?: number | null;
  return_rate_90d: number | null;
  current_target_tags: string | null;
  other_tags: string | null;
  anomalies: string | null;
  suggested_tag_action: string | null;
  frank_approval: string | null;
  listing_notes: string | null;
  blog_sync_status: string | null;
  monitoring_status: string | null;
  last_updated: string | null;
  cached_at: string | null;
  first_image_url?: string;
  total_inventory?: number;
  cost?: number | null;
  tdo_inventory?: number | null;
  wdo_inventory?: number | null;
  kos_inventory?: number | null;
  im_inventory?: number | null;
  live_inventory_checked_at?: string | null;
  variants: Variant[];
  images: ProductImage[];
  internal_tags?: string[];
  // Multi-store IDs
  tdo_product_id?: number | null;
  wdo_product_id?: number | null;
  kos_product_id?: number | null;
  im_product_id?: number | null;
  tdo_admin_link?: string | null;
  wdo_admin_link?: string | null;
  kos_admin_link?: string | null;
  im_admin_link?: string | null;
  tdo_store_link?: string | null;
  wdo_store_link?: string | null;
  kos_store_link?: string | null;
  im_store_link?: string | null;
  faire_store_link?: string | null;
  faire_im_store_link?: string | null;
  tdo_status?: string | null;
  wdo_status?: string | null;
  kos_status?: string | null;
  im_status?: string | null;
  faire_status?: string | null;
  faire_im_status?: string | null;
  faire_product_id?: string | null;
  faire_im_product_id?: string | null;
  faire_im_sku?: string | null;
  faire_im_admin_link?: string | null;
  tdo_price?: number | null;
  wdo_price?: number | null;
  kos_price?: number | null;
  im_price?: number | null;
  faire_price?: number | null;
  faire_inventory?: number | null;
  faire_im_inventory?: number | null;
  faire_im_price?: number | null;
  variant_gaps?: Record<string, { missing_variants: { color: string; count: number }[]; qty_diff: { color: string; tdo: number; store: number }[] }>;
  tdo_compare_at?: number | null;
  wdo_compare_at?: number | null;
  kos_compare_at?: number | null;
  im_compare_at?: number | null;
  faire_im_compare_at?: number | null;
  google_shopping_label_0?: string | null;
  google_shopping_label_1?: string | null;
  google_shopping_label_2?: string | null;
  google_shopping_label_3?: string | null;
  google_shopping_label_4?: string | null;
  custom_google_label?: string | null;
  custom_label?: string | null;
  merch_sold?: number | null;
  merch_sold_30?: number | null;
  merch_sold_60?: number | null;
  merch_sold_90?: number | null;
  merch_sold_12m?: number | null;
  semrush_volume?: number | null;
  semrush_position?: number | null;
  semrush_previous_position?: number | null;
  semrush_rank_change?: number | null;
  semrush_keyword_count?: number | null;
  // Multi-window analytics
  pageviews_30d?: number | null;
  pageviews_60d?: number | null;
  pageviews_90d?: number | null;
  pageviews_1yr?: number | null;
  pageviews_12m?: number | null;
  units_sold_30d?: number | null;
  units_sold_60d?: number | null;
  units_sold_12m?: number | null;
  sold_12?: number | null;
  returns_12m?: number | null;
  units_returned_12m?: number | null;
  return_rate_12m?: number | null;
  returns_rate_12m?: number | null;
  most_sold_color_30d?: string | null;
  most_sold_color_60d?: string | null;
  most_sold_color_90d?: string | null;
  most_sold_size_30d?: string | null;
  most_sold_size_60d?: string | null;
  most_sold_size_90d?: string | null;
  gmc_issue_count?: number;
  gmc_error_count?: number;
  gmc_warning_count?: number;
  gmc_info_count?: number;
  gmc_affected_variants?: number;
  gmc_status_rows?: number;
  gmc_snapshot_partial?: boolean;
  gmc_approval_status?: "approved" | "partial" | "disapproved" | "pending" | "unknown" | string;
  gmc_shopping_approved_count?: number;
  gmc_shopping_disapproved_count?: number;
  gmc_shopping_pending_count?: number;
  gmc_shopping_unknown_count?: number;
  gmc_local_disapproved_count?: number;
  gmc_top_codes?: { code: string; count: number }[];
  gmc_top_issues?: { description: string; count: number }[];
  gmc_issue_details?: { code: string | null; description: string | null; detail: string | null; severity: string | null; countries?: string[] }[];
}

export interface Variant {
  variant_id: string;
  image_id?: string | null;
  store_name?: string;
  sku: string | null;
  style_number?: string | null;
  title: string | null;
  color: string | null;
  size: string | null;
  option1: string | null;
  option2: string | null;
  option3: string | null;
  price: string | null;
  compare_at_price: string | null;
  inventory_quantity: number;
}

export interface ProductCard {
  // All Product fields plus card-specific enrichment
  style_number: string;
  product_url: string | null;
  admin_link: string | null;
  vendor: string | null;
  date_created: string | null;
  page_views_90d: number | null;
  units_sold_90d: number | null;
  views_per_unit: string | null;
  conversion_rate: number | null;
  return_rate_90d: number | null;
  current_target_tags: string | null;
  other_tags: string | null;
  anomalies: string | null;
  suggested_tag_action: string | null;
  frank_approval: string | null;
  listing_notes: string | null;
  first_image_url: string;
  image_count: number;
  retail_price: number | null;
  total_stock: number;
  colors: { name: string; inventory: number; variants: number }[];
  size_grid: { headers: string[]; inventory: number[] };
  store_status: Record<string, string>;
  variants: Variant[];
  images: ProductImage[];
  // Multi-store card fields
  store_name?: string;
  store_product_id?: number | null;
  store_price?: number | null;
  store_compare_at?: number | null;
  all_store_statuses?: Record<string, string>;
  all_store_product_ids?: Record<string, number | null>;
}

export interface ProductImage {
  image_id: string;
  src: string | null;
  alt: string | null;
  position: number;
}

export interface ProductNote {
  style_number: string;
  note: string;
  updated_at: string;
  updated_by: string | null;
}

export interface ProductTodo {
  id: number;
  style_number: string;
  product_url: string | null;
  text: string;
  completed: number;
  created_at: string;
  completed_at: string | null;
}

export interface ProductStats {
  total: number;
  total_views: number;
  total_sold: number;
  avg_cvr: number;
  high_return: number;
  pending_actions: number;
}

export interface SkuAnalysis {
  best_colors: { color: string; units_sold: number; inventory: number }[];
  best_sizes: { size: string; units_sold: number; inventory: number }[];
  total_colors: number;
  total_sizes: number;
}

export interface AnalyticsPoint {
  date: string;
  pageviews: number;
  sessions: number;
  users: number;
}

export interface SectionAccess {
  [section: string]: {
    [feature: `can_feature_${string}`]: boolean | undefined;
    can_view: boolean;
    can_edit: boolean;
    can_sub_edit?: boolean;
    can_sub_edit_prices?: boolean;
    can_sub_edit_push?: boolean;
    can_sub_edit_details?: boolean;
    can_sub_edit_graphs?: boolean;
    can_sub_edit_inventory?: boolean;
    can_sub_edit_notes?: boolean;
    can_sub_edit_push_view_tags?: boolean;
    can_sub_edit_push_edit_tags?: boolean;
    can_sub_edit_push_view_google_label?: boolean;
    can_sub_edit_push_edit_google_label?: boolean;
    can_sub_edit_push_view_status?: boolean;
    can_sub_edit_push_edit_status?: boolean;
    can_sub_edit_push_view_price?: boolean;
    can_sub_edit_push_edit_price?: boolean;
    can_sub_edit_push_view_publish_channels?: boolean;
    can_sub_edit_push_edit_publish_channels?: boolean;
    can_sub_edit_push_view_notes?: boolean;
    can_sub_edit_push_edit_notes?: boolean;
    can_sub_view_ads_conversions?: boolean;
    can_sub_view_ads_order_tracking?: boolean;
    can_sub_view_email_klaviyo?: boolean;
    can_sub_view_seo_sheet_data?: boolean;
    can_sub_view_product_errors_inventory_update?: boolean;
    can_sub_view_product_errors_audit_inventory?: boolean;
    can_sub_view_product_errors_listing?: boolean;
    can_sub_view_product_errors_oos?: boolean;
    can_sub_view_product_errors_error_overview?: boolean;
    can_sub_view_product_errors_product_error?: boolean;
    can_sub_view_products_issues?: boolean;
    can_sub_view_returns_returns_redo?: boolean;
    can_sub_view_returns_manual_returns?: boolean;
    can_sub_view_customer_service_overview?: boolean;
    can_sub_view_w_list_wholesale_oos?: boolean;
    can_sub_view_designer_images?: boolean;
    can_sub_view_designer_option1?: boolean;
    can_sub_view_designer_connections?: boolean;
  };
}

export interface VisibilityUserRules {
  user_id: number;
  email: string;
  name: string;
  role: string;
  /** Mirrors User Management's activation flag. Optional so an older backend
   *  response still type-checks; callers treat a missing value as active. */
  is_active?: boolean;
  sections: SectionAccess;
}

export interface ContentKPIs {
  health_score: number;
  articles_published_week: number;
  articles_in_progress: number;
  articles_in_review: number;
  missed_deadlines: number;
  avg_content_score: number;
  total_articles: number;
}

// ── Content pipeline + AI review ───────────────────────────────

export interface ContentDataRow {
  id: number;
  date: string;          // YYYY-MM-DD
  live_url: string;
  employee: string | null;
  status: string | null; // "" (pending) | "Changed" | "Posted"
  type: string | null;   // "Blogs" | "Product" | "Meta Description" | "Collection" | "FAQs" | …
  process: string | null; // What work was done: "Wriiten" | "Internal Linking" | "Tagging" | "" …
  ai_human: string | null; // "AI" | "Human" | "Hybrid" | …
  imported_at: string;
}

export type ReviewStatus = "pending" | "running" | "completed" | "failed";
export type Recommendation = "approve" | "revise" | "reject";

export interface ContentReview {
  id: number;
  content_id: number;
  status: ReviewStatus;
  score: number | null;
  grade: string | null;          // A | B | C | D | F
  recommendation: Recommendation | null;
  review_json: Record<string, any> | string | null;   // parsed JSON or raw string if parse failed
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
}

// Returned by GET /api/content/{id}/review — content_data row + nested review (or null)
export interface ContentRowWithReview extends ContentDataRow {
  review: ContentReview | null;
}

// Returned by GET /api/content/reviews — flat shape with both sides joined
export interface ReviewListItem {
  content_id: number;
  date: string;
  live_url: string;
  employee: string | null;
  content_status: string | null;
  type: string | null;
  process: string | null;  // What work was done on the content
  // Derived server-side from `type` via ai_review.TYPE_TO_DEPT
  team_slug: "content" | "product-listing" | "marketing" | "seo" | string;
  team_label: string;     // e.g. "SEO Team"
  review_id: number;
  review_status: ReviewStatus;
  score: number | null;
  grade: string | null;
  recommendation: Recommendation | null;
  review_json: Record<string, any> | string | null;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export interface TeamOption {
  slug: string;   // "content" | "product-listing" | "marketing" | "seo"
  label: string;  // "Content Team" | …
}

export interface ReviewListResponse {
  items: ReviewListItem[];
  count: number;
  team_counts: Record<string, number>;
  teams: TeamOption[];
}

export interface BlogTopicItem {
  id?: number;
  title: string;
  reason: string;
  category: string;
  trending_keyword: string;
  status?: string;
}

export interface ContentDashboardData {
  kpis: ContentKPIs;
  top_performing: { title: string; score: number; url: string; section: string; updated: string }[];
  pipeline_in_review: { title: string; score: number; url: string; date: string }[];
  pipeline_published: { title: string; score: number; url: string; date: string }[];
  published_pipeline: {
    title: string; source: string; blog_category: string;
    tags: string[]; relevance: number; published_at: string; url: string;
  }[];
  sections: { name: string; count: number; need_fix: number; avg_score: number }[];
  score_distribution: { perfect: number; good: number; needs_work: number; poor: number };
  issue_breakdown: { issue: string; count: number }[];
  alerts: { msg: string; count: number; type: string }[];
}

// ── SEO Audit ───────────────────────────────────────────────────
export interface AuditRun {
  id: number;
  store: string;
  status: string;
  source: string;
  total_urls: number;
  crawled_urls: number;
  issue_count: number;
  started_at: string;
  completed_at: string | null;
  error_log: string | null;
  ai_status?: string;
  ai_progress?: number;
  ai_total?: number;
}

export interface AuditSummary {
  run: AuditRun;
  severity_breakdown: {
    critical: number;
    warning: number;
    info: number;
  };
  type_breakdown: Record<string, number>;
  readability_scores: {
    url: string;
    readability_score: number | null;
  }[];
  ai_optimization: {
    low_readability: number;
    duplicate_content: number;
    not_ai_parsable: number;
  };
  international_coverage: {
    page_type: string;
    valid_hreflang: number;
    missing_hreflang: number;
    non_indexable: number;
  }[];
}

export interface AuditIssue {
  id: number;
  run_id: number;
  url: string;
  issue_type: string;
  severity: string;
  field: string;
  expected: string;
  actual: string;
  description: string;
  recommendation: string;
  image_url?: string | null;
}

export interface AuditPage {
  id: number;
  run_id: number;
  url: string;
  status_code: number | null;
  title: string | null;
  meta_description: string | null;
  canonical: string | null;
  h1: string | null;
  word_count: number;
  readability_score: number | null;
  hreflangs: string;
  img_tags: number;
  img_with_alt: number;
}

export interface KlaviyoDailyTotal {
  id: number;
  date: string;
  total_revenue: number;
  klaviyo_attributed_revenue: number;
  klaviyo_revenue_share_pct: number;
  total_sent: number;
  net_new_subscribers: number;
  total_list_size: number;
  imported_at: string;
}

export interface KlaviyoMessagePerformance {
  id: number;
  message_id?: string | null;
  date: string;
  message_type: string;
  attribute_name?: string;
  message_name: string;
  subject_line: string;
  delivered: number;
  opened?: number;
  clicked?: number;
  unsubscribed?: number;
  bounced: number;
  spam_complaints: number;
  skipped_sends: number;
  open_rate_pct: number;
  click_rate_pct: number;
  unsubscribe_rate_pct: number;
  revenue_generated: number;
  top_clicked_url: string;
  preview_image?: string | null;
  status?: string | null;
  campaign_send_date?: string | null;
  imported_at: string;
}

// ── Klaviyo account / billing-usage (powers the "Klaviyo" tab) ─────────────
export interface KlaviyoUsageRow {
  id: string;
  label: string;
  used: number | null;
  max: number | null;
  remaining: number | null;
  pct: number | null;
  unit: string | null;
  period_start: string | null;
  period_end: string | null;
  as_of: string | null;
}

export interface KlaviyoUsageMonth {
  month: string;
  emails_sent: number;
  net_new_subscribers: number;
  klaviyo_revenue: number;
  list_size: number;
}

export interface KlaviyoUsagePeriod {
  start: string | null;
  end: string | null;
  emails_sent: number;
  net_new_subscribers: number;
  klaviyo_revenue: number;
  total_revenue: number;
  active_profiles_end: number;
  as_of: string | null;
}

export interface KlaviyoDerivedUsage {
  as_of: string | null;
  current_month: string | null;
  active_profiles: number;
  emails_sent_month: number;
  net_new_subscribers_month: number;
  klaviyo_revenue_month: number;
  period?: KlaviyoUsagePeriod;
  monthly: KlaviyoUsageMonth[];
}

export interface KlaviyoAccountUsage {
  status: "ok" | "unavailable";
  fetched_at: string;
  account: Record<string, any> | null;
  account_error: string | null;
  usage: KlaviyoUsageRow[];
  usage_error: string | null;
  usage_source?: "live" | "derived" | null;
  derived_usage: KlaviyoDerivedUsage | null;
  rate_limit: {
    burst_per_sec: number;
    steady_per_min: number;
    headers: Record<string, string> | null;
  } | null;
}

export interface KlaviyoRecommendation {
  id: number;
  generated_date: string;
  period: string;
  category: string;
  priority: string;
  recommendation: string;
  rationale: string;
  expected_impact: string;
  imported_at: string;
}

export interface KlaviyoCustomerIntelligence {
  source: { sheet_id: string; tab: string; headers: string[] };
  totals: {
    customers: number;
    total_spend: number;
    avg_aov: number;
    avg_frequency: number;
    vip_customers: number;
    risk_customers: number;
  };
  by_store: Array<{
    store: string;
    customers: number;
    spend: number;
    avg_aov: number;
    avg_frequency: number;
    vip: number;
    growth: number;
    nurture: number;
    risk: number;
  }>;
  health: Array<{ name: string; count: number }>;
  personas: Array<{ name: string; count: number }>;
  risks: Array<{ name: string; count: number }>;
  recommendations: Array<{ name: string; count: number }>;
  top_opportunities: Array<{
    store: string;
    persona: string;
    spend: number;
    aov: number;
    frequency: number;
    health_status: string;
    risk_flag: string;
    recommendation: string;
  }>;
  ai: null | {
    summary: string;
    opportunities: string[];
    risks: string[];
    campaigns: string[];
  };
}

export interface MessagingEngagementRow {
  store: string;
  email_campaign_name: string;
  revenue_generated: number;
  orders_driven: number;
  aov: number;
  top_purchased_styles: string;
}

export interface MessagingEngagementResponse {
  store: string;
  rows: MessagingEngagementRow[];
  last_updated: string | null;
  error: string | null;
}

export interface MessagingEngagementStoreMeta {
  store: string;
  row_count: number;
  last_updated: string | null;
  has_data: boolean;
  error: string | null;
}

export interface ShippingDailyTotal {
  id: number;
  date: string;
  total_packages_shipped: number;
  total_label_cost: number;
  avg_cost_per_package: number;
  total_weight_lbs: number;
  avg_order_to_ship_hours: number;
  imported_at: string;
}

export interface ShippingCarrierPerformance {
  id: number;
  date: string;
  carrier: string;
  service_level: string;
  package_count: number;
  total_spend: number;
  avg_cost_per_service: number;
  top_destination_state: string;
  imported_at: string;
}

export interface ShipStationOOSShipment {
  id: number;
  shipment_id: string;
  shipment_number: string;
  shipment_status: string;
  ship_date: string | null;
  created_at: string;
  customer_name: string;
  customer_email: string;
  item_name: string;
  item_sku: string;
  item_qty: number;
  unit_price: number;
  tags: string;
  store_id: string;
  imported_at: string;
}

// ── ShipStation Issues Queue (from Google Sheet) ──────────────

export interface ShipStationIssueOrder {
  priority:         string;   // "P1" | "P2"
  store:            string;   // "TDO" | "WDO" | "KOS" | "IA"
  order_number:     string;
  status:           string;   // "label_created" | "on_hold" | "awaiting_shipment"
  issue_type:       string;
  channel:          string;   // "Retail" | "Wholesale"
  destination:      string;   // "Domestic" | "International"
  order_items:      string;
  order_tags:       string;
  shipping_service: string;
  customer_paid:    string;
  actual_cost:      string;
  shipping_audit:   string;
  time_pending:     string;
  ai_diagnosis:     string;
  suggested_action: string;
  timestamp:        string;
}

export interface ShipStationIssuesSummary {
  total:          number;
  p1:             number;
  p2:             number;
  by_priority:    Record<string, number>;
  by_store:       Record<string, number>;
  by_status:      Record<string, number>;
  by_issue_type:  Record<string, number>;
  by_destination: Record<string, number>;
  by_channel:     Record<string, number>;
  by_audit:       Record<string, number>;
  last_updated:   string;
}

export interface ShipStationIssuesResponse {
  orders:  ShipStationIssueOrder[];
  summary: ShipStationIssuesSummary;
}

export interface OrderItemDetail {
  product_id:  number;
  title:       string;
  sku:         string;
  quantity:    number;
  image_url:   string | null;
  variant_id:  number | null;
}

export interface OrderItemsResponse {
  items:         OrderItemDetail[];
  product_count: number;
  total_units:   number;
}

