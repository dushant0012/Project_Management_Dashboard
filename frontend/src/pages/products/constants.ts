import type { Product } from "../../types";
import { getDaysOfInventory } from "./inventory";
import type {
  ProdTab,
  ViewWindow,
  MetricWindow,
  TagPrefixFilter,
  InventoryFilter,
  ApprovalFilter,
  ChannelStatusFilter,
  SavedPriceItem,
  SavedTagItem,
  SavedCustomLabelItem,
  ProductSyncField,
  ProductSyncStoreResult,
  PricePushStats,
  ShopifyPushHistoryItem,
  ShopifyPushHistoryResponse,
  ProductReturnDetail,
  ProductReturnGroup,
  BulkPushMode,
  SheetNotePayload,
  SingleEditMode,
  ProductEditTabMode,
  ProductOverviewSectionsPreference,
  BulkAccessRule,
  BulkAccessUserPrefs,
  BulkTagPushTarget,
  BulkTagStoreSelection,
  GoogleLabelKey,
  BulkStatusGroup,
  PricePushTarget,
  SalesChannel,
  SalesChannelMap,
  ProductColumnKey,
  ColumnPresetView,
  ProductColumnsPreference,
  ExportColumnKey,
  PushStore,
  BulkCuratedTags,
  ProductOverviewSectionKey,
  PriceInputWithModifiersProps,
  TagPrefixSelectorColumnProps,
} from "./types";

export const PUSH_RETRY_HINT = "Please try after some time.";

export const PUSH_CONTEXT_PATTERN = /\b(push|pushed|pushing|shopify|faire)\b/i;

export const PUSH_FAILURE_PATTERN = /\b(failed|failure|issue|issues|could not|no stores pushed)\b/i;

export const withPushFailureRetryHint = (message: string, type: "success" | "error" | "info" | "warning", title?: string) => {
  const context = `${title || ""} ${message}`;
  if ((type === "error" || type === "warning") && PUSH_CONTEXT_PATTERN.test(context) && PUSH_FAILURE_PATTERN.test(context)) {
    return `Failed.\n${PUSH_RETRY_HINT}`;
  }
  return message;
};

export const METRIC_WINDOWS: MetricWindow[] = ["30d", "60d", "90d", "12m"];

export const TAG_PREFIX_FILTERS: { label: string; prefix: TagPrefixFilter }[] = [
  { label: "Best Tag", prefix: "best" },
  { label: "Top Tag", prefix: "top" },
  { label: "Sale Tag", prefix: "sale" },
];

export const PRODUCT_EDIT_TABS: { mode: ProductEditTabMode; label: string }[] = [
  { mode: "overview", label: "Overview" },
  { mode: "tags", label: "All Tags" },
  { mode: "internalTags", label: "Internal Tags" },
  { mode: "status", label: "Status" },
  { mode: "price", label: "Price" },
  { mode: "publishChannels", label: "Publish Channels" },
  { mode: "return", label: "Return" },
  { mode: "notes", label: "Notes" },
  { mode: "sheetNote", label: "Sheet Note" },
  { mode: "access", label: "Access" },
  { mode: "analytics", label: "Analytics" },
  { mode: "variantTracker", label: "Variant Tracker" },
  { mode: "taskTracker", label: "Task Tracker" },
];

export const DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY = PRODUCT_EDIT_TABS.reduce((acc, tab) => {
  acc[tab.mode] = true;
  return acc;
}, {} as Record<ProductEditTabMode, boolean>);

export const PRODUCT_EDIT_TAB_VISIBILITY_KEY = "products.editTabs.visible";

export const PRODUCT_EDIT_TAB_DELETED_KEY = "products.editTabs.deleted";

export const PRODUCT_OVERVIEW_SECTIONS: { key: ProductOverviewSectionKey; label: string }[] = [
  { key: "chart", label: "Pageviews & Sold" },
  { key: "variants", label: "Variants" },
  { key: "notes", label: "Notes" },
];

export const DEFAULT_PRODUCT_OVERVIEW_SECTIONS = PRODUCT_OVERVIEW_SECTIONS.reduce((acc, section) => {
  acc[section.key] = true;
  return acc;
}, {} as Record<ProductOverviewSectionKey, boolean>);

export const PRODUCT_OVERVIEW_SECTIONS_PREF_KEY = "products.overviewSections";

export const PRODUCT_OVERVIEW_SECTIONS_DELETED_KEY = "products.overviewSections.deleted";

