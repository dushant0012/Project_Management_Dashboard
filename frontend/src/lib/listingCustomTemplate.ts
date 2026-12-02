export type ListingViewId = "all" | "incoming" | "needs_attention" | "ready_published";

export type ListingSourceType = "freshdesk" | "upload" | "url" | "image" | "inventory";

export type ListingRunStage =
  | "collect_sources"
  | "inventory_discovery"
  | "extract_line_sheet"
  | "shopify_preflight"
  | "resolve_missing_information"
  | "prepare_listing_plan"
  | "execute_listing"
  | "verify_live";

export type ListingAuditStage = ListingRunStage;

export type ListingBatchCreate = {
  vendor: string;
  target_stores: string[];
  sources: Array<{
    source_type: ListingSourceType;
    name?: string;
    url?: string;
    external_id?: string;
  }>;
};

export type ListingRun = {
  id: string;
  batch_id: string;
  batch_revision: number;
  stage: ListingRunStage;
  status: string;
  provider_status: string;
  parent_run_id?: string | null;
  error_message: string | null;
  requires_action_prompt?: string | null;
  request?: { style_ids?: string[]; [key: string]: unknown };
  result?: {
    summary?: string;
    result_json?: {
      retryable_failures?: unknown[];
      warnings?: string[];
      [key: string]: unknown;
    };
    [key: string]: unknown;
  } | null;
  plan_hash?: string | null;
  approval_status?: "approved" | "rejected" | "stale" | null;
  approved_scope?: Array<{ style_id: string; store: string; action: string }>;
  rejection_reason?: string | null;
  reviewed_at?: string | null;
  started_at: string;
  finished_at: string | null;
};

export type ListingSource = {
  id: string;
  source_type: string;
  name: string;
  url?: string | null;
  metadata?: {
    original_filename?: string;
    byte_size?: number;
    freshdesk_ticket_id?: string;
    freshdesk_attachment_id?: string;
    [key: string]: unknown;
  };
  received_at: string | null;
};

export type ListingVariant = {
  id: string;
  sku: string | null;
  color: string | null;
  size: string | null;
  shopify_variant_id?: string | null;
  match_status?: string | null;
};

export type ListingImage = {
  id: string;
  variant_id: string | null;
  color: string | null;
  url: string;
  thumbnail_url: string | null;
  usage_approved: boolean | number;
};

export type ListingAction = {
  store?: string;
  action?: string;
  field?: string;
  current?: unknown;
  proposed?: unknown;
  [key: string]: unknown;
};

export type ListingStyle = {
  id: string;
  version: number;
  vendor: string;
  brand: string | null;
  style_number: string | null;
  title: string | null;
  materials: string | null;
  description: string | null;
  measurements: string | null;
  unit_cost: string | null;
  vendor_retail: string | null;
  approved_price: string | null;
  currency: string | null;
  target_store: string | null;
  classification: string | null;
  proposed_actions: ListingAction[];
  verification_evidence?: unknown[];
  shopify_product_id?: string | null;
  live_url?: string | null;
  status: string;
  missing_fields: string[];
  variants: ListingVariant[];
  images: ListingImage[];
};

export type ListingStyleUpdate = {
  version: number;
  variant_id?: string | null;
  color?: string | null;
  size?: string | null;
  image_urls?: string[] | null;
} & Partial<Pick<ListingStyle,
  "brand" | "style_number" | "title" | "materials" | "description" | "measurements" |
  "unit_cost" | "vendor_retail" | "approved_price" | "currency" | "target_store"
>>;

export const changedListingStyleFields = (
  current: ListingStyleUpdate,
  stored: ListingStyleUpdate,
): ListingStyleUpdate => {
  const changed = Object.fromEntries(Object.entries(current).filter(
    ([key, value]) => key === "version" || JSON.stringify(value) !== JSON.stringify(stored[key as keyof ListingStyleUpdate]),
  )) as ListingStyleUpdate;
  if (("color" in changed || "size" in changed) && current.variant_id) changed.variant_id = current.variant_id;
  return changed;
};

export type ListingInventoryCandidate = {
  id: string;
  sku: string;
  available: string | null;
  inventory: Record<string, unknown>;
  source_ids: string[];
  match_status: string;
  matches: Array<{
    product_id?: string | null;
    variant_id?: string | null;
    title?: string | null;
    url?: string | null;
    product_url?: string | null;
    [key: string]: unknown;
  }>;
  error_message: string | null;
  verified_at: string | null;
  promoted_style_id?: string | null;
};

export type ListingInventorySummary = {
  total: number;
  processed: number;
  already_listed: number;
  listing_opportunity: number;
  ambiguous_match: number;
  lookup_failed: number;
  pending: number;
  verified_at: string | null;
};

export type ListingBatch = {
  id: string;
  revision: number;
  vendor: string;
  received_at: string | null;
  owner: string | null;
  target_stores: string[];
  status: string;
  next_action: string | null;
  style_count: number;
  ready_count: number;
  variant_count: number;
  missing_count: number;
  source_count: number;
  sources?: ListingSource[];
  styles?: ListingStyle[];
  runs?: ListingRun[];
  inventory_candidates?: ListingInventoryCandidate[];
  inventory_summary?: ListingInventorySummary | null;
  inventory_count?: number;
  inventory_candidates_truncated?: boolean;
  inventory_opportunities?: number;
  inventory_attention?: number;
};

export type ListingWorkspace = {
  summary: {
    new_styles: number;
    blocked_styles: number;
    awaiting_approval: number;
    published: number;
    batches: number;
    styles: number;
    variants: number;
  };
  views: Record<ListingViewId, ListingBatch[]>;
  updated_at: string | null;
};

export type ListingBatchFilters = {
  search: string;
  status: string;
  store: string;
  vendor: string;
  owner: string;
  dateFrom: string;
  dateTo: string;
};

export function allListingBatches(views: Partial<Record<ListingViewId, ListingBatch[]>>): ListingBatch[] {
  if (views.all) return views.all;
  return [...new Map(Object.values(views).flat().map(batch => [batch.id, batch])).values()];
}

export function filterListingBatches(batches: ListingBatch[], filters: ListingBatchFilters): ListingBatch[] {
  const search = filters.search.trim().toLocaleLowerCase();
  return batches.filter(batch => {
    if (search && ![batch.vendor, batch.status, batch.owner, batch.next_action, ...batch.target_stores].some(value => String(value || "").toLocaleLowerCase().includes(search))) return false;
    if (filters.status && batch.status !== filters.status) return false;
    if (filters.store && !batch.target_stores.includes(filters.store)) return false;
    if (filters.vendor && batch.vendor !== filters.vendor) return false;
    if (filters.owner && (batch.owner || "Unassigned") !== filters.owner) return false;
    const received = batch.received_at?.slice(0, 10) || "";
    if (filters.dateFrom && (!received || received < filters.dateFrom)) return false;
    if (filters.dateTo && (!received || received > filters.dateTo)) return false;
    return true;
  });
}
