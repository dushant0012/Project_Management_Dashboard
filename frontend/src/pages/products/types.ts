import type { ProductOverviewSectionKey } from "../../components/products/ProductStyleOverview";
import type { Product } from "../../types";

export type { ProductOverviewSectionKey };

export type ProdTab = "overview" | "all" | "price" | "customLabel" | "sync" | "issues" | "productSync" | "imageHealth" | "productFeedAudit" | "connectionSheet" | "todos" | "sku" | "connection" | "ai-audit";

export type ViewWindow = "30d" | "60d" | "90d" | "12m" | "1yr";

export type MetricWindow = "30d" | "60d" | "90d" | "12m";

export type TagPrefixFilter = "best" | "top" | "sale";

export type InventoryFilter = "all" | "lt10" | "gt10";

export type ApprovalFilter = "all" | "approved" | "partial" | "disapproved" | "pending" | "unknown";

export type ChannelStatusFilter = "all" | "tdo_only" | "tdo_wholesale" | "inventory_sync" | "issues";

export type SavedPriceItem = {
  product: Product;
  retail: string;
  wholesale: string;
  faire: string;
  faire_im: string;
  retailEdited: boolean;
  wholesaleEdited: boolean;
};

export type SavedTagItem = { product: Product; originalTags: string[]; currentTags: string[] };

export type SavedCustomLabelItem = { product: Product; label: string; key?: string };

export type ProductSyncField = "stock" | "retail" | "wholesale" | "google_label" | "tags";

export type ProductSyncStoreResult = {
  store: string;
  status: "synced" | "failed" | "missing" | "pending";
  fields: ProductSyncField[];
  message?: string;
};

export type PricePushStats = { total: number; pushed: number; failed: number };

export type ShopifyPushHistoryItem = {
  id: number;
  style_number: string;
  admin_link: string;
  action_type: string;
  payload?: Record<string, any>;
  store?: string | null;
  pushed_by?: string | null;
  status: string;
  result_message?: string | null;
  created_at?: string | null;
  processed_at?: string | null;
  synced_column?: string | null;
  synced_value?: string | null;
  pushed_retail?: string | null;
  pushed_wholesale?: string | null;
  image_url?: string | null;
};

export type ShopifyPushHistoryResponse = {
  date: string;
  summary: { total: number; done: number; failed: number; pending: number };
  history: ShopifyPushHistoryItem[];
};

export type ProductReturnDetail = {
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
};

export type ProductReturnGroup = {
  style: string;
  count: number;
  last_return_date: string;
  image_src?: string;
  details: ProductReturnDetail[];
};

export type BulkPushMode = "overview" | "tags" | "internalTags" | "googleLabel" | "status" | "price" | "publishChannels" | "return" | "notes" | "sheetNote" | "work" | "access" | "analytics" | "variantTracker" | "taskTracker" | "comparison";

export type SheetNotePayload = {
  sheet_name: string;
  google_sheet_url: string;
  headers: string[];
  rows: { sheet_row: number; values: string[] }[];
};

export type SingleEditMode = "overview" | "tags" | "internalTags" | "googleLabel" | "status" | "price" | "publishChannels" | "return" | "notes" | "sheetNote" | "work" | "access" | "analytics" | "variantTracker" | "taskTracker" | "comparison";

export type ProductEditTabMode = Exclude<SingleEditMode, "comparison">;

export type ProductOverviewSectionsPreference = Partial<Record<ProductOverviewSectionKey, boolean>>;

export type BulkAccessRule = { can_view: boolean; can_edit: boolean };

export type BulkAccessUserPrefs = {
  user_id: number;
  name: string;
  email: string;
  role: string;
  is_active: boolean;
  prefs: Record<string, Record<string, BulkAccessRule | boolean>>;
};

export type BulkTagPushTarget = "tags" | "googleLabel";

export type BulkTagStoreSelection = "all" | "retail" | "wholesale" | "kos" | "im";

export type GoogleLabelKey = "custom_label_0" | "custom_label_1" | "custom_label_2" | "custom_label_3" | "custom_label_4";

export type BulkStatusGroup = "all" | "retail" | "wholesale";

export type PricePushTarget = "shopify" | "faire" | "faire_im";

export type SalesChannel = { id: string; name: string };

export type SalesChannelMap = Record<string, SalesChannel[]>;

export type ProductColumnKey =
  | "bulkEdit"
  | "image"
  | "style"
  | "approval"
  | "vendor"
  | "totalReviews"
  | "avgRating"
  | "retail"
  | "retailMultiplier"
  | "wholesale"
  | "wholesaleMultiplier"
  | "cost"
  | "wholesaleDiff"
  | "customLabel"
  | "customLabel1"
  | "customLabel2"
  | "customLabel3"
  | "customLabel4"
  | "semrushVolume"
  | "semrushPosition"
  | "views"
  | "sold"
  | "retailSold"
  | "returnNo"
  | "returns"
  | "conversionRate"
  | "stock"
  | "daysOfInventory"
  | "tdoChannelStatus"
  | "inventoryIssues"
  | "status"
  | "tags"
  | "notes"
  | "createdAt";

export type ColumnPresetView = "all" | "analytics" | "listing" | "tag";

export type ProductColumnsPreference = {
  columnColors?: Record<string, import("../../lib/columnColors").ColumnColors>;
  visibleColumns?: Partial<Record<ProductColumnKey, boolean>>;
  columnOrder?: ProductColumnKey[];
  deletedColumns?: ProductColumnKey[];
  /** Master version this personal layout was made on; a newer Master layout replaces it. */
  masterVersion?: string | null;
};

export type ExportColumnKey =
  | "style_number"
  | "vendor"
  | "product_url"
  | "tdo_price"
  | "wholesale_price"
  | "total_inventory"
  | "days_of_inventory"
  | "tdo_status"
  | "wdo_status"
  | "kos_status"
  | "im_status"
  | "faire_status"
  | "pageviews_30d"
  | "pageviews_60d"
  | "pageviews_90d"
  | "pageviews_12m"
  | "units_sold_30d"
  | "units_sold_60d"
  | "units_sold_90d"
  | "units_sold_12m"
  | "merch_sold_12m"
  | "return_rate_30d"
  | "return_rate_60d"
  | "return_rate_90d"
  | "current_target_tags"
  | "listing_notes";

export type PushStore = "tdo" | "wdo" | "kos" | "im" | "faire" | "faire_im";

export type BulkCuratedTags = { best: string[]; top: string[]; pin: string[]; no: string[]; collection: string[] };

export interface PriceInputWithModifiersProps {
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  heightClass?: string;
  widthClass?: string;
  theme: "indigo" | "emerald" | "amber";
  pctMod: string;
  setPctMod: (val: string) => void;
  addMod: string;
  setAddMod: (val: string) => void;
  onApplyPct: () => void;
  onApplyAdd: () => void;
  disabled?: boolean;
}

export interface TagPrefixSelectorColumnProps {
  title: string;
  themeColor: "indigo" | "emerald" | "fuchsia" | "cyan";
  prefix: string | null;
  allTags: string[];
  exactTags?: string[];
  hiddenTags?: string[];
  selectedTags: string[];
  removeTags?: string[];
  onToggleRemoveTag?: (tag: string) => void;
  onToggleTag: (tag: string) => void;
  onToggleAll: (selectAll: boolean) => void;
  onDeleteTagOption?: (tag: string) => void;
  showAllControl?: boolean;
  customInput?: React.ReactNode;
  disabled?: boolean;
  scrollOptions?: boolean;
}