export const GOOGLE_LABEL_KEY_OPTIONS: { key: GoogleLabelKey; label: string }[] = [
  { key: "custom_label_0", label: "Custom Label 0" },
  { key: "custom_label_1", label: "Custom Label 1" },
  { key: "custom_label_2", label: "Custom Label 2" },
  { key: "custom_label_3", label: "Custom Label 3" },
  { key: "custom_label_4", label: "Custom Label 4" },
];

export const STORES = ["tdo", "wdo", "kos", "im"] as const;

export const PUSH_STORES = ["tdo", "wdo", "kos", "im", "faire", "faire_im"] as const;

export const STORE_LABELS: Record<string, string> = { tdo: "TDO", wdo: "WDO", kos: "KOS", im: "IM", faire: "Faire", faire_im: "Faire IM" };

export const BULK_STATUS_OPTIONS = ["active", "draft"] as const;

export const FALLBACK_BULK_BEST_TAGS = [
  "BestProm", "BestFormal", "BestMOB", "BestPlus", "BestLongSleeve", "BestCocktail", "BestWedding", "BestCouture",
  "BestQuince", "BestBridesmaid", "BestShortMob", "BestHomecoming", "BestSexy", "BestSequins", "BestMermaid", "BestCorset",
];

export const FALLBACK_BULK_TOP_TAGS = [
  "TopProm", "TopFormal", "TopMOB", "TopPlus", "TopLongSleeve", "TopCocktail", "TopWedding", "TopCouture",
  "TopQuince", "TopBridesmaid", "TopShortMOB", "TopHomecoming", "TopSexy", "TopSequins", "TopMermaid", "TopCorset",
];

export const FALLBACK_BULK_PIN_TAGS = ["PinProm", "PinFormal", "PinMOB", "PinPlus"];

export const FALLBACK_BULK_NO_TAGS = ["NoProm", "NoFormal"];

export const BULK_CURATED_TAG_PREFIXES = ["best", "top", "pin", "no", "collection"];

export const shouldHideBulkTagOption = (tag: string) => tag.toLowerCase().includes("pink");

export const BULK_TAG_SHEET_ID = "1Nv3W7ZqVC-EfL5A7UmbKT6yV3Kwfg1gGNnAwmkMiFOg";

export const BULK_TAG_SHEET_GID = "1189404911";

export const BULK_TAG_SHEET_URL = `https://docs.google.com/spreadsheets/d/${BULK_TAG_SHEET_ID}/edit?gid=${BULK_TAG_SHEET_GID}#gid=${BULK_TAG_SHEET_GID}`;

export const DEFAULT_BULK_CURATED_TAGS: BulkCuratedTags = {
  best: FALLBACK_BULK_BEST_TAGS,
  top: FALLBACK_BULK_TOP_TAGS,
  pin: FALLBACK_BULK_PIN_TAGS,
  no: FALLBACK_BULK_NO_TAGS,
  collection: [],
};

export const parseCsvRows = (csv: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '"') {
      if (inQuotes && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      row.push(cell.trim());
      cell = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows;
};

export const cleanSheetTags = (values: string[]) =>
  Array.from(
    new Set(
      values
        .flatMap((value) => value.split(/\s+/))
        .map((value) => value.trim())
        .filter(Boolean)
    )
  );

export const readSingleColumnRows = (rows: string[][], splitWhitespace = true) => {
  const values = rows.map(row => row[0] || "");
  if (splitWhitespace) return cleanSheetTags(values);
  return Array.from(new Set(values.map(value => value.trim()).filter(Boolean)));
};

export const fetchSheetRangeTags = async (range: string, splitWhitespace = true) => {
  const url = `https://docs.google.com/spreadsheets/d/${BULK_TAG_SHEET_ID}/gviz/tq?tqx=out:csv&gid=${BULK_TAG_SHEET_GID}&range=${encodeURIComponent(range)}`;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!response.ok) throw new Error(`Sheet request failed for ${range}: ${response.status}`);
    const body = await response.text();
    if (response.headers.get("content-type")?.includes("text/html") || /^\s*(?:<!doctype\s+html|<html)/i.test(body)) {
      throw new Error(`Sheet returned an HTML page instead of tags for ${range}`);
    }
    return readSingleColumnRows(parseCsvRows(body), splitWhitespace);
  } finally {
    window.clearTimeout(timeout);
  }
};

export const PAGE_SIZE = 20;

export const PRODUCT_COLUMNS_PREF_KEY = "products.columns";

export const DEFAULT_VENDOR = "Master Products";

export const NEW_YORK_VENDOR_FILTER = "__new_york_vendor__";

export const NEW_YORK_VENDOR_NAMES = new Set([
  "adrianna papell",
  "aidan mattox",
  "badgley mischka",
  "london times",
  "maggy london",
  "sl fashion",
  "betsy adams",
  "betsy & adam",
  "tahari",
  "alex evenings",
  "rm richards",
]);

export const HIDDEN_VENDOR_FILTERS = new Set(["the dress outlet", "kos couture"]);

export const PRODUCT_COLUMNS: { key: ProductColumnKey; label: string }[] = [
  { key: "bulkEdit", label: "Edit" },
  { key: "image", label: "Image" },
  { key: "style", label: "Style" },
  { key: "approval", label: "Approval" },
  { key: "vendor", label: "Vendor" },
  { key: "retail", label: "Retail" },
  { key: "retailMultiplier", label: "Retail X" },
  { key: "wholesale", label: "Wholesale" },
  { key: "wholesaleMultiplier", label: "Wholesale X" },
  { key: "cost", label: "Cost" },
  { key: "wholesaleDiff", label: "Price Diff" },
  { key: "customLabel", label: "Google Label 0" },
  { key: "customLabel1", label: "Google Label 1" },
  { key: "customLabel2", label: "Google Label 2" },
  { key: "customLabel3", label: "Google Label 3" },
  { key: "customLabel4", label: "Google Label 4" },
  { key: "semrushVolume", label: "Volume" },
  { key: "semrushPosition", label: "Position" },
  { key: "views", label: "Views" },
  { key: "sold", label: "Sold" },
  { key: "retailSold", label: "Retail Sold" },
  { key: "returnNo", label: "Return No" },
  { key: "returns", label: "Return" },
  { key: "conversionRate", label: "Conversion Rate" },
  { key: "stock", label: "Stock" },
  { key: "daysOfInventory", label: "Days of Inventory" },
  { key: "totalReviews", label: "Total Reviews" },
  { key: "avgRating", label: "Avg Rating" },
  { key: "tdoChannelStatus", label: "TDO Status" },
  { key: "inventoryIssues", label: "Inventory Issues" },
  { key: "status", label: "Status" },
  { key: "notes", label: "Notes" },
  { key: "createdAt", label: "Created At" },
];

export const PRODUCT_COLUMN_SOURCE: Record<ProductColumnKey, string> = {
  bulkEdit: "UI",
  image: "Shopify / data.db",
  style: "data.db",
  approval: "GMC",
  vendor: "data.db",
  retail: "Shopify / data.db",
  retailMultiplier: "Retail / Cost (app.db)",
  wholesale: "Shopify / data.db",
  wholesaleMultiplier: "Wholesale / Cost (app.db)",
  cost: "app.db / Ferzan Admin",
  wholesaleDiff: "WDO, KOS & IM Stores",
  customLabel: "Shopify metafields / data.db",
  customLabel1: "Shopify metafields / data.db",
  customLabel2: "Shopify metafields / data.db",
  customLabel3: "Shopify metafields / data.db",
  customLabel4: "Shopify metafields / data.db",
  semrushVolume: "Semrush CSV",
  semrushPosition: "Semrush CSV",
  views: "GA4",
  sold: "Shopify + Faire + Faire IM",
  retailSold: "data.db",
  returnNo: "data.db",
  returns: "Redo - returns / sold * 100",
  conversionRate: "GA4 + Shopify - sold / views * 100",
  stock: "Shopify",
  daysOfInventory: "Current stock × days in selected lookback period ÷ Retail Sold in that period (12m = 365 days)",
  totalReviews: "Reviews DB",
  avgRating: "Reviews DB",
  tdoChannelStatus: "Shopify",
  inventoryIssues: "Shopify / data.db",
  status: "Shopify / Faire",
  tags: "Shopify / data.db / Bulk Tags Sheet",
  notes: "app.db",
  createdAt: "data.db",
};

export const PRODUCT_COLUMN_SYNC_GROUP: Record<ProductColumnKey, "db" | "shopify" | "ga4" | "redo" | "gmc" | "semrush" | "reviews" | "faire" | "ui"> = {
  bulkEdit: "ui",
  image: "shopify",
  style: "db",
  approval: "gmc",
  vendor: "db",
  retail: "shopify",
  retailMultiplier: "db",
  wholesale: "shopify",
  wholesaleMultiplier: "db",
  cost: "db",
  wholesaleDiff: "shopify",
  customLabel: "shopify",
  customLabel1: "shopify",
  customLabel2: "shopify",
  customLabel3: "shopify",
  customLabel4: "shopify",
  semrushVolume: "semrush",
  semrushPosition: "semrush",
  views: "ga4",
  sold: "shopify",
  retailSold: "db",
  returnNo: "db",
  returns: "redo",
  conversionRate: "ga4",
  stock: "shopify",
  daysOfInventory: "db",
  totalReviews: "reviews",
  avgRating: "reviews",
  tdoChannelStatus: "shopify",
  inventoryIssues: "shopify",
  status: "shopify",
  tags: "shopify",
  notes: "db",
  createdAt: "db",
};

export const FELYA_ONLY_PRODUCT_COLUMN_KEYS = new Set<ProductColumnKey>(["retailMultiplier", "wholesaleMultiplier", "cost"]);

export const DEFAULT_PRODUCT_COLUMN_ORDER = PRODUCT_COLUMNS.map(col => col.key);
// Frozen-column edges. The leading solid shadow paints over the sub-pixel seam
// between adjacent sticky cells so scrolled rows can't show through while sliding.

export const STICKY_SEAM = "-4px 0 0 0 rgb(var(--bg2))";

export const STICKY_EDGE = "-4px 0 0 0 rgb(var(--bg2)), 6px 0 8px -6px rgba(0,0,0,0.30)";

export const EXTRA_GOOGLE_LABEL_COLUMNS: ProductColumnKey[] = ["customLabel1", "customLabel2", "customLabel3", "customLabel4"];

export const GOOGLE_LABEL_TABLE_FIELDS: { column: ProductColumnKey; field: string; key: GoogleLabelKey }[] = [
  { column: "customLabel", field: "google_shopping_label_0", key: "custom_label_0" },
  { column: "customLabel1", field: "google_shopping_label_1", key: "custom_label_1" },
  { column: "customLabel2", field: "google_shopping_label_2", key: "custom_label_2" },
  { column: "customLabel3", field: "google_shopping_label_3", key: "custom_label_3" },
  { column: "customLabel4", field: "google_shopping_label_4", key: "custom_label_4" },
];

export const GOOGLE_LABEL_COLUMN_KEYS = new Set<ProductColumnKey>(GOOGLE_LABEL_TABLE_FIELDS.map(field => field.column));

// The Custom Label tab owns the Google Label columns; the All tab no longer shows them.
/** Google Custom Labels tab only: a ✓ / ✗ for "has any Google label". Not a
 *  ProductColumnKey, so it never shows in the All tab's column settings. */
export const LABEL_STATUS_COLUMN = "labelStatus" as const;
export const GMC_ERRORS_COLUMN = "gmcErrors" as const;
export const GMC_DESCRIPTION_COLUMN = "gmcDescription" as const;

export const CUSTOM_LABEL_TAB_COLUMN_ORDER: (ProductColumnKey | typeof LABEL_STATUS_COLUMN | typeof GMC_ERRORS_COLUMN | typeof GMC_DESCRIPTION_COLUMN)[] = ["bulkEdit", "image", "style", "vendor", "approval", LABEL_STATUS_COLUMN, GMC_ERRORS_COLUMN, GMC_DESCRIPTION_COLUMN, ...GOOGLE_LABEL_COLUMN_KEYS];

export const HIDDEN_BY_DEFAULT_COLUMNS = new Set<ProductColumnKey>(["returns", ...EXTRA_GOOGLE_LABEL_COLUMNS]);

export const DEFAULT_PRODUCT_COLUMNS = PRODUCT_COLUMNS.reduce((acc, col) => {
  acc[col.key] = !HIDDEN_BY_DEFAULT_COLUMNS.has(col.key);
  return acc;
}, {} as Record<ProductColumnKey, boolean>);

export const TAG_FILTER_COLUMN_KEYS = new Set<ProductColumnKey>(["bulkEdit", "image", "style", "vendor", "tags"]);

export const ANALYTICS_METRIC_COLUMN_KEYS: ProductColumnKey[] = [
  "semrushVolume",
  "semrushPosition",
  "views",
  "sold",
  "retailSold",
  "returnNo",
  "returns",
  "conversionRate",
  "stock",
  "daysOfInventory",
  "totalReviews",
  "avgRating",
];

export const ANALYTICS_PRESET_COLUMN_KEYS: ProductColumnKey[] = ["bulkEdit", "image", "style", ...ANALYTICS_METRIC_COLUMN_KEYS];

export const LISTING_PRESET_COLUMN_KEYS: ProductColumnKey[] = [
  "bulkEdit",
  "image",
  "style",
  "vendor",
  ...PRODUCT_COLUMNS
    .map(col => col.key)
    .filter(key => !["bulkEdit", "image", "style", "vendor"].includes(key) && !ANALYTICS_METRIC_COLUMN_KEYS.includes(key) && !EXTRA_GOOGLE_LABEL_COLUMNS.includes(key)),
];

export function getWholesalePriceValue(p: Product): number | null {
  const values = [p.wdo_price, p.kos_price, p.im_price]
    .map(value => Number(value))
    .filter(value => Number.isFinite(value) && value > 0);
  return values.length ? Math.min(...values) : null;
}

export const EXPORT_COLUMNS: { key: ExportColumnKey; label: string; getValue: (p: Product, window?: MetricWindow) => unknown }[] = [
  { key: "style_number", label: "Style #", getValue: p => p.style_number },
  { key: "vendor", label: "Vendor", getValue: p => p.vendor },
  { key: "product_url", label: "Product URL", getValue: p => p.product_url },
  { key: "tdo_price", label: "Retail", getValue: p => p.tdo_price },
  { key: "wholesale_price", label: "Wholesale", getValue: p => getWholesalePriceValue(p) },
  { key: "total_inventory", label: "Stock", getValue: p => p.total_inventory },
  { key: "days_of_inventory", label: "Days of Inventory", getValue: (p, window) => getDaysOfInventory(p, window)?.toFixed(0) ?? "" },
  { key: "tdo_status", label: "TDO Status", getValue: p => p.tdo_status },
  { key: "wdo_status", label: "WDO Status", getValue: p => p.wdo_status },
  { key: "kos_status", label: "KOS Status", getValue: p => p.kos_status },
  { key: "im_status", label: "IM Status", getValue: p => p.im_status },
  { key: "faire_status", label: "Faire Status", getValue: p => p.faire_status },
  { key: "pageviews_30d", label: "Views 30d", getValue: p => p.pageviews_30d },
  { key: "pageviews_60d", label: "Views 60d", getValue: p => p.pageviews_60d },
  { key: "pageviews_90d", label: "Views 90d", getValue: p => p.pageviews_90d },
  { key: "pageviews_12m", label: "Views 12m", getValue: p => p.pageviews_12m ?? p.pageviews_1yr },
  { key: "units_sold_30d", label: "Sold 30d", getValue: p => p.units_sold_30d },
  { key: "units_sold_60d", label: "Sold 60d", getValue: p => p.units_sold_60d },
  { key: "units_sold_90d", label: "Sold 90d", getValue: p => p.units_sold_90d },
  { key: "units_sold_12m", label: "Sold 12m", getValue: p => p.units_sold_12m ?? p.sold_12 },
  { key: "merch_sold_12m", label: "Retail Sold 12m", getValue: p => p.merch_sold_12m },
  { key: "return_rate_30d", label: "Return 30d", getValue: p => p.return_rate_30d },
  { key: "return_rate_60d", label: "Return 60d", getValue: p => p.return_rate_60d },
  { key: "return_rate_90d", label: "Return 90d", getValue: p => p.return_rate_90d },
  { key: "current_target_tags", label: "Tags", getValue: p => p.current_target_tags },
  { key: "listing_notes", label: "Notes", getValue: p => p.listing_notes },
];

export const DEFAULT_EXPORT_COLUMNS = EXPORT_COLUMNS.reduce((acc, col) => {
  acc[col.key] = ["style_number", "vendor", "tdo_price", "wholesale_price", "total_inventory", "tdo_status", "wdo_status", "kos_status", "im_status", "faire_status"].includes(col.key);
  return acc;
}, {} as Record<ExportColumnKey, boolean>);

export const liveSoldClientCache = new Map<string, { at: number; sold: Record<string, number> }>();

export const LIVE_SOLD_CLIENT_MS = 90_000;
