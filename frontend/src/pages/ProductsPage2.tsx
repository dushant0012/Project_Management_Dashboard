import { PanelTitle } from "../components/products/PanelTitle";
import { ColumnVisibilityMenu } from "../components/table/ColumnVisibilityMenu";
import ColorableTable from "../components/table/ColorableTable";
import { TableLoadingBoundary } from "../components/ui/TableLoadingBoundary";
import { SkBlock, SkCardGrid, SkTable, SkChart } from "../components/ui/SkeletonPrimitives";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import PageSkeleton from "../components/ui/PageSkeleton";
import { Children, useState, useEffect, useCallback, useRef, useMemo, useLayoutEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { isDashboardTabOn } from "../lib/dashboardMenu";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import type { Product, ProductStats, SkuAnalysis } from "../types";
import { RefreshCw, Search, AlertTriangle, Trophy, X, ExternalLink, Package, Calendar, ShoppingBag, ChevronLeft, ChevronRight, Shield, Database, Check, Plus, Minus, ChevronDown, ChevronUp, Info, ClipboardList, Download, History, Eye, Edit2, Users } from "lucide-react";
import ProductDrawer from "../components/ProductDrawer";
import SkuAnalysisPanel from "../components/SkuAnalysisPanel";
import DeadStockPanel from "../components/listing/DeadStockPanel";
import ProductWorkOrderModal from "../components/workorders/ProductWorkOrderModal";
import WorkOrderKanban from "../components/workorders/WorkOrderKanban";
import WorkOrderDetail from "../components/workorders/WorkOrderDetail";
import ProductsAccessTab from "../components/admin/ProductsAccessTab";
import StyleTaskTracker, { BulkStyleTaskTracker } from "../components/workorders/StyleTaskTracker";
import {
  AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";

const PUSH_RETRY_HINT = "Please try after some time.";
const PUSH_CONTEXT_PATTERN = /\b(push|pushed|pushing|shopify|faire)\b/i;
const PUSH_FAILURE_PATTERN = /\b(failed|failure|issue|issues|could not|no stores pushed)\b/i;

const withPushFailureRetryHint = (message: string, type: "success" | "error" | "info" | "warning", title?: string) => {
  const context = `${title || ""} ${message}`;
  if ((type === "error" || type === "warning") && PUSH_CONTEXT_PATTERN.test(context) && PUSH_FAILURE_PATTERN.test(context)) {
    return `Failed.\n${PUSH_RETRY_HINT}`;
  }
  return message;
};
interface Props {
  auth: {
    user?: { id: number; role: string; name: string };
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
    canSubEdit: (s: string) => boolean;
    canSubEditPrices: (s: string) => boolean;
    canSubEditPush: (s: string) => boolean;
    canSubEditDetails: (s: string) => boolean;
    canSubEditGraphs: (s: string) => boolean;
    canSubEditInventory: (s: string) => boolean;
    canSubEditNotes: (s: string) => boolean;
    canSubEditPushViewTags: (s: string) => boolean;
    canSubEditPushEditTags: (s: string) => boolean;
    canSubEditPushViewGoogleLabel: (s: string) => boolean;
    canSubEditPushEditGoogleLabel: (s: string) => boolean;
    canSubEditPushViewStatus: (s: string) => boolean;
    canSubEditPushEditStatus: (s: string) => boolean;
    canSubEditPushViewPrice: (s: string) => boolean;
    canSubEditPushEditPrice: (s: string) => boolean;
    canSubEditPushViewPublishChannels: (s: string) => boolean;
    canSubEditPushEditPublishChannels: (s: string) => boolean;
    canSubEditPushViewNotes: (s: string) => boolean;
    canSubEditPushEditNotes: (s: string) => boolean;
    canSubViewProductsIssues?: (s: string) => boolean;
  }
}

type ProdTab = "overview" | "all" | "issues" | "connectionSheet" | "todos" | "sku" | "connection" | "ai-audit";
type ViewWindow = "30d" | "60d" | "90d" | "12m" | "1yr";
type MetricWindow = "30d" | "60d" | "90d" | "12m";
type TagPrefixFilter = "best" | "top" | "sale";
type InventoryFilter = "all" | "lt10" | "gt10";
const METRIC_WINDOWS: MetricWindow[] = ["30d", "60d", "90d", "12m"];
const TAG_PREFIX_FILTERS: { label: string; prefix: TagPrefixFilter }[] = [
  { label: "Best Tag", prefix: "best" },
  { label: "Top Tag", prefix: "top" },
  { label: "Sale Tag", prefix: "sale" },
];
type ApprovalFilter = "all" | "approved" | "partial" | "disapproved" | "pending" | "unknown";
type ChannelStatusFilter = "all" | "tdo_only" | "tdo_wholesale" | "inventory_sync" | "issues";
type SavedPriceItem = {
  product: Product;
  retail: string;
  wholesale: string;
  faire: string;
  retailEdited: boolean;
  wholesaleEdited: boolean;
};
type SavedTagItem = { product: Product; originalTags: string[]; currentTags: string[] };
type SavedCustomLabelItem = { product: Product; label: string };
type PricePushStats = { total: number; pushed: number; failed: number };
type ShopifyPushHistoryItem = {
  id: number;
  style_number: string;
  admin_link: string;
  action_type: string;
  payload?: Record<string, any>;
  status: string;
  result_message?: string | null;
  created_at?: string | null;
  processed_at?: string | null;
};
type ShopifyPushHistoryResponse = {
  date: string;
  summary: { total: number; done: number; failed: number; pending: number };
  history: ShopifyPushHistoryItem[];
};
type BulkPushMode = "tags" | "googleLabel" | "status" | "price" | "publishChannels" | "notes" | "work" | "access" | "analytics" | "taskTracker";
type SingleEditMode = "tags" | "googleLabel" | "status" | "price" | "publishChannels" | "notes" | "work" | "access" | "analytics" | "taskTracker";
type BulkAccessRule = { can_view: boolean; can_edit: boolean };
type BulkAccessUserPrefs = {
  user_id: number;
  name: string;
  email: string;
  role: string;
  is_active: boolean;
  prefs: Record<string, Record<string, BulkAccessRule | boolean>>;
};
type BulkTagStoreSelection = "all" | "retail" | "wholesale" | "kos" | "im";
type BulkStatusGroup = "all" | "retail" | "wholesale";
type PricePushTarget = "shopify" | "faire";
type SalesChannel = { id: string; name: string };
type SalesChannelMap = Record<string, SalesChannel[]>;
type ProductColumnKey =
  | "bulkEdit"
  | "image"
  | "style"
  | "approval"
  | "vendor"
  | "totalReviews"
  | "avgRating"
  | "retail"
  | "wholesale"
  | "customLabel"
  | "semrushVolume"
  | "semrushPosition"
  | "views"
  | "sold"
  | "retailSold"
  | "returnNo"
  | "returns"
  | "conversionRate"
  | "stock"
  | "tdoChannelStatus"
  | "inventoryIssues"
  | "status"
  | "tags"
  | "notes"
  | "createdAt";
type ColumnPresetView = "all" | "analytics" | "listing" | "tag";
type ProductColumnsPreference = {
  visibleColumns?: Partial<Record<ProductColumnKey, boolean>>;
  columnOrder?: ProductColumnKey[];
};

type ExportColumnKey =
  | "style_number"
  | "vendor"
  | "product_url"
  | "tdo_price"
  | "wholesale_price"
  | "total_inventory"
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

const STORES = ["tdo", "wdo", "kos", "im"] as const;
const PUSH_STORES = ["tdo", "wdo", "kos", "im", "faire"] as const;
type PushStore = typeof PUSH_STORES[number];
const STORE_LABELS: Record<string, string> = { tdo: "TDO", wdo: "WDO", kos: "KOS", im: "IM", faire: "Faire", faire_im: "Faire IM" };
const BULK_STATUS_OPTIONS = ["active", "draft"] as const;
const FALLBACK_BULK_BEST_TAGS = [
  "BestProm", "BestFormal", "BestMOB", "BestPlus", "BestLongSleeve", "BestCocktail", "BestWedding", "BestCouture",
  "BestQuince", "BestBridesmaid", "BestShortMob", "BestHomecoming", "BestSexy", "BestSequins", "BestMermaid", "BestCorset",
];
const FALLBACK_BULK_TOP_TAGS = [
  "TopProm", "TopFormal", "TopMOB", "TopPlus", "TopLongSleeve", "TopCocktail", "TopWedding", "TopCouture",
  "TopQuince", "TopBridesmaid", "TopShortMOB", "TopHomecoming", "TopSexy", "TopSequins", "TopMermaid", "TopCorset",
];
const FALLBACK_BULK_PIN_TAGS = ["PinProm", "PinFormal", "PinMOB", "PinPlus"];
const FALLBACK_BULK_NO_TAGS = ["NoProm", "NoFormal"];
const BULK_CURATED_TAG_PREFIXES = ["best", "top", "pin", "no"];
const BULK_TAG_SHEET_ID = "1Nv3W7ZqVC-EfL5A7UmbKT6yV3Kwfg1gGNnAwmkMiFOg";
const BULK_TAG_SHEET_GID = "1189404911";
type BulkCuratedTags = { best: string[]; top: string[]; pin: string[]; no: string[] };
const DEFAULT_BULK_CURATED_TAGS: BulkCuratedTags = {
  best: FALLBACK_BULK_BEST_TAGS,
  top: FALLBACK_BULK_TOP_TAGS,
  pin: FALLBACK_BULK_PIN_TAGS,
  no: FALLBACK_BULK_NO_TAGS,
};

const parseCsvRows = (csv: string): string[][] => {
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

const cleanSheetTags = (values: string[]) =>
  Array.from(
    new Set(
      values
        .flatMap((value) => value.split(/\s+/))
        .map((value) => value.trim())
        .filter(Boolean)
    )
  );
const readSingleColumnRows = (rows: string[][]) => cleanSheetTags(rows.map(row => row[0] || ""));
const fetchSheetRangeTags = async (range: string) => {
  const url = `https://docs.google.com/spreadsheets/d/${BULK_TAG_SHEET_ID}/gviz/tq?tqx=out:csv&gid=${BULK_TAG_SHEET_GID}&range=${encodeURIComponent(range)}`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`Sheet request failed for ${range}: ${response.status}`);
  return readSingleColumnRows(parseCsvRows(await response.text()));
};
const PAGE_SIZE = 50;
const PRODUCT_COLUMNS_PREF_KEY = "products.columns";
const DEFAULT_VENDOR = "Master Products";
const HIDDEN_VENDOR_FILTERS = new Set(["the dress outlet", "kos couture", "the dress outlet bridal"]);
const PRODUCT_COLUMNS: { key: ProductColumnKey; label: string }[] = [
  { key: "bulkEdit", label: "Edit" },
  { key: "image", label: "Image" },
  { key: "style", label: "Style" },
  { key: "approval", label: "Approval" },
  { key: "vendor", label: "Vendor" },
  { key: "retail", label: "Retail" },
  { key: "wholesale", label: "Wholesale" },
  { key: "customLabel", label: "google_shopping_label_0" },
  { key: "semrushVolume", label: "Volume" },
  { key: "semrushPosition", label: "Position" },
  { key: "views", label: "Views" },
  { key: "sold", label: "Sold" },
  { key: "retailSold", label: "Retail Sold" },
  { key: "returnNo", label: "Return No" },
  { key: "returns", label: "Return" },
  { key: "conversionRate", label: "Conversion Rate" },
  { key: "stock", label: "Stock" },
  { key: "totalReviews", label: "Total Reviews" },
  { key: "avgRating", label: "Avg Rating" },
  { key: "tdoChannelStatus", label: "TDO Status" },
  { key: "inventoryIssues", label: "Inventory Issues" },
  { key: "status", label: "Status" },
  { key: "tags", label: "Tags" },
  { key: "notes", label: "Notes" },
  { key: "createdAt", label: "Created At" },
];
const PRODUCT_COLUMN_SOURCE: Record<ProductColumnKey, string> = {
  bulkEdit: "UI",
  image: "Shopify / data.db",
  style: "data.db",
  approval: "GMC",
  vendor: "data.db",
  retail: "Shopify / data.db",
  wholesale: "Shopify / data.db",
  customLabel: "Shopify metafields / data.db",
  semrushVolume: "Semrush CSV",
  semrushPosition: "Semrush CSV",
  views: "GA4",
  sold: "Shopify",
  retailSold: "data.db",
  returnNo: "data.db",
  returns: "Redo - returns / sold * 100",
  conversionRate: "GA4 + Shopify - sold / views * 100",
  stock: "Shopify",
  totalReviews: "Reviews DB",
  avgRating: "Reviews DB",
  tdoChannelStatus: "Shopify",
  inventoryIssues: "Shopify / data.db",
  status: "Shopify / Faire",
  tags: "Shopify / data.db",
  notes: "app.db",
  createdAt: "data.db",
};
const PRODUCT_COLUMN_SYNC_GROUP: Record<ProductColumnKey, "db" | "shopify" | "ga4" | "redo" | "gmc" | "semrush" | "reviews" | "faire" | "ui"> = {
  bulkEdit: "ui",
  image: "shopify",
  style: "db",
  approval: "gmc",
  vendor: "db",
  retail: "shopify",
  wholesale: "shopify",
  customLabel: "shopify",
  semrushVolume: "semrush",
  semrushPosition: "semrush",
  views: "ga4",
  sold: "shopify",
  retailSold: "db",
  returnNo: "db",
  returns: "redo",
  conversionRate: "ga4",
  stock: "shopify",
  totalReviews: "reviews",
  avgRating: "reviews",
  tdoChannelStatus: "shopify",
  inventoryIssues: "shopify",
  status: "shopify",
  tags: "shopify",
  notes: "db",
  createdAt: "db",
};
const DEFAULT_PRODUCT_COLUMN_ORDER = PRODUCT_COLUMNS.map(col => col.key);
// Header label pill - matches the Analytics/Listing preset chip look
const TH_PILL = "inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-100/85";
// Frozen-column edges. The leading solid shadow paints over the sub-pixel seam
// between adjacent sticky cells so scrolled rows can't show through while sliding.
const STICKY_SEAM = "-4px 0 0 0 rgb(var(--bg2))";
const STICKY_EDGE = "-4px 0 0 0 rgb(var(--bg2)), 6px 0 8px -6px rgba(0,0,0,0.30)";

function placeTdoStatusAfterStock(order: ProductColumnKey[]): ProductColumnKey[] {
  const anchoredKeys: ProductColumnKey[] = ["totalReviews", "avgRating", "tdoChannelStatus"];
  const withoutAnchored = order.filter(key => !anchoredKeys.includes(key));
  const stockIndex = withoutAnchored.indexOf("stock");
  if (stockIndex === -1) return [...withoutAnchored, ...anchoredKeys];
  return [
    ...withoutAnchored.slice(0, stockIndex + 1),
    ...anchoredKeys,
    ...withoutAnchored.slice(stockIndex + 1),
  ];
}

const DEFAULT_PRODUCT_COLUMNS = PRODUCT_COLUMNS.reduce((acc, col) => {
  acc[col.key] = col.key !== "returns";
  return acc;
}, {} as Record<ProductColumnKey, boolean>);
const TAG_FILTER_COLUMN_KEYS = new Set<ProductColumnKey>(["bulkEdit", "image", "style", "vendor", "tags"]);
const ANALYTICS_METRIC_COLUMN_KEYS: ProductColumnKey[] = [
  "semrushVolume",
  "semrushPosition",
  "views",
  "sold",
  "retailSold",
  "returnNo",
  "returns",
  "conversionRate",
  "stock",
  "totalReviews",
  "avgRating",
];
const ANALYTICS_PRESET_COLUMN_KEYS: ProductColumnKey[] = ["bulkEdit", "image", "style", ...ANALYTICS_METRIC_COLUMN_KEYS];
const LISTING_PRESET_COLUMN_KEYS: ProductColumnKey[] = [
  "bulkEdit",
  "image",
  "style",
  "vendor",
  ...PRODUCT_COLUMNS
    .map(col => col.key)
    .filter(key => !["bulkEdit", "image", "style", "vendor"].includes(key) && !ANALYTICS_METRIC_COLUMN_KEYS.includes(key)),
];
function normalizeProductColumnOrder(order: ProductColumnKey[]): ProductColumnKey[] {
  const known = new Set(DEFAULT_PRODUCT_COLUMN_ORDER);
  const savedOrder = Array.isArray(order) ? order.filter((key): key is ProductColumnKey => known.has(key)) : [];
  const mergedOrder = [...savedOrder, ...DEFAULT_PRODUCT_COLUMN_ORDER.filter(key => !savedOrder.includes(key))];
  const withSalesColumnsAnchored = (() => {
    const anchoredSales: ProductColumnKey[] = ["retailSold", "returnNo"];
    const withoutAnchoredSales = mergedOrder.filter(key => !anchoredSales.includes(key));
    const soldIndex = withoutAnchoredSales.indexOf("sold");
    if (soldIndex === -1) return [...withoutAnchoredSales, ...anchoredSales];
    return [
      ...withoutAnchoredSales.slice(0, soldIndex + 1),
      ...anchoredSales,
      ...withoutAnchoredSales.slice(soldIndex + 1),
    ];
  })();
  const withoutSemrush = withSalesColumnsAnchored.filter(key => key !== "semrushVolume" && key !== "semrushPosition");
  const viewsIndex = withoutSemrush.indexOf("views");
  const insertAt = viewsIndex >= 0 ? viewsIndex : withoutSemrush.length;
  return [
    ...withoutSemrush.slice(0, insertAt),
    "semrushVolume",
    "semrushPosition",
    ...withoutSemrush.slice(insertAt),
  ];
}
const EXPORT_COLUMNS: { key: ExportColumnKey; label: string; getValue: (p: Product) => unknown }[] = [
  { key: "style_number", label: "Style #", getValue: p => p.style_number },
  { key: "vendor", label: "Vendor", getValue: p => p.vendor },
  { key: "product_url", label: "Product URL", getValue: p => p.product_url },
  { key: "tdo_price", label: "Retail", getValue: p => p.tdo_price },
  { key: "wholesale_price", label: "Wholesale", getValue: p => getWholesalePriceValue(p) },
  { key: "total_inventory", label: "Stock", getValue: p => p.total_inventory },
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
const DEFAULT_EXPORT_COLUMNS = EXPORT_COLUMNS.reduce((acc, col) => {
  acc[col.key] = ["style_number", "vendor", "tdo_price", "wholesale_price", "total_inventory", "tdo_status", "wdo_status", "kos_status", "im_status", "faire_status"].includes(col.key);
  return acc;
}, {} as Record<ExportColumnKey, boolean>);

function windowDays(w: ViewWindow): number {
  return w === "30d" ? 30 : w === "60d" ? 60 : w === "90d" ? 90 : 365;
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeDailyPageviews(rows: any[], days: number): any[] {
  const byDate = new Map<string, any>();
  rows.forEach(row => {
    if (row?.date) byDate.set(String(row.date), row);
  });

  const today = new Date();
  const normalized: any[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - i);
    const key = formatLocalDate(date);
    normalized.push(byDate.get(key) || { date: key, pageviews: 0 });
  }
  return normalized;
}

function normalizeDailySold(rows: any[], days: number): any[] {
  const byDate = new Map<string, any>();
  rows.forEach(row => {
    if (row?.date) byDate.set(String(row.date), row);
  });

  const today = new Date();
  const normalized: any[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - i);
    const key = formatLocalDate(date);
    normalized.push(byDate.get(key) || { date: key, sold: 0 });
  }
  return normalized;
}
function normalizeDailyReturns(rows: any[], days: number, expectedTotal?: number | null): any[] {
  const byDate = new Map<string, any>();
  rows.forEach(row => {
    if (row?.date) byDate.set(String(row.date), row);
  });

  const today = new Date();
  const normalized: any[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - i);
    const key = formatLocalDate(date);
    normalized.push(byDate.get(key) || { date: key, returns: 0 });
  }
  if (expectedTotal !== null && expectedTotal !== undefined && normalized.length > 0) {
    const currentTotal = normalized.reduce((sum, row) => sum + Number(row?.returns || 0), 0);
    const diff = Number(expectedTotal) - currentTotal;
    if (Number.isFinite(diff) && diff !== 0) {
      const targetIndex = [...normalized].reverse().findIndex(row => Number(row?.returns || 0) > 0);
      const idx = targetIndex >= 0 ? normalized.length - 1 - targetIndex : normalized.length - 1;
      normalized[idx] = { ...normalized[idx], returns: Math.max(0, Number(normalized[idx]?.returns || 0) + diff) };
    }
  }
  return normalized;
}
function getWholesalePriceValue(p: Product): number | null {
  const values = [p.wdo_price, p.kos_price, p.im_price]
    .map(value => Number(value))
    .filter(value => Number.isFinite(value) && value > 0);
  return values.length ? Math.min(...values) : null;
}

function adminLinkForProduct(p: Product, vendorFilter: string): string | null {
  const vendor = String(vendorFilter === "all" ? p.vendor || "" : vendorFilter).toLowerCase();
  const store =
    vendor.includes("wholesale") ? "wdo" :
      vendor.includes("discount") || vendor.includes("kos") ? "kos" :
        vendor.includes("immediate") || vendor === "ia" || vendor.includes(" ia") ? "im" :
          vendor.includes("dress outlet") || vendor.includes("tdo") ? "tdo" :
            "";

  const preferred = store ? (p as any)[`${store}_admin_link`] : null;
  return preferred || p.admin_link || p.tdo_admin_link || p.wdo_admin_link || p.kos_admin_link || p.im_admin_link || null;
}

function parseTagList(value: string | null | undefined): string[] {
  const seen = new Set<string>();
  return (value || "")
    .split(",")
    .map(tag => tag.trim())
    .filter(tag => {
      if (!tag) return false;
      const key = tag.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function tagKey(tag: string): string {
  return tag.trim().toLowerCase();
}

function sameTags(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const bKeys = new Set(b.map(tagKey));
  return a.every(tag => bKeys.has(tagKey(tag)));
}

function diffTags(originalTags: string[], currentTags: string[]): { added: string[]; removed: string[] } {
  const originalKeys = new Set(originalTags.map(tagKey));
  const currentKeys = new Set(currentTags.map(tagKey));
  return {
    added: currentTags.filter(tag => !originalKeys.has(tagKey(tag))),
    removed: originalTags.filter(tag => !currentKeys.has(tagKey(tag))),
  };
}

// ── Status column logic ──────────────────────────────────
function getStatusInfo(p: Product) {
  const missing: string[] = [];
  const draft: string[] = [];
  const warnings: string[] = [];

  for (const s of STORES) {
    const pid = (p as any)[`${s}_product_id`];
    const status = ((p as any)[`${s}_status`] || "").toLowerCase();
    if (!pid || status === "none" || status === "") {
      missing.push(STORE_LABELS[s]);
    } else if (status === "draft") {
      draft.push(STORE_LABELS[s]);
    }
  }

  const faireStatus = String((p as any).faire_status || "").trim();
  const faireStoreLink = String((p as any).faire_store_link || "").trim();
  const faireStatusLower = faireStatus.toLowerCase();
  const faireIsPublished = faireStatusLower.includes("publish") && !faireStatusLower.includes("unpublish");
  if (faireStoreLink || faireIsPublished) {
    // Faire listing is reachable/active, so do not flag stale sheet status.
  } else if (!faireStatus || faireStatusLower === "none") {
    missing.push("Faire");
  } else if (faireStatusLower.includes("unpublish")) {
    warnings.push("Faire Unpublished");
  } else if (!faireStatusLower.includes("publish")) {
    warnings.push(`Faire ${faireStatus}`);
  }

  const chips: string[] = [
    ...missing.map(m => `Missing ${m}`),
    ...draft.map(d => `Draft ${d}`),
    ...warnings,
  ];
  if (missing.length === 0 && draft.length === 0 && warnings.length === 0) {
    return { dot: "bg-white/80", cls: "border-emerald-600 bg-emerald-600 text-white", textCls: "text-emerald-400", label: "Synced", chips: [] as string[] };
  }
  if (missing.length === 0) {
    const parts = [
      draft.length ? `Draft on ${draft.join(", ")}` : "",
      ...warnings,
    ].filter(Boolean);
    return { dot: "bg-white/80", cls: "border-amber-600 bg-amber-600 text-white", textCls: "text-amber-400", label: parts.join(", "), chips };
  }
  const parts = [
    `Missing on ${missing.join(", ")}`,
    draft.length ? `Draft on ${draft.join(", ")}` : "",
    ...warnings,
  ].filter(Boolean);
  return { dot: "bg-white/80", cls: "border-red-600 bg-red-600 text-white", textCls: "text-red-400", label: parts.join(", "), chips };
}

function getTdoChannelStatusInfo(p: Product) {
  const tdoStatus = String((p as any).tdo_status || "").trim().toLowerCase();
  const tdoProductId = String((p as any).tdo_product_id || "").trim();

  if (tdoStatus === "active") {
    return {
      dot: "bg-emerald-400",
      cls: "border-emerald-600 bg-emerald-600 text-white",
      label: "Active",
    };
  }

  if (tdoStatus === "draft") {
    return {
      dot: "bg-amber-400",
      cls: "border-amber-600 bg-amber-600 text-white",
      label: "Draft",
    };
  }

  if (!tdoProductId || !tdoStatus || tdoStatus === "none") {
    return {
      dot: "bg-red-400",
      cls: "border-red-500/30 bg-red-500/10 text-red-300",
      label: "Missing",
    };
  }

  return {
    dot: "bg-dark-text3",
    cls: "border-dark-border bg-dark-bg3 text-dark-text3",
    label: tdoStatus,
  };
}
function getInventoryIssueInfo(p: Product) {
  const items = STORES.map((store) => ({
    store,
    label: STORE_LABELS[store],
    value: (p as any)[`${store}_inventory`] as number | null | undefined,
  }));
  const present = items.filter(item => typeof item.value === "number" && Number.isFinite(item.value));
  const missing = items.filter(item => typeof item.value !== "number" || !Number.isFinite(item.value));
  const details = items.map(item => `${item.label}: ${typeof item.value === "number" && Number.isFinite(item.value) ? item.value : "missing"}`).join(" | ");

  if (present.length === STORES.length) {
    const first = present[0]?.value ?? 0;
    const equal = present.every(item => item.value === first);
    if (equal) {
      return {
        label: "Synced",
        chips: [] as string[],
        title: `All 4 stores have equal inventory. ${details}`,
        cls: "border-emerald-600 bg-emerald-600 text-white",
      };
    }
    const tdoItem = items.find(item => item.store === "tdo");
    const baseline = typeof tdoItem?.value === "number" && Number.isFinite(tdoItem.value)
      ? tdoItem.value
      : first;
    const mismatchStores = items
      .filter(item => typeof item.value === "number" && Number.isFinite(item.value) && item.value !== baseline)
      .map(item => item.label);
    return {
      label: `${mismatchStores.length ? mismatchStores.join(", ") : "Inventory"} mismatch`,
      chips: mismatchStores.length ? mismatchStores.map(s => `${s} mismatch`) : ["Inventory mismatch"],
      title: `Inventory is not equal across stores. ${details}`,
      cls: "border-red-600 bg-red-600 text-white",
    };
  }

  if (present.length > 0) {
    return {
      label: `Missing ${missing.map(item => item.label).join(", ")}`,
      chips: missing.map(item => `Missing ${item.label}`),
      title: `Some store inventory data is missing. ${details}`,
      cls: "border-amber-600 bg-amber-600 text-white",
    };
  }

  return {
    label: "No inventory data",
    chips: [] as string[],
    title: `No cached Shopify inventory found. ${details}`,
    cls: "border-dark-accent bg-dark-accent text-white",
  };
}
function getGmcApprovalInfo(p: Product) {
  const approved = Number(p.gmc_shopping_approved_count || 0);
  const disapproved = Number(p.gmc_shopping_disapproved_count || 0);
  const pending = Number(p.gmc_shopping_pending_count || 0);
  const unknown = Number(p.gmc_shopping_unknown_count || 0);
  const localDisapproved = Number(p.gmc_local_disapproved_count || 0);
  const status = (p.gmc_approval_status || "unknown").toLowerCase();
  const hasGmcRows = Number(p.gmc_status_rows || 0) > 0;
  const title = [
    hasGmcRows ? "" : "No matching product was found in the latest GMC raw status report.",
    `Shopping online: ${approved} approved, ${disapproved} disapproved, ${pending} pending, ${unknown} unknown`,
    localDisapproved ? `Local disapproved rows: ${localDisapproved}` : "",
  ].filter(Boolean).join("\n");

  if (status === "approved") {
    return { label: "Approved", cls: "border-emerald-600 bg-emerald-600 !text-white dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:!text-emerald-300", title };
  }
  if (status === "partial") {
    return { label: "Partial", cls: "border-amber-600 bg-amber-600 !text-white", title };
  }
  if (status === "disapproved") {
    return { label: "Disapproved", cls: "border-red-600 bg-red-600 !text-white dark:border-red-500/30 dark:bg-red-500/10 dark:!text-red-300", title };
  }
  if (status === "pending") {
    return { label: "Pending", cls: "border-sky-600 bg-sky-600 !text-white dark:border-sky-500/30 dark:bg-sky-500/10 dark:!text-sky-300", title };
  }
  return { label: hasGmcRows ? "Unknown" : "No GMC Data", cls: "border-dark-accent bg-dark-accent !text-white", title };
}

function mergeGmcSummary(product: Product, gmcSummary: Record<string, any>): Product {
  const productId = (product as any).tdo_product_id;
  const key = productId == null ? "" : String(productId);
  return key && gmcSummary[key] ? { ...product, ...gmcSummary[key] } : product;
}

function buildGmcTaskDescription(p: Product): string {
  const approvalInfo = getGmcApprovalInfo(p);
  const topReasons = (p.gmc_top_issues || []).slice(0, 6);
  const issueCodes = (p.gmc_top_codes || []).slice(0, 6);
  const lines: Array<string | null> = [
    `GMC approval issue for style ${p.style_number}`,
    "",
    "Product details:",
    `- Style: ${p.style_number}`,
    `- Vendor: ${p.vendor || "-"}`,
    `- GMC Status: ${approvalInfo.label}`,
    `- Retail Price: ${p.tdo_price != null ? `$${Number(p.tdo_price).toFixed(2)}` : "-"}`,
    p.product_url ? `- Product URL: ${p.product_url}` : null,
    "",
    "Shopping online counts:",
    `- Approved: ${p.gmc_shopping_approved_count || 0}`,
    `- Disapproved: ${p.gmc_shopping_disapproved_count || 0}`,
    `- Pending: ${p.gmc_shopping_pending_count || 0}`,
    `- Unknown: ${p.gmc_shopping_unknown_count || 0}`,
    `- Local inventory disapproved rows: ${p.gmc_local_disapproved_count || 0}`,
    "",
    "Top reasons:",
    ...(topReasons.length
      ? topReasons.map(issue => `- ${issue.description}: ${issue.count}`)
      : ["- No item-level reason found in the latest GMC report."]),
    "",
    "Issue codes:",
    ...(issueCodes.length
      ? issueCodes.map(code => `- ${code.code}: ${code.count}`)
      : ["- No issue codes found in the latest GMC report."]),
    "",
    "Task:",
    "- Review the product in Shopify/GMC and fix the listed approval issues.",
    "- Update the task with what was changed or why it cannot be fixed.",
  ];

  return lines.filter((line): line is string => line !== null).join("\n");
}

function getPriceNote(p: Product): string | null {
  const tdo = Number(p.tdo_price);
  if (!Number.isFinite(tdo) || tdo <= 0) return null;

  const blockingStores = (["wdo", "kos", "im"] as const)
    .map((store) => {
      const price = Number((p as any)[`${store}_price`]);
      return Number.isFinite(price) && price >= tdo
        ? `${STORE_LABELS[store]} $${price.toFixed(2)}`
        : null;
    })
    .filter(Boolean) as string[];

  if (blockingStores.length === 0) return null;
  return `TDO not highest: ${blockingStores.join(", ")}`;
}

interface PriceInputWithModifiersProps {
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  heightClass?: string;
  widthClass?: string;
  theme: "indigo" | "emerald";
  pctMod: string;
  setPctMod: (val: string) => void;
  addMod: string;
  setAddMod: (val: string) => void;
  onApplyPct: () => void;
  onApplyAdd: () => void;
  disabled?: boolean;
}

const PriceInputWithModifiers: React.FC<PriceInputWithModifiersProps> = ({
  value,
  onChange,
  placeholder,
  heightClass = "h-9",
  widthClass = "w-full",
  theme,
  pctMod,
  setPctMod,
  addMod,
  setAddMod,
  onApplyPct,
  onApplyAdd,
  disabled
}) => {
  const themeColors = theme === "indigo" ? {
    text: "text-indigo-300",
    bg: "bg-indigo-500/10",
    border: "border-indigo-500/20",
    hoverBg: "hover:bg-indigo-500/25",
    focusBorder: "focus-within:border-indigo-500/50"
  } : {
    text: "text-emerald-300",
    bg: "bg-emerald-500/10",
    border: "border-emerald-500/20",
    hoverBg: "hover:bg-emerald-500/25",
    focusBorder: "focus-within:border-emerald-500/50"
  };

  return (
    <div className={`flex ${heightClass} ${widthClass} items-center rounded-lg border border-dark-border2 bg-dark-bg3 ${themeColors.focusBorder} transition-colors overflow-hidden ${disabled ? "pointer-events-none" : ""}`}>
      <input
        type="number"
        min="0"
        step="0.01"
        value={value}
        readOnly={disabled}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-xs text-dark-text outline-none focus:ring-0 focus:outline-none"
      />
      <div className="flex h-full items-center gap-1 border-l border-dark-border/40 bg-dark-bg2/40 px-1.5 shrink-0 select-none">
        <div className="flex items-center gap-0.5">
          <input
            type="text"
            value={pctMod}
            readOnly={disabled}
            onChange={e => {
              const val = e.target.value.replace(/[^0-9.-]/g, "");
              setPctMod(val);
            }}
            className={`w-6 bg-transparent text-center text-[10px] font-bold ${themeColors.text} outline-none focus:underline`}
            title="Percentage modifier"
          />
          <button
            type="button"
            onClick={onApplyPct}
            disabled={disabled}
            className={`rounded ${themeColors.bg} border ${themeColors.border} px-1 py-0.5 text-[9px] font-bold ${themeColors.text} ${themeColors.hoverBg}`}
            title="Apply percentage"
          >
            %
          </button>
        </div>

        <div className="h-4 w-px bg-dark-border/40" />

        <div className="flex items-center gap-0.5">
          <span className="text-[9px] font-semibold text-dark-text3">+</span>
          <input
            type="text"
            value={addMod}
            readOnly={disabled}
            onChange={e => {
              const val = e.target.value.replace(/[^0-9.-]/g, "");
              setAddMod(val);
            }}
            className={`w-6 bg-transparent text-center text-[10px] font-bold ${themeColors.text} outline-none focus:underline`}
            title="Flat modifier"
          />
          <button
            type="button"
            onClick={onApplyAdd}
            disabled={disabled}
            className={`rounded ${themeColors.bg} border ${themeColors.border} px-1 py-0.5 text-[9px] font-bold ${themeColors.text} ${themeColors.hoverBg}`}
            title="Apply flat amount"
          >
            +
          </button>
        </div>
      </div>
    </div>
  );
};

interface TagPrefixSelectorColumnProps {
  title: string;
  themeColor: "indigo" | "emerald" | "fuchsia" | "cyan";
  prefix: string | null;
  allTags: string[];
  exactTags?: string[];
  selectedTags: string[];
  removeTags?: string[];
  removableTags?: string[];
  onToggleRemoveTag?: (tag: string) => void;
  onToggleTag: (tag: string) => void;
  onToggleAll: (selectAll: boolean) => void;
  customInput?: React.ReactNode;
  disabled?: boolean;
}

const TagPrefixSelectorColumn: React.FC<TagPrefixSelectorColumnProps> = ({
  title,
  themeColor,
  prefix,
  allTags,
  exactTags,
  selectedTags,
  removeTags = [],
  removableTags = [],
  onToggleRemoveTag,
  onToggleTag,
  onToggleAll,
  customInput,
  disabled
}) => {
  const exactTagKeys = useMemo(() => new Set((exactTags || []).map(tagKey)), [exactTags]);
  const filteredOptions = useMemo(() => {
    if (exactTags) return exactTags;
    if (prefix) {
      return allTags.filter(t => t.toLowerCase().startsWith(prefix.toLowerCase()));
    }
    return allTags.filter(t => !BULK_CURATED_TAG_PREFIXES.some(item => t.toLowerCase().startsWith(item)));
  }, [allTags, exactTags, prefix]);

  const selectedInThisCategory = useMemo(() => {
    if (exactTags) return selectedTags.filter(t => exactTagKeys.has(tagKey(t)));
    if (prefix) {
      return selectedTags.filter(t => t.toLowerCase().startsWith(prefix.toLowerCase()));
    }
    return selectedTags.filter(t => !BULK_CURATED_TAG_PREFIXES.some(item => t.toLowerCase().startsWith(item)));
  }, [exactTagKeys, exactTags, selectedTags, prefix]);

  const colorThemes = {
    indigo: {
      text: "text-indigo-300",
      accent: "text-indigo-500 focus:ring-indigo-500/30",
      border: "border-indigo-500/20 hover:border-indigo-500/40",
      bg: "bg-indigo-500/5",
    },
    emerald: {
      text: "text-emerald-300",
      accent: "text-emerald-500 focus:ring-emerald-500/30",
      border: "border-emerald-500/20 hover:border-emerald-500/40",
      bg: "bg-emerald-500/5",
    },
    fuchsia: {
      text: "text-fuchsia-300",
      accent: "text-fuchsia-500 focus:ring-fuchsia-500/30",
      border: "border-fuchsia-500/20 hover:border-fuchsia-500/40",
      bg: "bg-fuchsia-500/5",
    },
    cyan: {
      text: "text-cyan-300",
      accent: "text-cyan-500 focus:ring-cyan-500/30",
      border: "border-cyan-500/20 hover:border-cyan-500/40",
      bg: "bg-cyan-500/5",
    }
  };

  const theme = colorThemes[themeColor];

  const allShownOptions = useMemo(() => {
    const list = [...filteredOptions];
    selectedInThisCategory.forEach(tag => {
      if (!list.some(item => tagKey(item) === tagKey(tag))) {
        list.push(tag);
      }
    });
    return list;
  }, [filteredOptions, selectedInThisCategory]);

  const isAllSelected = allShownOptions.length > 0 && selectedInThisCategory.length === allShownOptions.length;

  return (
    <div className={`flex flex-col rounded-md border border-dark-border bg-dark-bg px-3 py-3 ${disabled ? "pointer-events-none" : ""}`}>
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-dark-border/40 pb-1.5 shrink-0">
        <div className={`text-xs font-bold ${theme.text}`}>{title}</div>
        {allShownOptions.length > 0 && (
          <button
            type="button"
            onClick={() => onToggleAll(!isAllSelected)}
            className="rounded border border-dark-border px-1.5 py-0.5 text-[9px] font-semibold text-dark-text3 hover:text-dark-text2 hover:border-dark-border2 transition-colors"
          >
            {isAllSelected ? "Clear" : "All"}
          </button>
        )}
      </div>

      <div className="max-h-[580px] overflow-y-auto space-y-1.5 pr-1 custom-scrollbar">
        {allShownOptions.length === 0 ? (
          <div className="text-[10px] italic text-dark-text3 p-1">No tags available</div>
        ) : (
          allShownOptions.map(option => {
            const optionKey = tagKey(option);
            const isSelected = selectedTags.some(tag => tagKey(tag) === optionKey);
            const isMarkedForRemoval = removeTags.some(tag => tagKey(tag) === optionKey);
            const canMarkForRemoval = isSelected && Boolean(onToggleRemoveTag);
            return (
              <label
                key={option}
                className={`grid min-h-9 cursor-pointer grid-cols-[auto_minmax(0,1fr)_1.75rem] items-center gap-2 rounded border ${isMarkedForRemoval ? "border-red-500/50 bg-red-500/10" : theme.border} bg-dark-bg2 px-2 py-1.5 text-[11px] text-dark-text2 transition-colors ${isSelected ? theme.bg : ""}`}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => onToggleTag(option)}
                  className={`h-3.5 w-3.5 rounded bg-dark-bg3 border-dark-border ${theme.accent} focus:ring-0 focus:ring-offset-0`}
                />
                <span className={`min-w-0 leading-4 break-words ${isMarkedForRemoval ? "text-red-200 line-through decoration-red-300/70" : ""}`}>{option}</span>
                {canMarkForRemoval && (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onToggleRemoveTag?.(option);
                    }}
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded border text-[10px] font-bold transition-colors ${isMarkedForRemoval ? "border-red-400/60 bg-red-600 text-white" : "border-red-500/40 bg-red-500/15 text-red-200 hover:bg-red-500/25"}`}
                    title={isMarkedForRemoval ? "Cancel remove" : "Mark this tag to remove"}
                  >
                    {isMarkedForRemoval ? <Check size={12} /> : <X size={12} />}
                  </button>
                )}
              </label>
            );
          })
        )}
      </div>

      {customInput && <div className="mt-2 pt-2 border-t border-dark-border/45 shrink-0">{customInput}</div>}
    </div>
  );
};

export default function ProductsPage({ auth }: Props) {
  // ── Shared state ───────────────────────
  const [stats, setStats] = useState<ProductStats | null>(null);
  const [topPerformers, setTopPerformers] = useState<Product[]>([]);
  const [highReturns, setHighReturns] = useState<Product[]>([]);
  const [skuData, setSkuData] = useState<SkuAnalysis | null>(null);
  const [vendors, setVendors] = useState<{ vendor: string; count: number }[]>([]);
  const [requestedTab, setTab] = useState<ProdTab>("all");
  const tab = isDashboardTabOn([], "products", requestedTab) ? requestedTab : "all";

  const tabs = useMemo(() => {
    const list: ProdTab[] = ["all"];
    if (auth.canSubViewProductsIssues?.("products") ?? true) list.push("issues");
    list.push("connectionSheet", "connection");
    return list.filter(key => isDashboardTabOn([], "products", key));
  }, [auth]);

  useEffect(() => {
    if (!tabs.includes(tab)) {
      setTab("all");
    }
  }, [tabs, tab]);
  const [connectionSheetMode, setConnectionSheetMode] = useState<"all" | "issues">("all");
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drawerStyle, setDrawerStyle] = useState<string | null>(null);
  const [singleEditStyle, setSingleEditStyle] = useState<string | null>(null);
  const [singleEditMode, setSingleEditMode] = useState<SingleEditMode>("tags");
  const [searchParams, setSearchParams] = useSearchParams();
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" | "info" | "warning"; title?: string } | null>(null);
  const [gmcApprovalProduct, setGmcApprovalProduct] = useState<Product | null>(null);
  const [assignTaskProduct, setAssignTaskProduct] = useState<Product | null>(null);

  const triggerToast = (message: string, type: "success" | "error" | "info" | "warning" = "success", title?: string) => {
    const nextMessage = withPushFailureRetryHint(message, type, title);
    setToast({ message: nextMessage, type, title });
    const duration = type === "error" ? 8000 : 4000;
    setTimeout(() => {
      setToast(current => current?.message === nextMessage ? null : current);
    }, duration);
  };

  useEffect(() => {
    const styleParam = searchParams.get("style");
    if (styleParam) {
      setDrawerStyle(styleParam);
    }
  }, [searchParams]);

  const [lastLoaded, setLastLoaded] = useState<Date | null>(null);
  const hasSetDefaultVendor = useRef(false);

  // ── All-tab specific state ─────────────
  const [products, setProducts] = useState<Product[]>([]);
  const [productNotes, setProductNotes] = useState<Record<string, string>>({});
  const [editingNoteStyle, setEditingNoteStyle] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingNoteStyle, setSavingNoteStyle] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useUserPreferenceState("products.searchInput", "");
  const [search, setSearch] = useUserPreferenceState("products.search", "");
  const [vendorFilter, setVendorFilter] = useUserPreferenceState("products.vendor", "all");
  const [approvalFilter, setApprovalFilter] = useUserPreferenceState<ApprovalFilter>("products.approval", "all");
  const [inventoryFilter, setInventoryFilter] = useUserPreferenceState<InventoryFilter>("products.inventory", "all");
  const [channelStatusFilter, setChannelStatusFilter] = useUserPreferenceState<ChannelStatusFilter>("products.channelStatus", "all");
  const [dateFrom, setDateFrom] = useUserPreferenceState("products.dateFrom", "");
  const [dateTo, setDateTo] = useUserPreferenceState("products.dateTo", "");
  const [datePreset, setDatePreset] = useUserPreferenceState<null | "24h" | "7d" | "30d" | "60d" | "90d" | "mtd" | "ytd" | "custom">("products.datePreset", null);
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
  const [includeTags, setIncludeTags] = useUserPreferenceState<string[]>("products.tags", []);
  const [tagPrefixFilter, setTagPrefixFilter] = useUserPreferenceState<TagPrefixFilter | null>("products.tagPrefix", null);
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [tagAddOpen, setTagAddOpen] = useState(false);
  const [tagFilterDraft, setTagFilterDraft] = useState("");
  const [tagMenuSearch, setTagMenuSearch] = useState("");
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [columnTagPresetOpen, setColumnTagPresetOpen] = useState(false);
  const [columnPresetView, setColumnPresetView] = useState<ColumnPresetView>("all");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportVendor, setExportVendor] = useState("all");
  const visibleVendors = useMemo(
    () => vendors.filter(v => !HIDDEN_VENDOR_FILTERS.has(v.vendor.trim().toLowerCase())),
    [vendors]
  );
  const [exportColumns, setExportColumns] = useState<Record<ExportColumnKey, boolean>>(DEFAULT_EXPORT_COLUMNS);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<Record<ProductColumnKey, boolean>>(() => {
    try {
      const saved = localStorage.getItem("products.visibleColumns");
      let parsed = saved ? JSON.parse(saved) : null;
      const migrated = localStorage.getItem("products.visibleColumns.migrated_local_v1");
      if (parsed && !migrated) {
        parsed.returns = false;
        localStorage.setItem("products.visibleColumns.migrated_local_v1", "true");
      }
      return parsed ? { ...DEFAULT_PRODUCT_COLUMNS, ...parsed } : DEFAULT_PRODUCT_COLUMNS;
    } catch {
      return DEFAULT_PRODUCT_COLUMNS;
    }
  });
  const [columnOrder, setColumnOrder] = useState<ProductColumnKey[]>(() => {
    try {
      const saved = localStorage.getItem("products.columnOrder");
      const parsed = saved ? JSON.parse(saved) : [];
      const known = new Set(DEFAULT_PRODUCT_COLUMN_ORDER);
      return normalizeProductColumnOrder(Array.isArray(parsed) ? parsed : []);
    } catch {
      return DEFAULT_PRODUCT_COLUMN_ORDER;
    }
  });
  const [draggedColumn, setDraggedColumn] = useState<ProductColumnKey | null>(null);
  const [columnPrefsLoaded, setColumnPrefsLoaded] = useState(false);
  const prevVisibleColumnsRef = useRef<Record<ProductColumnKey, boolean> | null>(null);
  const prevColumnOrderRef = useRef<ProductColumnKey[] | null>(null);
  const columnPrefsSaveTimer = useRef<number | null>(null);
  const productTableRef = useRef<HTMLTableElement | null>(null);
  const productTableScrollRef = useRef<HTMLDivElement | null>(null);
  const [metricWindow, setMetricWindow] = useUserPreferenceState<MetricWindow>("products.metricWindow", "30d");

  const [enlargedImg, setEnlargedImg] = useState<string | null>(null);
  const [hoverPreview, setHoverPreview] = useState<{ url: string; style: string; left: number; top: number } | null>(null);

  function restoreProductTableScroll() {
    const scroller = productTableScrollRef.current;
    if (!scroller) return;
    const scrollTop = scroller.scrollTop;
    const scrollLeft = scroller.scrollLeft;
    requestAnimationFrame(() => {
      scroller.scrollTop = scrollTop;
      scroller.scrollLeft = scrollLeft;
    });
  }

  useEffect(() => {
    if (!hoverPreview) return;
    const closePreview = () => setHoverPreview(null);
    const handlePointerMove = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-product-image-preview-trigger]")) closePreview();
    };
    window.addEventListener("scroll", closePreview, true);
    window.addEventListener("blur", closePreview);
    document.addEventListener("pointermove", handlePointerMove, true);
    return () => {
      window.removeEventListener("scroll", closePreview, true);
      window.removeEventListener("blur", closePreview);
      document.removeEventListener("pointermove", handlePointerMove, true);
    };
  }, [hoverPreview]);
  const [inventoryKpiProduct, setInventoryKpiProduct] = useState<Product | null>(null);
  const [productsLoading, setProductsLoading] = useState(true);
  const [liveInventoryLoading, setLiveInventoryLoading] = useState(false);
  const [liveGoogleLabelLoading, setLiveGoogleLabelLoading] = useState(false);
  const [showPushHistory, setShowPushHistory] = useState(false);
  const [pushHistoryLoading, setPushHistoryLoading] = useState(false);
  const [pushHistory, setPushHistory] = useState<ShopifyPushHistoryResponse | null>(null);
  const [pushHistoryError, setPushHistoryError] = useState("");
  const [sortKey, setSortKey] = useUserPreferenceState("products.sortKey", "date_created");
  const [sortDir, setSortDir] = useUserPreferenceState<"asc" | "desc">("products.sortDir", "desc");
  const [pricePlannerProduct, setPricePlannerProduct] = useState<Product | null>(null);
  const [plannedPrices, setPlannedPrices] = useState<Record<PushStore, string>>({
    tdo: "",
    wdo: "",
    kos: "",
    im: "",
    faire: "",
  });
  const [plannerExactPrices, setPlannerExactPrices] = useState<Record<PushStore, number | null>>({
    tdo: null,
    wdo: null,
    kos: null,
    im: null,
    faire: null,
  });
  const [plannerMsg, setPlannerMsg] = useState("");
  const [pushingPriceStore, setPushingPriceStore] = useState<PushStore | null>(null);
  const [pendingPush, setPendingPush] = useState<{
    label: string;
    stores: PushStore[];
    prices: Partial<Record<PushStore, string>>;
  } | null>(null);
  const [rowPriceDrafts, setRowPriceDrafts] = useState<Record<string, { retail: string; wholesale: string }>>({});
  const [pushingPriceStyle, setPushingPriceStyle] = useState<string | null>(null);
  const [pricePushTarget, setPricePushTarget] = useState<PricePushTarget | null>(null);
  const [savedPriceQueue, setSavedPriceQueue] = useState<Record<string, SavedPriceItem>>({});
  const [showSavedPriceQueue, setShowSavedPriceQueue] = useState(false);
  const [pricePushStats, setPricePushStats] = useState<PricePushStats>({ total: 0, pushed: 0, failed: 0 });

  // Tags editing state
  const [pushingTagStyle, setPushingTagStyle] = useState<string | null>(null);
  const [tagInlinePushProgress, setTagInlinePushProgress] = useState<{ styleNumber: string; done: number; total: number; label: string } | null>(null);
  const [savedTagQueue, setSavedTagQueue] = useState<Record<string, SavedTagItem>>({});
  const tagLocalSaveTimers = useRef<Record<string, number>>({});
  const [showSavedTagQueue, setShowSavedTagQueue] = useState(false);
  const [tagPushStats, setTagPushStats] = useState<PricePushStats>({ total: 0, pushed: 0, failed: 0 });

  useEffect(() => {
    return () => {
      Object.values(tagLocalSaveTimers.current).forEach(timer => window.clearTimeout(timer));
    };
  }, []);
  const [rowCustomLabelDrafts, setRowCustomLabelDrafts] = useState<Record<string, string>>({});
  const [savedCustomLabelQueue, setSavedCustomLabelQueue] = useState<Record<string, SavedCustomLabelItem>>({});
  const [showSavedCustomLabelQueue, setShowSavedCustomLabelQueue] = useState(false);
  const [customLabelPushStats, setCustomLabelPushStats] = useState<PricePushStats>({ total: 0, pushed: 0, failed: 0 });
  const [pushingCustomLabelStyle, setPushingCustomLabelStyle] = useState<string | null>(null);
  const [selectedBulkStyles, setSelectedBulkStyles] = useState<Record<string, boolean>>({});
  const [selectedBulkProductMap, setSelectedBulkProductMap] = useState<Record<string, Product>>({});
  const [showBulkPushModal, setShowBulkPushModal] = useState(false);
  const [bulkPushMode, setBulkPushMode] = useState<BulkPushMode>("tags");
  const [bulkTagStoreSelection, setBulkTagStoreSelection] = useState<BulkTagStoreSelection>("all");
  const [bulkRowTagStoreSelections, setBulkRowTagStoreSelections] = useState<Record<string, BulkTagStoreSelection>>({});
  const [bulkRowRemoveAllTags, setBulkRowRemoveAllTags] = useState<Record<string, boolean>>({});
  const [bulkRowRemoveTagValues, setBulkRowRemoveTagValues] = useState<Record<string, string>>({});
  const [bulkAccessUsers, setBulkAccessUsers] = useState<BulkAccessUserPrefs[]>([]);
  const [bulkAccessDrafts, setBulkAccessDrafts] = useState<Record<number, Record<string, Record<string, BulkAccessRule>>>>({});
  const [bulkAccessDropdownOpen, setBulkAccessDropdownOpen] = useState(false);
  const [bulkAccessSelectedUsers, setBulkAccessSelectedUsers] = useState<Record<number, boolean>>({});
  const [bulkAccessLoading, setBulkAccessLoading] = useState(false);
  const [bulkAccessSaving, setBulkAccessSaving] = useState(false);
  const [bulkAccessSaved, setBulkAccessSaved] = useState(false);
  const [bulkAccessError, setBulkAccessError] = useState("");
  const [bulkAnalyticsStyle, setBulkAnalyticsStyle] = useState<string | null>(null);
  const [hasInitializedBulkAnalytics, setHasInitializedBulkAnalytics] = useState(false);
  const [bulkAnalyticsSearch, setBulkAnalyticsSearch] = useState("");
  const [bulkCuratedTags, setBulkCuratedTags] = useState<BulkCuratedTags>(DEFAULT_BULK_CURATED_TAGS);
  const [bulkSelectedStyle, setBulkSelectedStyle] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    const loadCuratedTags = async () => {
      try {
        const [top, best, pin, no] = await Promise.all([
          fetchSheetRangeTags("A1:A23"),
          fetchSheetRangeTags("C1:C17"),
          fetchSheetRangeTags("E1:E17"),
          fetchSheetRangeTags("F1:F17"),
        ]);
        const next: BulkCuratedTags = { top, best, pin, no };
        if (!cancelled) {
          setBulkCuratedTags({
            best: next.best.length ? next.best : FALLBACK_BULK_BEST_TAGS,
            top: next.top.length ? next.top : FALLBACK_BULK_TOP_TAGS,
            pin: next.pin.length ? next.pin : FALLBACK_BULK_PIN_TAGS,
            no: next.no.length ? next.no : FALLBACK_BULK_NO_TAGS,
          });
        }
      } catch (error) {
        console.error("Failed to load curated bulk tags from Google Sheet", error);
      }
    };
    loadCuratedTags();
    return () => { cancelled = true; };
  }, []);

  const hasAnyBulkPushViewPermission = () => {
    return auth.canSubEditPush("products") ||
      auth.canSubEditPushViewTags("products") ||
      auth.canSubEditPushViewGoogleLabel("products") ||
      auth.canSubEditPushViewStatus("products") ||
      auth.canSubEditPushViewPrice("products") ||
      auth.canSubEditPushViewPublishChannels("products") ||
      auth.canSubEditPushViewNotes("products") ||
      auth.canSubEditDetails("products");
  };

  const bulkAccessTabLabels: Record<string, string> = {
    tags: "All Tags",
    googleLabel: "Google Label",
    status: "Status",
    price: "Price",
    publishChannels: "Publish Channels",
    work: "Work",
    notes: "Notes",
  };

  const normalizeBulkAccessRule = (raw: BulkAccessRule | boolean | undefined): BulkAccessRule => {
    if (typeof raw === "boolean") return { can_view: raw, can_edit: raw };
    if (raw && typeof raw === "object") return { can_view: Boolean(raw.can_view), can_edit: Boolean(raw.can_edit) };
    return { can_view: true, can_edit: true };
  };

  const normalizeBulkAccessPrefs = (raw: Record<string, Record<string, BulkAccessRule | boolean>> = {}) => ({
    bulk_tabs: Object.keys(bulkAccessTabLabels).reduce((acc, key) => {
      acc[key] = normalizeBulkAccessRule(raw?.bulk_tabs?.[key]);
      return acc;
    }, {} as Record<string, BulkAccessRule>),
    columns: Object.entries(raw?.columns || {}).reduce((acc, [key, value]) => {
      acc[key] = normalizeBulkAccessRule(value as BulkAccessRule | boolean | undefined);
      return acc;
    }, {} as Record<string, BulkAccessRule>),
  });

  const loadBulkAccessUsers = useCallback(async () => {
    if (!auth.canEdit("products")) return;
    setBulkAccessLoading(true);
    setBulkAccessError("");
    try {
      const [allPrefs, visibilityRows] = await Promise.all([
        api.userUiPrefs.getAll(),
        api.getVisibility().catch(() => []),
      ]);
      const productsAccessByUserId = new Map(
        (visibilityRows as any[]).map((row: any) => [Number(row.user_id), row.sections?.products?.can_view === true])
      );
      const eligibleUsers = (allPrefs as BulkAccessUserPrefs[]).filter((user) => (
        user.is_active !== false && productsAccessByUserId.get(Number(user.user_id)) === true
      ));
      const drafts = eligibleUsers.reduce((acc, user) => {
        acc[user.user_id] = normalizeBulkAccessPrefs(user.prefs);
        return acc;
      }, {} as Record<number, Record<string, Record<string, BulkAccessRule>>>);
      setBulkAccessUsers(eligibleUsers);
      setBulkAccessDrafts(drafts);
      setBulkAccessSelectedUsers((prev) => {
        const eligibleIds = new Set(eligibleUsers.map((u) => Number(u.user_id)));
        const next: Record<number, boolean> = {};
        Object.entries(prev).forEach(([id, selected]) => {
          if (selected && eligibleIds.has(Number(id))) next[Number(id)] = true;
        });
        return next;
      });
    } catch (e: any) {
      setBulkAccessError(e.message || "Failed to load access users");
    } finally {
      setBulkAccessLoading(false);
    }
  }, []);

  useEffect(() => {
    if (showBulkPushModal || singleEditStyle) loadBulkAccessUsers();
  }, [showBulkPushModal, singleEditStyle, loadBulkAccessUsers]);

  const selectedBulkAccessIds = Object.entries(bulkAccessSelectedUsers)
    .filter(([, selected]) => selected)
    .map(([id]) => Number(id));

  const activeBulkAccessMode = singleEditStyle ? singleEditMode : bulkPushMode;
  const currentBulkAccessKey = activeBulkAccessMode === "access" || activeBulkAccessMode === "analytics" ? "" : activeBulkAccessMode;
  const currentBulkAccessLabel = bulkAccessTabLabels[currentBulkAccessKey] || "Current tab";
  const getSelectedBulkAccessRule = (): BulkAccessRule => {
    if (!currentBulkAccessKey || selectedBulkAccessIds.length === 0) return { can_view: false, can_edit: false };
    const rules = selectedBulkAccessIds.map((id) => bulkAccessDrafts[id]?.bulk_tabs?.[currentBulkAccessKey]).filter(Boolean) as BulkAccessRule[];
    return {
      can_view: rules.length > 0 && rules.every((rule) => rule.can_view),
      can_edit: rules.length > 0 && rules.every((rule) => rule.can_edit),
    };
  };

  const setSelectedBulkTabAccess = (field: "can_view" | "can_edit", value: boolean) => {
    if (!currentBulkAccessKey || selectedBulkAccessIds.length === 0) return;
    setBulkAccessDrafts((prev) => {
      const next = { ...prev };
      selectedBulkAccessIds.forEach((id) => {
        const userDraft = next[id] || { bulk_tabs: {}, columns: {} };
        const tabRules = { ...(userDraft.bulk_tabs || {}) };
        const current = tabRules[currentBulkAccessKey] || { can_view: true, can_edit: true };
        const updated = { ...current, [field]: value };
        if (field === "can_view" && !value) updated.can_edit = false;
        if (field === "can_edit" && value) updated.can_view = true;
        tabRules[currentBulkAccessKey] = updated;
        next[id] = { ...userDraft, bulk_tabs: tabRules };
      });
      return next;
    });
    setBulkAccessSaved(false);
  };

  const getBulkAccessUserRule = (userId: number): BulkAccessRule => {
    if (!currentBulkAccessKey) return { can_view: false, can_edit: false };
    return normalizeBulkAccessRule(bulkAccessDrafts[userId]?.bulk_tabs?.[currentBulkAccessKey]);
  };

  const saveBulkAccessUserRule = async (userId: number, field: "can_view" | "can_edit", value: boolean) => {
    if (!currentBulkAccessKey) return;
    const userDraft = bulkAccessDrafts[userId] || { bulk_tabs: {}, columns: {} };
    const tabRules = { ...(userDraft.bulk_tabs || {}) };
    const current = normalizeBulkAccessRule(tabRules[currentBulkAccessKey]);
    const updated = { ...current, [field]: value };
    if (field === "can_view" && !value) updated.can_edit = false;
    if (field === "can_edit" && value) updated.can_view = true;
    tabRules[currentBulkAccessKey] = updated;
    const nextPrefs = { ...userDraft, bulk_tabs: tabRules };
    setBulkAccessDrafts(prev => ({ ...prev, [userId]: nextPrefs }));
    setBulkAccessSaving(true);
    setBulkAccessSaved(false);
    setBulkAccessError("");
    try {
      await api.userUiPrefs.saveBatch([{ user_id: userId, prefs: nextPrefs as any }]);
      setBulkAccessSaved(true);
      setTimeout(() => setBulkAccessSaved(false), 1800);
    } catch (e: any) {
      setBulkAccessError(e.message || "Failed to save tab access");
    } finally {
      setBulkAccessSaving(false);
    }
  };

  const saveSelectedBulkTabAccess = async () => {
    if (selectedBulkAccessIds.length === 0) return;
    setBulkAccessSaving(true);
    setBulkAccessError("");
    try {
      await api.userUiPrefs.saveBatch(selectedBulkAccessIds.map((id) => ({
        user_id: id,
        prefs: bulkAccessDrafts[id] as any,
      })));
      setBulkAccessSaved(true);
      setTimeout(() => setBulkAccessSaved(false), 2500);
    } catch (e: any) {
      setBulkAccessError(e.message || "Failed to save tab access");
    } finally {
      setBulkAccessSaving(false);
    }
  };

  const openBulkPushModal = () => {
    let firstMode: BulkPushMode = "tags";
    if (auth.canSubEditPushViewTags("products")) firstMode = "tags";
    else if (auth.canSubEditPushViewGoogleLabel("products")) firstMode = "googleLabel";
    else if (auth.canSubEditPushViewStatus("products")) firstMode = "status";
    else if (auth.canSubEditPushViewPrice("products")) firstMode = "price";
    else if (auth.canSubEditPushViewPublishChannels("products")) firstMode = "publishChannels";
    else if (auth.canSubEditPushViewNotes("products")) firstMode = "notes";
    else if (auth.canSubEditDetails("products")) firstMode = "analytics";

    setBulkPushMode(firstMode);
    setShowBulkPushModal(true);
  };
  const [bulkPushValue, setBulkPushValue] = useState("");
  const [bulkPriceDraft, setBulkPriceDraft] = useState({ retail: "", wholesale: "" });
  const [retailPctMod, setRetailPctMod] = useState("10");
  const [retailAddMod, setRetailAddMod] = useState("10");
  const [wholesalePctMod, setWholesalePctMod] = useState("10");
  const [wholesaleAddMod, setWholesaleAddMod] = useState("10");
  const [bulkCustomOpen, setBulkCustomOpen] = useState(false);
  const [bulkCustomDraft, setBulkCustomDraft] = useState("");
  const [bulkTagPickerOpen, setBulkTagPickerOpen] = useState(false);
  const [bulkValuePickerOpen, setBulkValuePickerOpen] = useState(false);
  const [bulkRowValues, setBulkRowValues] = useState<Record<string, string>>({});
  const [bulkRowPriceDrafts, setBulkRowPriceDrafts] = useState<Record<string, { retail: string; wholesale: string }>>({});
  const [bulkRowCustomDrafts, setBulkRowCustomDrafts] = useState<Record<string, string>>({});
  const [bulkGoogleLabelDbOptions, setBulkGoogleLabelDbOptions] = useState<string[]>([]);
  const [bulkLabelOptionsLoading, setBulkLabelOptionsLoading] = useState(false);
  const [bulkSalesChannels, setBulkSalesChannels] = useState<SalesChannelMap>({});
  const [bulkSelectedSalesChannels, setBulkSelectedSalesChannels] = useState<Record<string, Record<string, boolean>>>({});
  const [bulkSalesChannelsLoading, setBulkSalesChannelsLoading] = useState(false);
  const [bulkSalesChannelsError, setBulkSalesChannelsError] = useState("");
  const [bulkPushing, setBulkPushing] = useState(false);
  const productEditInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const focusedProductEditRef = useRef<{ key: string; start: number | null; end: number | null } | null>(null);

  const rememberProductEditFocus = (key: string, input: HTMLInputElement) => {
    focusedProductEditRef.current = {
      key,
      start: input.selectionStart,
      end: input.selectionEnd,
    };
  };

  const handleProductEditBlur = (key: string, save: () => void) => {
    window.setTimeout(() => {
      if (document.activeElement !== productEditInputRefs.current[key]) {
        if (focusedProductEditRef.current?.key === key) focusedProductEditRef.current = null;
        save();
      }
    }, 0);
  };

  useLayoutEffect(() => {
    const focused = focusedProductEditRef.current;
    if (!focused) return;
    const input = productEditInputRefs.current[focused.key];
    if (!input) return;
    if (document.activeElement !== input) input.focus();
    try {
      const len = input.value.length;
      const start = Math.min(focused.start ?? len, len);
      const end = Math.min(focused.end ?? start, len);
      input.setSelectionRange(start, end);
    } catch {
      // Some input types do not support selection ranges.
    }
  }, [rowPriceDrafts, rowCustomLabelDrafts, savedPriceQueue, savedCustomLabelQueue]);


  useEffect(() => {
    let cancelled = false;
    api.getPreference<ProductColumnsPreference>(PRODUCT_COLUMNS_PREF_KEY)
      .then(({ value }) => {
        if (cancelled || !value) return;
        if (value.visibleColumns) {
          const merged = { ...DEFAULT_PRODUCT_COLUMNS, ...value.visibleColumns };
          const migrated = localStorage.getItem("products.visibleColumns.migrated_db_v1");
          if (!migrated) {
            merged.returns = false;
            localStorage.setItem("products.visibleColumns.migrated_db_v1", "true");
          }
          setVisibleColumns(merged);
        }
        if (Array.isArray(value.columnOrder)) {
          setColumnOrder(normalizeProductColumnOrder(value.columnOrder));
        }
      })
      .catch(err => console.warn("Failed to load product column preference", err))
      .finally(() => {
        if (!cancelled) setColumnPrefsLoaded(true);
      });

    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    localStorage.setItem("products.visibleColumns", JSON.stringify(visibleColumns));
    localStorage.setItem("products.columnOrder", JSON.stringify(columnOrder));

    if (!columnPrefsLoaded) return;
    if (columnPrefsSaveTimer.current) window.clearTimeout(columnPrefsSaveTimer.current);
    columnPrefsSaveTimer.current = window.setTimeout(() => {
      api.setPreference<ProductColumnsPreference>(PRODUCT_COLUMNS_PREF_KEY, { visibleColumns, columnOrder })
        .catch(err => console.warn("Failed to save product column preference", err));
    }, 350);

    return () => {
      if (columnPrefsSaveTimer.current) window.clearTimeout(columnPrefsSaveTimer.current);
    };
  }, [visibleColumns, columnOrder, columnPrefsLoaded]);
  const isColumnVisible = (key: ProductColumnKey) => visibleColumns[key] !== false;
  const ISSUE_COLUMN_KEYS = new Set<ProductColumnKey>(["bulkEdit", "image", "style", "sold", "stock", "inventoryIssues", "status"]);
  const tagFilterActive = tab !== "issues" && (includeTags.length > 0 || Boolean(tagPrefixFilter));
  const isTableColumnVisible = (key: ProductColumnKey) => {
    if (tab === "issues") return ISSUE_COLUMN_KEYS.has(key);
    if (columnPresetView === "tag") return TAG_FILTER_COLUMN_KEYS.has(key);
    return isColumnVisible(key);
  };
  const visibleColumnCount = PRODUCT_COLUMNS.filter(col => isColumnVisible(col.key)).length;
  const tableVisibleColumnCount = PRODUCT_COLUMNS.filter(col => isTableColumnVisible(col.key)).length;
  const toggleColumn = (key: ProductColumnKey) => {
    setVisibleColumns(prev => {
      const currentlyVisible = prev[key] !== false;
      if (currentlyVisible && PRODUCT_COLUMNS.filter(col => prev[col.key] !== false).length <= 1) {
        return prev;
      }
      return { ...prev, [key]: !currentlyVisible };
    });
  };
  const resetColumns = () => {
    // If we have saved columns from before a preset was applied, restore them.
    if (prevVisibleColumnsRef.current) {
      setVisibleColumns(prevVisibleColumnsRef.current);
      setColumnOrder(prevColumnOrderRef.current || DEFAULT_PRODUCT_COLUMN_ORDER);
      prevVisibleColumnsRef.current = null;
      prevColumnOrderRef.current = null;
    } else {
      setVisibleColumns(DEFAULT_PRODUCT_COLUMNS);
      setColumnOrder(DEFAULT_PRODUCT_COLUMN_ORDER);
    }
    setDraggedColumn(null);
    setColumnTagPresetOpen(false);
    setColumnPresetView("all");
    clearTagFilters();
  };
  const applyColumnPreset = (presetKeys: ProductColumnKey[], view: ColumnPresetView) => {
    // Save current visible columns & order before applying a preset so we can restore them when user returns to "all"
    if (view !== "all" && !prevVisibleColumnsRef.current) {
      prevVisibleColumnsRef.current = visibleColumns;
      prevColumnOrderRef.current = columnOrder;
    }
    const preset = new Set(presetKeys);
    setVisibleColumns(PRODUCT_COLUMNS.reduce((acc, col) => {
      acc[col.key] = preset.has(col.key);
      return acc;
    }, {} as Record<ProductColumnKey, boolean>));
    setColumnOrder(normalizeProductColumnOrder([...presetKeys, ...DEFAULT_PRODUCT_COLUMN_ORDER.filter(key => !preset.has(key))]));
    setDraggedColumn(null);
    setColumnPresetView(view);
  };
  const applyAnalyticsColumns = () => applyColumnPreset(ANALYTICS_PRESET_COLUMN_KEYS, "analytics");
  const applyListingColumns = () => applyColumnPreset(LISTING_PRESET_COLUMN_KEYS, "listing");
  const columnMenuKeys = columnPresetView === "analytics"
    ? ANALYTICS_PRESET_COLUMN_KEYS
    : columnPresetView === "listing"
      ? LISTING_PRESET_COLUMN_KEYS
      : columnPresetView === "tag"
        ? Array.from(TAG_FILTER_COLUMN_KEYS)
        : columnOrder;
  const moveColumn = (from: ProductColumnKey, to: ProductColumnKey) => {
    if (from === to) return;
    setColumnOrder(prev => {
      const next = prev.filter(key => key !== from);
      const toIndex = next.indexOf(to);
      if (toIndex === -1) return prev;
      next.splice(toIndex, 0, from);
      return next;
    });
  };
  const selectedExportColumns = EXPORT_COLUMNS.filter(col => exportColumns[col.key]);
  const toggleExportColumn = (key: ExportColumnKey) => {
    setExportColumns(prev => {
      const checkedCount = EXPORT_COLUMNS.filter(col => prev[col.key]).length;
      if (prev[key] && checkedCount <= 1) return prev;
      return { ...prev, [key]: !prev[key] };
    });
  };
  const resetExportColumns = () => setExportColumns(DEFAULT_EXPORT_COLUMNS);

  // Graph popup (Views or Sold)
  const [graphStyle, setGraphStyle] = useState<string | null>(null);
  const [graphType, setGraphType] = useState<"views" | "sold" | "returns">("views");
  const [graphViewsWindow, setGraphViewsWindow] = useState<ViewWindow>("30d");
  const [graphSoldWindow, setGraphSoldWindow] = useState<ViewWindow>("30d");
  const [graphReturnsWindow, setGraphReturnsWindow] = useState<ViewWindow>("30d");
  const [graphData, setGraphData] = useState<any[]>([]);
  const [graphExpectedReturnsTotal, setGraphExpectedReturnsTotal] = useState<number | null>(null);
  const [graphPageviewTotalOverride, setGraphPageviewTotalOverride] = useState<number | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const graphPageviewTotal = useMemo(
    () => graphPageviewTotalOverride ?? graphData.reduce((sum, row) => sum + Number(row?.pageviews || 0), 0),
    [graphData, graphPageviewTotalOverride]
  );
  const graphSoldTotal = useMemo(() => graphData.reduce((sum, row) => sum + Number(row?.sold || 0), 0), [graphData]);
  const graphReturnsTotal = useMemo(() => graphExpectedReturnsTotal ?? graphData.reduce((sum, row) => sum + Number(row?.returns || 0), 0), [graphData, graphExpectedReturnsTotal]);
  const graphDateRange = useMemo(() => {
    if (!graphData.length) return "";
    return `${graphData[0]?.date || ""} -> ${graphData[graphData.length - 1]?.date || ""}`;
  }, [graphData]);

  // Tags dropdown state
  const [openTagsDropdownStyle, setOpenTagsDropdownStyle] = useState<string | null>(null);
  const [tagEditorQuery, setTagEditorQuery] = useState("");

  useEffect(() => {
    if (openTagsDropdownStyle) setTagEditorQuery("");
  }, [openTagsDropdownStyle]);

  // Close tags dropdown when clicking outside
  useEffect(() => {
    if (!openTagsDropdownStyle) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".tags-dropdown-container")) {
        setOpenTagsDropdownStyle(null);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [openTagsDropdownStyle]);

  useEffect(() => {
    if (!tagMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".tag-filter-menu")) {
        setTagMenuOpen(false);
        setTagAddOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [tagMenuOpen]);

  useEffect(() => {
    if (!columnMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".column-menu")) {
        setColumnMenuOpen(false);
        setColumnTagPresetOpen(false);
        setDraggedColumn(null);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [columnMenuOpen]);

  // ── Debounce search (400ms) ────────────
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput), 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  // ── Load overview data (stats, top, high-returns, vendors) ──
  const loadOverview = useCallback(async (doSync = false) => {
    setOverviewLoading(true);
    setError(null);
    try {
      if (doSync) {
        setSyncing(true);
        try {
          await api.syncProducts();
        } finally {
          setSyncing(false);
        }
      }
      const [statsRes, top, highRet, vendorsRes, tagsRes] = await Promise.all([
        api.getProductStats() as Promise<ProductStats>,
        api.getTopPerformers(5) as Promise<Product[]>,
        api.getHighReturns() as Promise<Product[]>,
        api.getVendors() as Promise<{ vendor: string; count: number }[]>,
        api.getTags() as Promise<{ tag: string; count: number }[]>,
      ]);
      setStats(statsRes);
      setTopPerformers(top);
      setHighReturns(highRet);
      setVendors(vendorsRes);
      setTags(tagsRes);
      if (!hasSetDefaultVendor.current) {
        hasSetDefaultVendor.current = true;
        const defaultVendor = vendorsRes.find(v => v.vendor.toLowerCase() === DEFAULT_VENDOR.toLowerCase());
        if (defaultVendor) setVendorFilter(defaultVendor.vendor);
      }
      setLastLoaded(new Date());
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : "Products failed to load");
    } finally {
      setOverviewLoading(false);
      setSyncing(false);
    }
  }, []);

  // ── Load products for the "All" tab (always paginated at 50) ──
  const clientOnlySortKeys = new Set(["conversionRate", "status"]);
  const isClientOnlySort = clientOnlySortKeys.has(sortKey);
  const serverSortKey = (() => {
    if (isClientOnlySort) return "";
    if (sortKey === "views") return `pageviews_${metricWindow}`;
    if (sortKey === "sold") return `units_sold_${metricWindow}`;
    if (sortKey === "retailSold") return metricWindow === "12m" ? "merch_sold_12m" : `merch_sold_${metricWindow.replace("d", "")}`;
    if (sortKey === "returnNo") return metricWindow === "12m" ? "" : `units_returned_${metricWindow}`;
    if (sortKey === "returns") return metricWindow === "12m" ? "" : `return_rate_${metricWindow}`;
    if (sortKey === "totalReviews") return "total_reviews";
    if (sortKey === "avgRating") return "avg_rating";
    return sortKey;
  })();
  const serverSortDir = serverSortKey ? sortDir : "";
  const buildProductParams = useCallback((targetPage: number, perPage: number) => {
    const params: Record<string, string> = {
      page: String(targetPage),
      per_page: String(perPage),
    };
    const isIssuesTab = tab === "issues";
    if (search) params.search = search;
    if (vendorFilter !== "all") params.vendor = vendorFilter;
    if (!isIssuesTab && approvalFilter !== "all") params.approval = approvalFilter;
    if (!isIssuesTab && inventoryFilter !== "all") params.inventory = inventoryFilter;
    const effectiveChannelStatus = isIssuesTab && channelStatusFilter === "all" ? "issues" : channelStatusFilter;
    if (isIssuesTab && effectiveChannelStatus !== "all") params.channel_status = effectiveChannelStatus;
    if (!isIssuesTab) {
      if (dateFrom) params.date_from = dateFrom;
      if (dateTo) params.date_to = dateTo;
      if (tagPrefixFilter) params.tag_prefix = tagPrefixFilter;
      else if (includeTags.length) params.tag = includeTags.join(",");
    }

    if (serverSortKey) params.sort = serverSortKey;
    if (serverSortDir) params.sort_dir = serverSortDir;
    return params;
  }, [search, vendorFilter, approvalFilter, inventoryFilter, channelStatusFilter, tab, dateFrom, dateTo, includeTags, tagPrefixFilter, serverSortKey, serverSortDir]);
  const loadProductNotes = useCallback(async () => {
    try {
      const res = await api.getAllNotes() as Record<string, { note?: string | null }>;
      const notes: Record<string, string> = {};
      Object.entries(res || {}).forEach(([style, row]) => {
        notes[String(style)] = String(row?.note || "");
      });
      setProductNotes(notes);
    } catch (e) {
      console.warn("Product notes failed to load", e);
    }
  }, []);

  const saveProductNote = useCallback(async (styleNumber: string) => {
    if (!auth.canEdit("products")) return;
    const note = noteDrafts[styleNumber] ?? productNotes[styleNumber] ?? "";
    setSavingNoteStyle(styleNumber);
    try {
      await api.upsertNote({ style_number: styleNumber, note });
      setProductNotes(prev => ({ ...prev, [styleNumber]: note }));
      setProducts(prev => prev.map(product => product.style_number === styleNumber ? { ...product, listing_notes: note } : product));
      setToast({ type: "success", message: "Note saved" });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message || "Note save failed" });
    } finally {
      setSavingNoteStyle(null);
      setEditingNoteStyle(null);
    }
  }, [auth, noteDrafts, productNotes]);

  const fetchProducts = useCallback(async () => {
    setProductsLoading(true);
    try {
      const clientPageSize = isClientOnlySort ? Math.max(total || PAGE_SIZE, PAGE_SIZE) : PAGE_SIZE;
      const params = buildProductParams(isClientOnlySort ? 1 : page, clientPageSize);
      const res = await api.getProducts(params) as any;
      const nextProducts = res.products || [];
      setProducts(nextProducts);
      setTotal(res.total || nextProducts.length || 0);
      const productIds: string[] = Array.from(new Set<string>(
        nextProducts
          .map((product: Product) => (product as any).tdo_product_id)
          .filter((id: unknown) => id != null && String(id).trim())
          .map((id: unknown) => String(id).trim())
      ));
      if (productIds.length) {
        api.getTargetedGmcSummary(productIds)
          .then((gmcSummary) => {
            setProducts(current =>
              current.map(product => mergeGmcSummary(product, gmcSummary))
            );
          })
          .catch((err) => console.warn("Targeted GMC fetch failed", err));
      }
    } catch (e) {
      console.error("Fetch failed", e);
      setError(e instanceof Error ? e.message : "Products failed to load");
    } finally {
      setProductsLoading(false);
    }
  }, [buildProductParams, isClientOnlySort, page, total]);


  const todayForPushHistory = () => {
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  const loadPushHistory = useCallback(async () => {
    setPushHistoryLoading(true);
    setPushHistoryError("");
    try {
      const res = await api.getShopifyPushHistory({ date: todayForPushHistory(), limit: 150 }) as ShopifyPushHistoryResponse;
      setPushHistory(res);
    } catch (e: any) {
      setPushHistoryError(e?.message || "Failed to load push history");
    } finally {
      setPushHistoryLoading(false);
    }
  }, []);

  const openPushHistory = useCallback(() => {
    setShowPushHistory(true);
    loadPushHistory();
  }, [loadPushHistory]);

  const refreshLiveInventory = useCallback(async () => {
    setLiveInventoryLoading(true);
    try {
      const allPageSize = Math.min(Math.max(total || PAGE_SIZE, PAGE_SIZE), 1000);
      const allRes = await api.getProducts(buildProductParams(1, allPageSize)) as any;
      const allProducts: Product[] = allRes.products || [];
      if (!allProducts.length) {
        triggerToast("No products found to check", "info", "Live Inventory");
        return;
      }

      const payload = allProducts.map(product => ({
        style_number: product.style_number,
        tdo_product_id: product.tdo_product_id,
        wdo_product_id: product.wdo_product_id,
        kos_product_id: product.kos_product_id,
        im_product_id: product.im_product_id,
      }));
      const res = await api.getLiveInventory(payload) as { checked_at?: string; saved?: boolean; saved_variants?: number; products?: Array<Record<string, unknown>> };
      const byStyle = new Map((res.products || []).map(item => [String(item.style_number || ""), item]));
      setProducts(current => current.map(product => {
        const live = byStyle.get(product.style_number);
        if (!live) return product;
        const liveTdoInventory = live.tdo_inventory;
        const tdoStock = typeof liveTdoInventory === "number" && Number.isFinite(liveTdoInventory)
          ? liveTdoInventory
          : product.total_inventory;
        return {
          ...product,
          total_inventory: tdoStock,
          tdo_inventory: live.tdo_inventory as number | null | undefined,
          wdo_inventory: live.wdo_inventory as number | null | undefined,
          kos_inventory: live.kos_inventory as number | null | undefined,
          im_inventory: live.im_inventory as number | null | undefined,
          live_inventory_checked_at: res.checked_at || new Date().toISOString(),
        };
      }));
      const saveText = res.saved ? ` and saved ${res.saved_variants || 0} variants` : "";
      triggerToast(`Checked live inventory for ${(res.products || []).length} products${saveText}`, "success", "Live Inventory");
    } catch (e: any) {
      console.error("Live inventory fetch failed", e);
      triggerToast(e?.message || "Live inventory fetch failed", "error", "Live Inventory");
    } finally {
      setLiveInventoryLoading(false);
    }
  }, [buildProductParams, total]);

  const refreshLiveGoogleLabels = useCallback(async () => {
    setLiveGoogleLabelLoading(true);
    try {
      const allPageSize = Math.min(Math.max(total || PAGE_SIZE, PAGE_SIZE), 1000);
      const allRes = await api.getProducts(buildProductParams(1, allPageSize)) as any;
      const allProducts: Product[] = allRes.products || [];
      if (!allProducts.length) {
        triggerToast("No products found to check", "info", "Google Label");
        return;
      }

      const payload = allProducts.map(product => ({
        style_number: product.style_number,
        vendor: product.vendor,
        tdo_product_id: product.tdo_product_id,
        tdo_admin_link: product.tdo_admin_link,
        admin_link: product.admin_link,
      }));
      const res = await api.refreshLiveGoogleLabels(payload, "tdo") as { updated?: number; failed?: number; blank?: number; products?: Array<Record<string, unknown>> };
      const byStyleVendor = new Map((res.products || []).map(item => [
        `${String(item.style_number || "")}::${String(item.vendor || "")}`,
        item,
      ]));
      setProducts(current => current.map(product => {
        const live = byStyleVendor.get(`${product.style_number}::${product.vendor || ""}`) || byStyleVendor.get(`${product.style_number}::`);
        if (!live || live.error) return product;
        return { ...product, google_shopping_label_0: String(live.label || ""), custom_google_label: String(live.label || "") } as Product;
      }));
      const failedText = res.failed ? `, ${res.failed} failed` : "";
      const blankText = res.blank ? `, ${res.blank} blank/not found` : "";
      triggerToast(`Live google_shopping_label_0 updated for ${res.updated || 0} row${(res.updated || 0) === 1 ? "" : "s"}${blankText}${failedText}`, res.failed || res.blank ? "warning" : "success", "Google Label");
    } catch (e: any) {
      console.error("Live google label fetch failed", e);
      triggerToast(e?.message || "Live google_shopping_label_0 fetch failed", "error", "Google Label");
    } finally {
      setLiveGoogleLabelLoading(false);
    }
  }, [buildProductParams, total]);
  useEffect(() => { loadOverview(false); }, []);
  useEffect(() => { fetchProducts(); }, [fetchProducts]);
  useEffect(() => { loadProductNotes(); }, [loadProductNotes]);

  // Refresh tags whenever the All Tags menu opens so the dropdown never renders stale/blank.
  useEffect(() => {
    if (!tagMenuOpen) return;
    let cancelled = false;
    api.getTags()
      .then((res) => { if (!cancelled) setTags(res as { tag: string; count: number }[]); })
      .catch((err) => console.warn("Failed to refresh product tags", err));
    return () => { cancelled = true; };
  }, [tagMenuOpen]);

  // Reset to page 1 when filters change (not when page itself changes)
  useEffect(() => { setPage(1); }, [search, vendorFilter, approvalFilter, inventoryFilter, channelStatusFilter, dateFrom, dateTo, includeTags, tagPrefixFilter]);

  // Load SKU data when tab switches
  useEffect(() => {
    if (tab === "sku" && !skuData) {
      (api.getSkuAnalysis() as Promise<SkuAnalysis>).then(setSkuData).catch(console.error);
    }
  }, [tab, skuData]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const displayedProducts = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    const end = start + PAGE_SIZE;

    if (sortKey === "conversionRate") {
      const rows = products.map((product, index) => ({
        product,
        index,
        value: getConversionRate(product),

      }));
      rows.sort((a, b) => {
        const primary = sortDir === "asc" ? a.value - b.value : b.value - a.value;
        if (primary !== 0) return primary;
        const byStyle = String(a.product.style_number || "").localeCompare(String(b.product.style_number || ""));
        if (byStyle !== 0) return byStyle;
        return a.index - b.index;
      });
      return rows.map(row => row.product).slice(start, end);
    }
    if (sortKey === "wholesale_price") {
      const rows = products.map((product, index) => ({
        product,
        index,
        value: getWholesalePrice(product) || 0,
      }));
      rows.sort((a, b) => {
        const primary = sortDir === "asc" ? a.value - b.value : b.value - a.value;
        if (primary !== 0) return primary;
        const byStyle = String(a.product.style_number || "").localeCompare(String(b.product.style_number || ""));
        if (byStyle !== 0) return byStyle;
        return a.index - b.index;
      });
      return rows.map(row => row.product).slice(start, end);
    }
    if (sortKey === "semrushVolume" || sortKey === "semrushPosition") {
      const rows = products.map((product, index) => {
        const rawValue = sortKey === "semrushVolume"
          ? Number((product as any).semrush_volume || 0)
          : Number((product as any).semrush_position || 0);
        const value = Number.isFinite(rawValue) && rawValue > 0 ? rawValue : 0;
        return { product, index, value };
      });
      rows.sort((a, b) => {
        if (sortKey === "semrushPosition") {
          const aRank = a.value > 0 ? a.value : Number.POSITIVE_INFINITY;
          const bRank = b.value > 0 ? b.value : Number.POSITIVE_INFINITY;
          const primary = sortDir === "asc" ? aRank - bRank : bRank - aRank;
          if (primary !== 0) return primary;
        } else {
          const primary = sortDir === "asc" ? a.value - b.value : b.value - a.value;
          if (primary !== 0) return primary;
        }
        const byStyle = String(a.product.style_number || "").localeCompare(String(b.product.style_number || ""));
        if (byStyle !== 0) return byStyle;
        return a.index - b.index;
      });
      return rows.map(row => row.product).slice(start, end);
    } if (sortKey === "totalReviews" || sortKey === "avgRating") {
      const rows = products.map((product, index) => ({
        product,
        index,
        value: sortKey === "totalReviews"
          ? Number((product as any).total_reviews || 0)
          : Number((product as any).avg_rating || 0),
      }));
      rows.sort((a, b) => {
        const primary = sortDir === "asc" ? a.value - b.value : b.value - a.value;
        if (primary !== 0) return primary;
        const byStyle = String(a.product.style_number || "").localeCompare(String(b.product.style_number || ""));
        if (byStyle !== 0) return byStyle;
        return a.index - b.index;
      });
      return rows.map(row => row.product).slice(start, end);
    }
    if (sortKey !== "status") return products;
    const rows = products.map((product, index) => ({
      product,
      index,
      rank: getStatusInfo(product).label === "Synced" ? 0 : 1,
    }));
    rows.sort((a, b) => {
      const primary = sortDir === "asc" ? a.rank - b.rank : b.rank - a.rank;
      if (primary !== 0) return primary;
      const byStyle = String(a.product.style_number || "").localeCompare(String(b.product.style_number || ""));
      if (byStyle !== 0) return byStyle;
      return a.index - b.index;
    });
    return rows.map(row => row.product);
  }, [page, products, sortKey, sortDir, metricWindow]);

  const selectedBulkProducts = useMemo(
    () => Object.keys(selectedBulkStyles).map(style => selectedBulkProductMap[style]).filter(Boolean),
    [selectedBulkProductMap, selectedBulkStyles],
  );

  useEffect(() => {
    if (!showBulkPushModal) {
      setBulkAnalyticsStyle(null);
      setBulkSelectedStyle("");
      setHasInitializedBulkAnalytics(false);
      setBulkAnalyticsSearch("");
      return;
    }
    if (selectedBulkProducts.length === 0) {
      setBulkAnalyticsStyle(null);
      setBulkSelectedStyle("");
      setHasInitializedBulkAnalytics(false);
      setBulkAnalyticsSearch("");
      return;
    }
    if (!hasInitializedBulkAnalytics && selectedBulkProducts.length > 0) {
      const firstStyle = String(selectedBulkProducts[0].style_number);
      setBulkAnalyticsStyle(firstStyle);
      setBulkSelectedStyle(firstStyle);
      setHasInitializedBulkAnalytics(true);
      return;
    }
    const firstStyle = selectedBulkProducts[0] ? String(selectedBulkProducts[0].style_number) : "";
    if (bulkAnalyticsStyle && !selectedBulkProducts.some(product => String(product.style_number) === bulkAnalyticsStyle)) {
      setBulkAnalyticsStyle(firstStyle || null);
    }
    if (bulkSelectedStyle && !selectedBulkProducts.some(product => String(product.style_number) === bulkSelectedStyle)) {
      setBulkSelectedStyle(firstStyle);
    }
  }, [showBulkPushModal, selectedBulkProducts, bulkAnalyticsStyle, bulkSelectedStyle, hasInitializedBulkAnalytics]);

  const singleEditProduct = useMemo(
    () => singleEditStyle ? products.find(product => product.style_number === singleEditStyle) || null : null,
    [products, singleEditStyle],
  );

  const bulkSelectedProduct = useMemo(
    () => bulkSelectedStyle ? selectedBulkProducts.find(product => product.style_number === bulkSelectedStyle) || null : null,
    [selectedBulkProducts, bulkSelectedStyle],
  );

  useEffect(() => {
    if (singleEditStyle && singleEditProduct) {
      if (singleEditMode === "tags" && singleEditProduct.current_target_tags != null) {
        setBulkPushValue(singleEditProduct.current_target_tags);
      }
      return;
    }
    if (!showBulkPushModal || bulkPushMode !== "tags") return;
    const combinedSet = new Set<string>();
    selectedBulkProducts.forEach((product) => {
      if (product.current_target_tags) {
        parseTagList(product.current_target_tags).forEach((t) => combinedSet.add(t));
      }
    });
    setBulkPushValue(joinTagsForBulk(Array.from(combinedSet)));
  }, [singleEditStyle, singleEditProduct, singleEditMode, showBulkPushModal, bulkPushMode, selectedBulkProducts]);

  const openSingleEditSection = useCallback((styleNumber: string) => {
    setSingleEditStyle(styleNumber);
    setSingleEditMode("tags");
  }, []);

  const saveSelectedBulkNotes = useCallback(async () => {
    if (!auth.canEdit("products") || selectedBulkProducts.length === 0) return;
    setBulkPushing(true);
    try {
      const updates = selectedBulkProducts.map(product => {
        const style = product.style_number;
        const note = noteDrafts[style] ?? productNotes[style] ?? "";
        return { style, note };
      });
      await api.upsertNotesBulk(updates.map(update => ({ style_number: update.style, note: update.note })));
      setProductNotes(prev => {
        const next = { ...prev };
        updates.forEach(update => { next[update.style] = update.note; });
        return next;
      });
      setProducts(prev => prev.map(product => {
        const update = updates.find(item => item.style === product.style_number);
        return update ? { ...product, listing_notes: update.note } : product;
      }));
      setToast({ type: "success", message: `Saved notes for ${updates.length} selected style${updates.length === 1 ? "" : "s"}` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message || "Bulk notes save failed" });
    } finally {
      setBulkPushing(false);
    }
  }, [auth, noteDrafts, productNotes, selectedBulkProducts]);
  const allDisplayedBulkSelected = displayedProducts.length > 0 && displayedProducts.every(product => selectedBulkStyles[product.style_number]);
  const bulkTagOptions = useMemo(() => tags.map(t => t.tag).filter(Boolean), [tags]);
  const combineTagsForPrefix = useCallback((sheetTags: string[], prefix: string) => {
    const dbTags = bulkTagOptions.filter((t) => t.toLowerCase().startsWith(prefix.toLowerCase()));
    const seen = new Set<string>();
    const result: string[] = [];
    sheetTags.forEach((t) => {
      const lower = t.trim().toLowerCase();
      if (lower && !seen.has(lower)) {
        seen.add(lower);
        result.push(t.trim());
      }
    });
    dbTags.forEach((t) => {
      const lower = t.trim().toLowerCase();
      if (lower && !seen.has(lower)) {
        seen.add(lower);
        result.push(t.trim());
      }
    });
    return result;
  }, [bulkTagOptions]);

  const bulkBestTags = useMemo(() => combineTagsForPrefix(bulkCuratedTags.best, "best"), [bulkCuratedTags.best, combineTagsForPrefix]);
  const bulkTopTags = useMemo(() => combineTagsForPrefix(bulkCuratedTags.top, "top"), [bulkCuratedTags.top, combineTagsForPrefix]);
  const bulkPinTags = useMemo(() => combineTagsForPrefix(bulkCuratedTags.pin, "pin"), [bulkCuratedTags.pin, combineTagsForPrefix]);
  const bulkNoTags = useMemo(() => combineTagsForPrefix(bulkCuratedTags.no, "no"), [bulkCuratedTags.no, combineTagsForPrefix]);
  const bulkPushOptions = bulkPushMode === "tags" ? bulkTagOptions : bulkPushMode === "status" ? [...BULK_STATUS_OPTIONS] : bulkPushMode === "price" || bulkPushMode === "publishChannels" || bulkPushMode === "work" || bulkPushMode === "notes" || bulkPushMode === "access" || bulkPushMode === "analytics" ? [] : bulkGoogleLabelDbOptions;
  const bulkSelectedValue = bulkPushValue.trim();
  const bulkValueSelectValue = bulkCustomOpen ? "__custom__" : (bulkPushOptions.includes(bulkPushValue) ? bulkPushValue : "");
  const bulkSelectedTags = useMemo(() => {
    if (showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle) {
      const val = bulkRowValues[bulkSelectedStyle];
      if (val !== undefined) return parseTagList(val);
      const activeProd = selectedBulkProducts.find(p => p.style_number === bulkSelectedStyle);
      return activeProd ? parseTagList(activeProd.current_target_tags) : [];
    }
    return parseTagList(bulkPushValue);
  }, [bulkPushValue, bulkSelectedStyle, bulkRowValues, showBulkPushModal, bulkPushMode, selectedBulkProducts]);
  const bulkSelectedRemoveTags = useMemo(() => {
    if (showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle) {
      return parseTagList(bulkRowRemoveTagValues[bulkSelectedStyle]);
    }
    return [];
  }, [bulkPushMode, bulkRowRemoveTagValues, bulkSelectedStyle, showBulkPushModal]);
  const bulkSelectedCurrentTags = useMemo(
    () => bulkSelectedProduct ? parseTagList(bulkSelectedProduct.current_target_tags) : [],
    [bulkSelectedProduct],
  );
  const bulkTagStoreOptions = useMemo(() => {
    const available = new Set<string>();
    selectedBulkProducts.forEach(product => {
      availableShopifyStores(product).forEach(store => available.add(store));
    });
    return STORES.filter(store => available.has(store));
  }, [selectedBulkProducts]);
  const bulkTagTargetLabel = bulkTagStoreSelection === "all" ? "All connected stores" : STORE_LABELS[bulkTagStoreSelection];

  useEffect(() => {
    if (bulkTagStoreSelection !== "all" && !bulkTagStoreOptions.includes(bulkTagStoreSelection as any)) {
      setBulkTagStoreSelection("all");
    }
  }, [bulkTagStoreOptions, bulkTagStoreSelection]);

  function joinTagsForBulk(values: string[]): string {
    return parseTagList(values.join(", ")).join(", ");
  }

  function joinUniqueTags(values: string[]): string[] {
    return parseTagList(values.join(", "));
  }

  function toggleBulkTagValue(tag: string) {
    const key = tagKey(tag);
    const activeProd = selectedBulkProducts.find(p => p.style_number === bulkSelectedStyle);
    const current = showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle
      ? (bulkRowValues[bulkSelectedStyle] !== undefined ? parseTagList(bulkRowValues[bulkSelectedStyle]) : (activeProd ? parseTagList(activeProd.current_target_tags) : []))
      : parseTagList(bulkPushValue);
    const next = current.some(item => tagKey(item) === key)
      ? current.filter(item => tagKey(item) !== key)
      : [...current, tag];
    const nextValue = joinTagsForBulk(next);
    if (showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle) {
      setBulkRowValues(prev => ({ ...prev, [bulkSelectedStyle]: nextValue }));
    } else {
      setBulkPushValue(nextValue);
      setBulkCustomOpen(false);
      setBulkCustomDraft("");
    }
  }
  function toggleBulkRemoveTagValue(tag: string) {
    if (!bulkSelectedStyle) return;
    const key = tagKey(tag);
    const current = parseTagList(bulkRowRemoveTagValues[bulkSelectedStyle]);
    const next = current.some(item => tagKey(item) === key)
      ? current.filter(item => tagKey(item) !== key)
      : [...current, tag];
    setBulkRowRemoveTagValues(prev => ({ ...prev, [bulkSelectedStyle]: joinTagsForBulk(next) }));
  }

  function toggleBulkTagList(values: string[], selectAll: boolean) {
    const activeProd = selectedBulkProducts.find(p => p.style_number === bulkSelectedStyle);
    const current = showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle
      ? (bulkRowValues[bulkSelectedStyle] !== undefined ? parseTagList(bulkRowValues[bulkSelectedStyle]) : (activeProd ? parseTagList(activeProd.current_target_tags) : []))
      : parseTagList(bulkPushValue);
    let next: string[];
    if (selectAll) {
      const currentKeys = new Set(current.map(tagKey));
      const toAdd = values.filter(option => !currentKeys.has(tagKey(option)));
      next = [...current, ...toAdd];
    } else {
      const categoryKeys = new Set(values.map(tagKey));
      next = current.filter(tag => !categoryKeys.has(tagKey(tag)));
    }
    const nextValue = joinTagsForBulk(next);
    if (showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle) {
      setBulkRowValues(prev => ({ ...prev, [bulkSelectedStyle]: nextValue }));
    } else {
      setBulkPushValue(nextValue);
    }
  }

  function toggleAllTagsInCategory(prefix: string | null, selectAll: boolean) {
    let categoryOptions: string[] = [];
    const activeProd = selectedBulkProducts.find(p => p.style_number === bulkSelectedStyle);
    const current = showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle
      ? (bulkRowValues[bulkSelectedStyle] !== undefined ? parseTagList(bulkRowValues[bulkSelectedStyle]) : (activeProd ? parseTagList(activeProd.current_target_tags) : []))
      : parseTagList(bulkPushValue);
    if (prefix) {
      categoryOptions = bulkTagOptions.filter(t => t.toLowerCase().startsWith(prefix.toLowerCase()));
    } else {
      categoryOptions = bulkTagOptions.filter(t => !BULK_CURATED_TAG_PREFIXES.some(item => t.toLowerCase().startsWith(item)));
      current.forEach(tag => {
        if (!BULK_CURATED_TAG_PREFIXES.some(item => tag.toLowerCase().startsWith(item)) &&
          !categoryOptions.some(item => tagKey(item) === tagKey(tag))) {
          categoryOptions.push(tag);
        }
      });
    }
    toggleBulkTagList(categoryOptions, selectAll);
  }

  useEffect(() => {
    if (!((showBulkPushModal && bulkPushMode === "publishChannels") || (singleEditStyle && singleEditMode === "publishChannels"))) return;
    let cancelled = false;
    const loadBulkSalesChannels = async () => {
      setBulkSalesChannelsLoading(true);
      setBulkSalesChannelsError("");
      try {
        const entries = await Promise.all(STORES.map(async store => {
          try {
            const response = await api.getShopifyPublications(store) as { publications?: { name?: string; id?: string }[] };
            const channels = (response.publications || [])
              .map(item => ({ id: String(item.id || "").trim(), name: String(item.name || item.id || "").trim() }))
              .filter(item => item.id && item.name);
            return [store, channels] as const;
          } catch (err: any) {
            return [store, [{ id: `error:${store}`, name: cleanSalesChannelError(err, store) }]] as const;
          }
        }));
        if (!cancelled) {
          setBulkSalesChannels(Object.fromEntries(entries));
          setBulkSelectedSalesChannels({});
          setBulkSalesChannelsError("");
        }
      } catch (err: any) {
        if (!cancelled) {
          setBulkSalesChannels({});
          setBulkSalesChannelsError("Sales channels unavailable");
        }
      } finally {
        if (!cancelled) setBulkSalesChannelsLoading(false);
      }
    };
    loadBulkSalesChannels();
    return () => { cancelled = true; };
  }, [showBulkPushModal, bulkPushMode, singleEditStyle, singleEditMode]);

  useEffect(() => {
    if (!showBulkPushModal) return;
    let cancelled = false;
    const loadBulkGoogleLabelOptions = async () => {
      setBulkLabelOptionsLoading(true);
      try {
        const labels = await api.getGoogleLabels() as { label: string; count: number }[];
        if (cancelled) return;
        const values = new Set<string>();
        for (const row of labels || []) {
          const value = String(row.label || "").trim();
          if (value) values.add(value);
        }
        for (const item of Object.values(savedCustomLabelQueue)) {
          const value = item.label.trim();
          if (value) values.add(value);
        }
        setBulkGoogleLabelDbOptions(Array.from(values).sort((a, b) => a.localeCompare(b)));
      } catch (err) {
        console.error("Failed to load Google Label options", err);
        if (!cancelled) setBulkGoogleLabelDbOptions([]);
      } finally {
        if (!cancelled) setBulkLabelOptionsLoading(false);
      }
    };
    loadBulkGoogleLabelOptions();
    return () => { cancelled = true; };
  }, [showBulkPushModal, savedCustomLabelQueue]);

  const [selectedBulkWorkOrders, setSelectedBulkWorkOrders] = useState<any[]>([]);
  const [singleEditWorkOrders, setSingleEditWorkOrders] = useState<any[]>([]);
  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState<number | null>(null);

  const workOrderMatchesStyle = useCallback((workOrder: any, styleNumber: string) => {
    const normalizedStyle = String(styleNumber || "").toLowerCase();
    if (!normalizedStyle) return false;
    const assignedStyles = Array.isArray(workOrder.assigned_styles) ? workOrder.assigned_styles : [];
    const candidates = [
      ...assignedStyles,
      workOrder.imported_from,
      workOrder.style_number,
      workOrder.sku,
      workOrder.title,
      workOrder.description,
    ].filter(Boolean).map(value => String(value).toLowerCase());
    return candidates.some(value => value === normalizedStyle || value.includes(normalizedStyle));
  }, []);

  const loadBulkWorkOrders = useCallback(async () => {
    if (!showBulkPushModal || (bulkPushMode as any) !== "work") return;
    try {
      const styles = selectedBulkProducts.map(p => p.style_number);
      const res = await api.workOrders.list({});
      const filtered = (res || []).filter((w: any) =>
        (w.assigned_styles && w.assigned_styles.some((s: string) => styles.includes(s))) ||
        (w.imported_from && styles.includes(w.imported_from))
      );
      setSelectedBulkWorkOrders(filtered);
    } catch {
      setSelectedBulkWorkOrders([]);
    }
  }, [showBulkPushModal, bulkPushMode, selectedBulkProducts]);

  useEffect(() => {
    loadBulkWorkOrders();
  }, [loadBulkWorkOrders]);

  const loadSingleEditWorkOrders = useCallback(async () => {
    if (!singleEditStyle || singleEditMode !== "work") return;
    try {
      const res = await api.workOrders.list({});
      setSingleEditWorkOrders((res || []).filter((w: any) => workOrderMatchesStyle(w, singleEditStyle)));
    } catch {
      setSingleEditWorkOrders([]);
    }
  }, [singleEditStyle, singleEditMode, workOrderMatchesStyle]);

  useEffect(() => {
    loadSingleEditWorkOrders();
  }, [loadSingleEditWorkOrders]);

  const handleBulkWorkOrderStatusChange = async (id: number, status: string) => {
    await api.workOrders.updateStatus(id, { status });
    loadBulkWorkOrders();
  };

  const handleSingleEditWorkOrderStatusChange = async (id: number, status: string) => {
    await api.workOrders.updateStatus(id, { status });
    loadSingleEditWorkOrders();
  };

  function applyBulkCustomValue() {
    const value = bulkCustomDraft.trim();
    if (!value) return;
    if (bulkPushMode === "tags") {
      if (showBulkPushModal && bulkSelectedStyle) {
        const current = bulkRowValues[bulkSelectedStyle] !== undefined ? parseTagList(bulkRowValues[bulkSelectedStyle]) : parseTagList(bulkPushValue);
        const nextValue = joinTagsForBulk([...current, value]);
        setBulkRowValues(prev => ({ ...prev, [bulkSelectedStyle]: nextValue }));
      } else {
        setBulkPushValue(joinTagsForBulk([...parseTagList(bulkPushValue), value]));
      }
      setBulkCustomDraft("");
      setBulkCustomOpen(false);
      return;
    }
    setBulkPushValue(value);
    setBulkCustomDraft(value);
  }

  function bulkModeLabel() {
    if (bulkPushMode === "tags") return "All Tags";
    if (bulkPushMode === "status") return "Status";
    if (bulkPushMode === "price") return "Price";
    if (bulkPushMode === "publishChannels") return "Publish Channels";
    if (bulkPushMode === "work") return "Work";
    if (bulkPushMode === "notes") return "Notes";
    if (bulkPushMode === "access") return "Access";
    if (bulkPushMode === "analytics") return "Analytics";
    return "google_shopping_label_0";
  }

  function bulkValuePlaceholder() {
    if (bulkPushMode === "tags") return "Select tags to add or mark existing tags to remove";
    if (bulkPushMode === "status") return "Select status";
    if (bulkPushMode === "price") return "Enter price";
    if (bulkPushMode === "publishChannels") return "No value needed";
    if (bulkPushMode === "work" || bulkPushMode === "access" || bulkPushMode === "analytics") return "No value needed";
    if (bulkPushMode === "notes") return "Write note";
    return "Select Google Label";
  }

  function bulkPriceForProduct(product: Product) {
    const row = bulkRowPriceDrafts[product.style_number] || { retail: "", wholesale: "" };
    return {
      retail: (row.retail || bulkPriceDraft.retail).trim(),
      wholesale: (row.wholesale || bulkPriceDraft.wholesale).trim(),
    };
  }

  function availableShopifyStores(product: Product) {
    return STORES.filter(store => Boolean((product as any)[`${store}_product_id`] || (product as any)[`${store}_admin_link`])).map(store => String(store));
  }

  function availableShopifyStoreLabels(product: Product) {
    return availableShopifyStores(product).map(store => store.toUpperCase());
  }

  function cleanSalesChannelError(error: any, store?: string) {
    const prefix = store ? store.toUpperCase() + ": " : "";
    const raw = String(error?.message || error || "");
    const message = raw.replace(/^Shopify push failed:\s*/i, "");
    if (message.includes("write_publications") || message.includes("publishablePublish")) {
      return `${prefix}Permission missing: write_publications scope required`;
    }
    if (message.includes("read_publications") || message.includes("Access denied for publications") || error?.status === 403) {
      return `${prefix}Permission missing: read_publications scope required`;
    }
    if (message && message.length < 180 && !message.includes("{") && !message.includes("[")) {
      return `${prefix}${message}`;
    }
    return `${prefix}Sales channels unavailable`;
  }

  function isPublicationPermissionError(error: any) {
    const message = String(error?.message || error || "");
    return message.includes("read_publications") || message.includes("write_publications") || message.includes("Access denied for publications") || message.includes("publishablePublish") || error?.status === 403;
  }

  function getSelectedPublicationIds(store: string) {
    const selected = bulkSelectedSalesChannels[store] || {};
    return (bulkSalesChannels[store] || [])
      .filter(channel => selected[channel.id] && !channel.id.startsWith("error:"))
      .map(channel => channel.id);
  }

  function selectedSalesChannelCount() {
    return STORES.reduce((total, store) => total + getSelectedPublicationIds(store).length, 0);
  }

  function toggleSalesChannel(store: string, channelId: string) {
    setBulkSelectedSalesChannels(prev => ({
      ...prev,
      [store]: {
        ...(prev[store] || {}),
        [channelId]: !(prev[store] || {})[channelId],
      },
    }));
  }

  function toggleAllSalesChannelsForStore(store: string, checked: boolean) {
    const nextStore: Record<string, boolean> = {};
    for (const channel of bulkSalesChannels[store] || []) {
      if (!channel.id.startsWith("error:")) nextStore[channel.id] = checked;
    }
    setBulkSelectedSalesChannels(prev => ({ ...prev, [store]: nextStore }));
  }

  function salesChannelSummary(stores: string[]) {
    if (bulkSalesChannelsLoading) return "Loading sales channels...";
    if (bulkSalesChannelsError) return bulkSalesChannelsError;
    return stores.map(store => {
      const selectedIds = new Set(getSelectedPublicationIds(store));
      const selectedNames = (bulkSalesChannels[store] || []).filter(channel => selectedIds.has(channel.id)).map(channel => channel.name);
      return `${store.toUpperCase()}: ${selectedNames.length ? selectedNames.join(", ") : "no channels selected"}`;
    }).join(" | ");
  }

  function hasShopifyStoreLink(product: Product) {
    return availableShopifyStores(product).length > 0;
  }

  function hasBulkValueForProduct(product: Product) {
    if (bulkPushMode === "price") {
      const price = bulkPriceForProduct(product);
      return Boolean(price.retail || price.wholesale);
    }
    if (bulkPushMode === "publishChannels") return hasShopifyStoreLink(product) && selectedSalesChannelCount() > 0;
    if (bulkPushMode === "work" || bulkPushMode === "access" || bulkPushMode === "analytics") return true;
    if (bulkPushMode === "notes") return true;
    if (bulkPushMode === "tags") {
      return Boolean(bulkRowRemoveAllTags[product.style_number]) || Boolean((bulkRowRemoveTagValues[product.style_number] || "").trim()) || Boolean((bulkRowValues[product.style_number] || bulkSelectedValue).trim());
    }
    return Boolean((bulkRowValues[product.style_number] || bulkSelectedValue).trim());
  }

  function bulkCurrentValue(product: Product) {
    if (bulkPushMode === "tags") return parseTagList(product.current_target_tags).join(", ") || "-";
    if (bulkPushMode === "status") return bulkStatusSummary(product);
    if (bulkPushMode === "price") return `Retail: ${priceInputValue(product.tdo_price) || "-"} | Wholesale: ${priceInputValue(getWholesalePrice(product)) || "-"}`;
    if (bulkPushMode === "publishChannels") return availableShopifyStoreLabels(product).join(", ") || "No Shopify links";
    if (bulkPushMode === "notes") return noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? "";
    return getRowCustomLabelDraft(product) || "-";
  }

  function toggleBulkStyle(product: Product, event?: { currentTarget?: HTMLElement }) {
    event?.currentTarget?.blur();
    restoreProductTableScroll();
    const styleNumber = product.style_number;
    const wasSelected = Boolean(selectedBulkStyles[styleNumber]);
    setSelectedBulkStyles(prev => {
      const next = { ...prev };
      if (wasSelected) delete next[styleNumber];
      else next[styleNumber] = true;
      return next;
    });
    setSelectedBulkProductMap(prev => {
      const next = { ...prev };
      if (wasSelected) delete next[styleNumber];
      else next[styleNumber] = product;
      return next;
    });
    if (wasSelected) {
      setBulkRowValues(prev => {
        const next = { ...prev };
        delete next[styleNumber];
        return next;
      });
      setBulkRowTagStoreSelections(prev => {
        const next = { ...prev };
        delete next[styleNumber];
        return next;
      });
      setBulkRowRemoveAllTags(prev => {
        const next = { ...prev };
        delete next[styleNumber];
        return next;
      });
    }
  }

  function toggleAllDisplayedBulkStyles(event?: { currentTarget?: HTMLElement }) {
    event?.currentTarget?.blur();
    restoreProductTableScroll();
    setSelectedBulkStyles(prev => {
      const next = { ...prev };
      if (allDisplayedBulkSelected) {
        for (const product of displayedProducts) delete next[product.style_number];
      } else {
        for (const product of displayedProducts) next[product.style_number] = true;
      }
      return next;
    });
    setSelectedBulkProductMap(prev => {
      const next = { ...prev };
      if (allDisplayedBulkSelected) {
        for (const product of displayedProducts) delete next[product.style_number];
      } else {
        for (const product of displayedProducts) next[product.style_number] = product;
      }
      return next;
    });
    if (allDisplayedBulkSelected) {
      setBulkRowValues(prev => {
        const next = { ...prev };
        for (const product of displayedProducts) delete next[product.style_number];
        return next;
      });
      setBulkRowTagStoreSelections(prev => {
        const next = { ...prev };
        for (const product of displayedProducts) delete next[product.style_number];
        return next;
      });
      setBulkRowRemoveAllTags(prev => {
        const next = { ...prev };
        for (const product of displayedProducts) delete next[product.style_number];
        return next;
      });
    }
  }

  function storeStatus(product: Product, store: typeof STORES[number]) {
    return String((product as any)[`${store}_status`] || "missing").trim().toLowerCase() || "missing";
  }

  function statusStoresForGroup(group: BulkStatusGroup): (typeof STORES[number])[] {
    if (group === "retail") return ["tdo"];
    if (group === "wholesale") return ["wdo", "kos", "im"];
    return [...STORES];
  }

  function hasDraftStatusStore(product: Product, group: BulkStatusGroup = "all") {
    return statusStoresForGroup(group).some(store => Boolean((product as any)[`${store}_admin_link`]) && storeStatus(product, store) === "draft");
  }

  function bulkStatusSummary(product: Product) {
    const wholesale = (["wdo", "kos", "im"] as const).map(store => `${STORE_LABELS[store]}: ${storeStatus(product, store)}`).join(" | ");
    return `TDO Retail: ${storeStatus(product, "tdo")} | Wholesale: ${wholesale}`;
  }

  async function pushStatusToStores(product: Product, status: string, group: BulkStatusGroup = "all"): Promise<{ ok: boolean; failures: string[]; pushedStores: string[]; skippedStores: string[] }> {
    const target = status.trim().toLowerCase();
    const stores = statusStoresForGroup(group).filter(store => Boolean((product as any)[`${store}_admin_link`])) as (typeof STORES[number])[];
    const failures: string[] = [];
    const pushedStores: string[] = [];
    const skippedStores: string[] = [];

    for (const store of stores) {
      const current = storeStatus(product, store);
      if (current !== "draft") {
        skippedStores.push(`${STORE_LABELS[store]} ${current}`);
        continue;
      }
      try {
        await api.pushStatus({
          style_number: product.style_number,
          admin_link: (product as any)[`${store}_admin_link`] || "",
          status: target,
          store,
        });
        pushedStores.push(STORE_LABELS[store]);
      } catch (err: any) {
        failures.push(`${product.style_number} ${STORE_LABELS[store]}: ${err?.message || "status update failed"}`);
      }
    }
    return { ok: failures.length === 0, failures, pushedStores, skippedStores };
  }

  async function pushSelectedStatusGroup(group: BulkStatusGroup) {
    if (selectedBulkProducts.length === 0) return;
    const targetStatus = "active";
    if (!selectedBulkProducts.some(product => hasDraftStatusStore(product, group))) {
      triggerToast("No draft stores found for selected styles", "warning", "Bulk Status Push");
      return;
    }
    setBulkPushing(true);
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    let skippedStatusStores = 0;
    try {
      for (const product of selectedBulkProducts) {
        const result = await pushStatusToStores(product, targetStatus, group);
        skippedStatusStores += result.skippedStores.length;
        if (result.pushedStores.length > 0) pushedStyles.push(product.style_number);
        if (!result.ok) failures.push(...result.failures);
      }
      if (failures.length === 0) {
        triggerToast(`Pushed ${group === "retail" ? "retail" : "wholesale"} active for ${pushedStyles.length} style${pushedStyles.length === 1 ? "" : "s"} (${skippedStatusStores} non-draft stores skipped)`, "success", "Bulk Status Push");
        fetchProducts();
        setShowBulkPushModal(false);
      } else if (pushedStyles.length === 0) {
        triggerToast("Bulk status push failed:\n" + failures.join("\n"), "error", "Bulk Status Push");
      } else {
        triggerToast("Pushed " + pushedStyles.length + "; " + failures.length + " failed:\n" + failures.join("\n"), "warning", "Bulk Status Push");
        fetchProducts();
      }
    } finally {
      setBulkPushing(false);
    }
  }
  async function publishChannelsToStores(product: Product): Promise<{ ok: boolean; failures: string[]; pushedStores: string[] }> {
    const failures: string[] = [];
    const pushedStores: string[] = [];
    const stores = availableShopifyStores(product);
    if (!stores.length) return { ok: false, failures: [`${product.style_number}: no Shopify store link found`], pushedStores };
    if (!stores.some(store => getSelectedPublicationIds(store).length > 0)) {
      return { ok: false, failures: [`${product.style_number}: select at least one sales channel for an available store`], pushedStores };
    }
    for (const store of stores) {
      const publicationIds = getSelectedPublicationIds(store);
      if (!publicationIds.length) continue;
      try {
        await api.publishChannels({
          style_number: product.style_number,
          admin_link: String((product as any)[`${store}_admin_link`] || ""),
          store,
          publication_ids: publicationIds,
        });
        pushedStores.push(`${store.toUpperCase()} (${publicationIds.length})`);
      } catch (err: any) {
        if (store === "im" && isPublicationPermissionError(err)) continue;
        failures.push(`${product.style_number} ${cleanSalesChannelError(err, store)}`);
      }
    }
    return { ok: failures.length === 0, failures, pushedStores };
  }

  function adjustTopPrice(field: "retail" | "wholesale", type: "pct" | "add") {
    const amountStr = field === "retail"
      ? (type === "pct" ? retailPctMod : retailAddMod)
      : (type === "pct" ? wholesalePctMod : wholesaleAddMod);
    const amount = Number(amountStr) || 0;
    setBulkPriceDraft(prev => {
      const base = Number(prev[field]) || 0;
      if (base <= 0 && type === "pct") return prev;
      const nextVal = type === "pct"
        ? (base * (1 + amount / 100)).toFixed(2)
        : (base + amount).toFixed(2);
      return { ...prev, [field]: nextVal };
    });
  }

  function adjustRowPrice(product: Product, field: "retail" | "wholesale", type: "pct" | "add") {
    const amountStr = field === "retail"
      ? (type === "pct" ? retailPctMod : retailAddMod)
      : (type === "pct" ? wholesalePctMod : wholesaleAddMod);
    const amount = Number(amountStr) || 0;

    setBulkRowPriceDrafts(prev => {
      const existing = prev[product.style_number]?.[field];
      const base = existing && Number(existing) > 0
        ? Number(existing)
        : (field === "retail" ? (Number(product.tdo_price) || 0) : (getWholesalePrice(product) || 0));

      if (base <= 0) return prev;
      const nextVal = type === "pct"
        ? (base * (1 + amount / 100)).toFixed(2)
        : (base + amount).toFixed(2);

      const current = prev[product.style_number] || { retail: "", wholesale: "" };
      return {
        ...prev,
        [product.style_number]: {
          ...current,
          [field]: nextVal,
        },
      };
    });
  }

  async function pushSelectedBulkToShopify() {
    if (selectedBulkProducts.length === 0) return;
    const defaultValue = bulkSelectedValue.trim();
    const valueForProduct = (product: Product) => {
      const rowValue = bulkRowValues[product.style_number];
      if (rowValue === "__custom__") return (bulkRowCustomDrafts[product.style_number] || "").trim();
      return (rowValue || defaultValue).trim();
    };
    const removeValueForProduct = (product: Product) => (bulkRowRemoveTagValues[product.style_number] || "").trim();
    const targetBulkProducts = bulkPushMode === "tags"
      ? selectedBulkProducts.filter(product => hasBulkValueForProduct(product))
      : selectedBulkProducts;
    if (bulkPushMode === "tags" && targetBulkProducts.length === 0) {
      triggerToast("Select at least one tag action before pushing", "warning", "Bulk Push");
      return;
    }
    const missingValueStyles = bulkPushMode === "tags" ? [] : selectedBulkProducts.filter(product => !hasBulkValueForProduct(product));
    if (missingValueStyles.length) {
      triggerToast("Select a top value or row value for every selected style", "warning", "Bulk Push");
      return;
    }
    setBulkPushing(true);
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    const pricePushDetails: string[] = [];
    let skippedStatusStores = 0;
    try {
      for (const product of targetBulkProducts) {
        const selectedValue = valueForProduct(product);
        if (bulkPushMode === "tags") {
          const selectedTags = parseTagList(selectedValue);
          const currentTags = parseTagList(product.current_target_tags);
          const removeTags = parseTagList(removeValueForProduct(product));
          const removeKeys = new Set(removeTags.map(tagKey));
          const removeAllForRow = Boolean(bulkRowRemoveAllTags[product.style_number]);
          const nextTags = removeAllForRow
            ? []
            : joinUniqueTags([...currentTags, ...selectedTags]).filter(tag => !removeKeys.has(tagKey(tag)));
          const rowStoreSelection = bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection;
          const result = await pushTagDiffToStores(product, currentTags, nextTags, false, undefined, rowStoreSelection);
          if (result.ok) pushedStyles.push(product.style_number);
          else failures.push(...result.failures);
        } else if (bulkPushMode === "price") {
          const price = bulkPriceForProduct(product);
          const retail = Number(price.retail);
          const wholesale = Number(price.wholesale);
          const hasRetail = Number.isFinite(retail) && retail > 0;
          const hasWholesale = Number.isFinite(wholesale) && wholesale > 0;
          if (!hasRetail && !hasWholesale) {
            failures.push(`${product.style_number}: enter retail or wholesale price`);
            continue;
          }
          const result = await pushSavedPriceItem({
            product,
            retail: hasRetail ? retail.toFixed(2) : "",
            wholesale: hasWholesale ? wholesale.toFixed(2) : "",
            faire: hasWholesale ? (wholesale * 1.05).toFixed(2) : "",
            retailEdited: hasRetail,
            wholesaleEdited: hasWholesale,
          });
          const detail = formatPricePushDetails(result);
          if (result.pushedStores.length > 0) {
            pushedStyles.push(product.style_number);
            if (detail) pricePushDetails.push(`${product.style_number}: ${detail}`);
            if (result.failures.length > 0) failures.push(...result.failures);
          } else {
            failures.push(detail ? `${product.style_number}: ${detail}` : `${product.style_number}: no stores could be pushed`);
          }
        } else if (bulkPushMode === "status") {
          const result = await pushStatusToStores(product, selectedValue);
          skippedStatusStores += result.skippedStores.length;
          if (result.pushedStores.length > 0) pushedStyles.push(product.style_number);
          if (!result.ok) failures.push(...result.failures);
        } else if (bulkPushMode === "publishChannels") {
          const result = await publishChannelsToStores(product);
          if (result.pushedStores.length > 0) pushedStyles.push(product.style_number);
          if (!result.ok) failures.push(...result.failures);
        } else {
          const result = await pushSavedCustomLabelItem({ product, label: selectedValue });
          if (result.ok) pushedStyles.push(product.style_number);
          else failures.push(...result.failures);
        }
      }
      if (failures.length === 0) {
        const skippedNote = bulkPushMode === "status" && skippedStatusStores ? ` (${skippedStatusStores} non-draft store statuses skipped)` : "";
        const priceDetailText = bulkPushMode === "price" && pricePushDetails.length ? "\n" + pricePushDetails.join("\n") : "";
        if (bulkPushMode === "price" && pushedStyles.length > 0) fetchProducts();
        triggerToast("Pushed " + pushedStyles.length + " selected style" + (pushedStyles.length === 1 ? "" : "s") + " to Shopify" + skippedNote + priceDetailText, "success", "Bulk Push Success");
        setShowBulkPushModal(false);
      } else if (pushedStyles.length === 0) {
        triggerToast("Bulk push failed:\n" + failures.join("\n"), "error", "Bulk Push Failed");
      } else {
        const priceDetailText = bulkPushMode === "price" && pricePushDetails.length ? "\n" + pricePushDetails.join("\n") : "";
        triggerToast("Pushed " + pushedStyles.length + "; " + failures.length + " issue" + (failures.length === 1 ? "" : "s") + priceDetailText + "\n" + failures.join("\n"), "warning", "Bulk Push Status");
      }
    } finally {
      setBulkPushing(false);
    }
  }

  function singleEditValueForProduct(product: Product) {
    const rowValue = bulkRowValues[product.style_number];
    if (rowValue === "__custom__") return (bulkRowCustomDrafts[product.style_number] || "").trim();
    return (rowValue || bulkSelectedValue).trim();
  }

  function hasSingleEditValueForProduct(product: Product) {
    if (singleEditMode === "price") {
      const price = bulkPriceForProduct(product);
      return Boolean(price.retail || price.wholesale);
    }
    if (singleEditMode === "tags" && (bulkRowRemoveAllTags[product.style_number] || (bulkRowRemoveTagValues[product.style_number] || "").trim())) return true;
    if (singleEditMode === "publishChannels") return hasShopifyStoreLink(product) && selectedSalesChannelCount() > 0;
    if (singleEditMode === "notes") return true;
    if (singleEditMode === "work" || singleEditMode === "access" || singleEditMode === "analytics") return true;
    return Boolean(singleEditValueForProduct(product));
  }

  async function pushSingleStatusGroup(product: Product, group: BulkStatusGroup) {
    const targetStatus = "active";
    if (!hasDraftStatusStore(product, group)) {
      triggerToast("No draft stores found for this style", "warning", "Edit Section");
      return;
    }
    setBulkPushing(true);
    try {
      const result = await pushStatusToStores(product, targetStatus, group);
      if (result.pushedStores.length > 0) {
        triggerToast(`Pushed ${group === "retail" ? "retail" : "wholesale"} active for ${product.style_number}`, result.ok ? "success" : "warning", "Edit Section");
        fetchProducts();
      } else {
        triggerToast(result.failures.join("\n") || "No stores pushed", "error", "Edit Section");
      }
    } finally {
      setBulkPushing(false);
    }
  }

  async function pushSingleEditToShopify(product: Product) {
    if (!hasSingleEditValueForProduct(product)) {
      triggerToast("Select a value for this style", "warning", "Edit Section");
      return;
    }
    const selectedValue = singleEditValueForProduct(product);
    setBulkPushing(true);
    try {
      let failures: string[] = [];
      let pushed = false;
      let detail = "";

      if (singleEditMode === "tags") {
        const currentTags = parseTagList(product.current_target_tags);
        const selectedTags = parseTagList(selectedValue);
        const removeTags = parseTagList(bulkRowRemoveTagValues[product.style_number]);
        const removeKeys = new Set(removeTags.map(tagKey));
        const removeAllForRow = Boolean(bulkRowRemoveAllTags[product.style_number]);
        const nextTags = removeAllForRow
          ? []
          : joinUniqueTags([...currentTags, ...selectedTags]).filter(tag => !removeKeys.has(tagKey(tag)));
        const rowStoreSelection = bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection;
        const result = await pushTagDiffToStores(product, currentTags, nextTags, false, undefined, rowStoreSelection);
        pushed = result.ok;
        failures = result.failures;
      } else if (singleEditMode === "price") {
        const price = bulkPriceForProduct(product);
        const retail = Number(price.retail);
        const wholesale = Number(price.wholesale);
        const hasRetail = Number.isFinite(retail) && retail > 0;
        const hasWholesale = Number.isFinite(wholesale) && wholesale > 0;
        if (!hasRetail && !hasWholesale) {
          failures = [`${product.style_number}: enter retail or wholesale price`];
        } else {
          const result = await pushSavedPriceItem({
            product,
            retail: hasRetail ? retail.toFixed(2) : "",
            wholesale: hasWholesale ? wholesale.toFixed(2) : "",
            faire: hasWholesale ? (wholesale * 1.05).toFixed(2) : "",
            retailEdited: hasRetail,
            wholesaleEdited: hasWholesale,
          });
          detail = formatPricePushDetails(result);
          pushed = result.pushedStores.length > 0;
          failures = result.failures;
        }
      } else if (singleEditMode === "status") {
        const result = await pushStatusToStores(product, selectedValue);
        pushed = result.pushedStores.length > 0;
        failures = result.failures;
      } else if (singleEditMode === "publishChannels") {
        const result = await publishChannelsToStores(product);
        pushed = result.pushedStores.length > 0;
        failures = result.failures;
      } else if (singleEditMode === "googleLabel") {
        const result = await pushSavedCustomLabelItem({ product, label: selectedValue });
        pushed = result.ok;
        failures = result.failures;
      }

      if (pushed && failures.length === 0) {
        triggerToast(`Pushed ${product.style_number} to Shopify${detail ? `\n${detail}` : ""}`, "success", "Edit Section");
        if (singleEditMode === "price") fetchProducts();
      } else if (pushed) {
        triggerToast(`Pushed ${product.style_number} with issues${detail ? `\n${detail}` : ""}\n${failures.join("\n")}`, "warning", "Edit Section");
        if (singleEditMode === "price") fetchProducts();
      } else {
        triggerToast(`Push failed for ${product.style_number}${detail ? `\n${detail}` : ""}\n${failures.join("\n")}`, "error", "Edit Section");
      }
    } finally {
      setBulkPushing(false);
    }
  }
  function getViewsByWindow(p: Product, window: ViewWindow): number {
    if (window === "60d") return (p as any).pageviews_60d ?? 0;
    if (window === "90d") return (p as any).pageviews_90d ?? 0;
    if (window === "12m" || window === "1yr") return (p as any).pageviews_12m ?? (p as any).pageviews_1yr ?? 0;
    return (p as any).pageviews_30d ?? p.page_views_90d ?? 0;
  }

  function getViews(p: Product): number {
    return getViewsByWindow(p, metricWindow);
  }

  function getSold(p: Product): number {
    return getSoldByWindow(p, metricWindow);
  }

  function getSoldByWindow(p: Product, window: ViewWindow): number {
    if (window === "60d") return (p as any).units_sold_60d ?? 0;
    if (window === "90d") return (p as any).units_sold_90d ?? 0;
    if (window === "12m" || window === "1yr") return (p as any).units_sold_12m ?? (p as any).sold_12 ?? 0;
    return (p as any).units_sold_30d ?? p.units_sold_90d ?? 0;
  }

  function getRetailSold(p: Product): number {
    if (metricWindow === "60d") return (p as any).merch_sold_60 ?? 0;
    if (metricWindow === "90d") return (p as any).merch_sold_90 ?? 0;
    if (metricWindow === "12m") return (p as any).merch_sold_12m ?? 0;
    return (p as any).merch_sold_30 ?? (p as any).merch_sold ?? 0;
  }

  function getConversionRate(p: Product): number {
    const sold = getSoldByWindow(p, metricWindow);
    const views = getViewsByWindow(p, metricWindow);
    if (!views || views <= 0) return 0;
    return (sold / views) * 100;
  }

  function getReturnNoByWindow(p: Product, window: ViewWindow): number {
    if (window === "60d") return (p as any).returns_60d ?? (p as any).units_returned_60d ?? 0;
    if (window === "90d") return (p as any).returns_90d ?? (p as any).units_returned_90d ?? 0;
    if (window === "12m" || window === "1yr") return (p as any).returns_12m ?? (p as any).units_returned_12m ?? 0;
    return (p as any).returns_30d ?? (p as any).units_returned_30d ?? 0;
  }

  function getReturnNo(p: Product): number {
    return getReturnNoByWindow(p, metricWindow);
  }

  function getReturnRate(p: Product): number {
    const asNumber = (value: unknown): number | null => {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    };
    const fromRate = (...candidates: unknown[]): number | null => {
      for (const value of candidates) {
        const n = asNumber(value);
        if (n !== null) return n;
      }
      return null;
    };
    const fromCount = (returnsValue: unknown, soldValue: unknown): number | null => {
      const ret = asNumber(returnsValue);
      const sold = asNumber(soldValue);
      if (ret === null) return null;
      if (sold === null || sold <= 0) return 0;
      return (ret / sold) * 100;
    };

    if (metricWindow === "60d") {
      return (
        fromRate((p as any).return_rate_60d, (p as any).returns_rate_60d, (p as any).return_rate_90d)
        ?? fromCount((p as any).returns_60d ?? (p as any).units_returned_60d ?? (p as any).refunds_60d, (p as any).units_sold_60d)
        ?? 0
      );
    }
    if (metricWindow === "90d") {
      return (
        fromRate((p as any).return_rate_90d, (p as any).returns_rate_90d)
        ?? fromCount((p as any).returns_90d ?? (p as any).units_returned_90d ?? (p as any).refunds_90d, (p as any).units_sold_90d)
        ?? 0
      );
    }
    if (metricWindow === "12m") {
      return (
        fromRate((p as any).return_rate_12m, (p as any).returns_rate_12m)
        ?? fromCount((p as any).returns_12m ?? (p as any).units_returned_12m ?? (p as any).refunds_12m, (p as any).units_sold_12m ?? (p as any).sold_12)
        ?? 0
      );
    }
    return (
      fromRate((p as any).return_rate_30d, (p as any).returns_rate_30d, (p as any).return_rate_90d)
      ?? fromCount((p as any).returns_30d ?? (p as any).units_returned_30d ?? (p as any).refunds_30d, (p as any).units_sold_30d)
      ?? 0
    );
  }

  async function loadLivePageviews(style: string, window: ViewWindow) {
    const res = await api.getProductPageviewsForStyle(style, windowDays(window), true) as any;
    const daily = normalizeDailyPageviews(res?.data || res || [], windowDays(window));
    const liveViews = daily.reduce((sum: number, row: any) => sum + Number(row?.pageviews || 0), 0);
    const aggregate90d = Number(res?.total_pageviews_90d || 0);
    const displayViews = window === "90d" && aggregate90d > 0 ? aggregate90d : liveViews;
    setGraphPageviewTotalOverride(displayViews !== liveViews ? displayViews : null);
    const viewsKey = `pageviews_${window}`;
    setProducts(prev => prev.map(product => product.style_number === style
      ? {
        ...product,
        [viewsKey]: displayViews,
        ...(window === "30d" ? { page_views_90d: displayViews } : {}),
      } as Product
      : product
    ));
    return daily;
  }

  async function loadLiveSold(style: string, window: ViewWindow) {
    const res = await api.getDailySold(style, windowDays(window), true) as any;
    return normalizeDailySold(res?.daily || [], windowDays(window));
  }

  async function loadLiveReturns(style: string, window: ViewWindow, expectedTotal?: number | null) {
    const res = await api.getDailyReturns(style, windowDays(window)) as any;
    return normalizeDailyReturns(res?.daily || [], windowDays(window), expectedTotal);
  }
  async function openGraph(style: string, type: "views" | "sold" | "returns" = "views", product?: Product) {
    setGraphStyle(style);
    setGraphType(type);
    setGraphLoading(true);
    setGraphData([]);
    setGraphPageviewTotalOverride(null);
    const expectedReturnsTotal = type === "returns" && product ? getReturnNoByWindow(product, metricWindow) : null;
    setGraphExpectedReturnsTotal(expectedReturnsTotal);
    try {
      if (type === "views") {
        setGraphViewsWindow(metricWindow);
        setGraphData(await loadLivePageviews(style, metricWindow));
      } else if (type === "sold") {
        setGraphSoldWindow(metricWindow);
        setGraphData(await loadLiveSold(style, metricWindow));
      } else {
        setGraphReturnsWindow(metricWindow);
        setGraphData(await loadLiveReturns(style, metricWindow, expectedReturnsTotal));
      }
    } catch (e) {
      console.error("Graph load failed", e);
    }
    setGraphLoading(false);
  }

  async function changeViewsGraphWindow(window: ViewWindow) {
    setGraphViewsWindow(window);
    if (!graphStyle || graphType !== "views") return;
    setGraphLoading(true);
    setGraphData([]);
    setGraphPageviewTotalOverride(null);
    try {
      setGraphData(await loadLivePageviews(graphStyle, window));
    } catch (e) {
      console.error("Graph load failed", e);
    }
    setGraphLoading(false);
  }

  async function changeSoldGraphWindow(window: ViewWindow) {
    setGraphSoldWindow(window);
    if (!graphStyle || graphType !== "sold") return;
    setGraphLoading(true);
    setGraphData([]);
    try {
      setGraphData(await loadLiveSold(graphStyle, window));
    } catch (e) {
      console.error("Graph load failed", e);
    }
    setGraphLoading(false);
  }
  async function changeReturnsGraphWindow(window: ViewWindow) {
    setGraphReturnsWindow(window);
    if (!graphStyle || graphType !== "returns") return;
    setGraphLoading(true);
    setGraphData([]);
    try {
      const product = products.find(item => item.style_number === graphStyle);
      const expectedReturnsTotal = product ? getReturnNoByWindow(product, window) : null;
      setGraphExpectedReturnsTotal(expectedReturnsTotal);
      setGraphData(await loadLiveReturns(graphStyle, window, expectedReturnsTotal));
    } catch (e) {
      console.error("Graph load failed", e);
    }
    setGraphLoading(false);
  }
  function toggleSort(key: string) {
    if (sortKey === key) {
      setSortDir(d => d === "asc" ? "desc" : "asc");
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
    setPage(1);
  }



  function queueTagEdit(product: Product, nextTagsString: string) {
    const nextTags = parseTagList(nextTagsString);
    setSavedTagQueue(prev => {
      const existing = prev[product.style_number];
      const originalTags = existing?.originalTags ?? parseTagList(product.current_target_tags);
      const next = { ...prev };
      if (sameTags(originalTags, nextTags)) {
        delete next[product.style_number];
      } else {
        next[product.style_number] = {
          product: { ...product, current_target_tags: nextTags.join(", ") },
          originalTags,
          currentTags: nextTags,
        };
      }
      return next;
    });
  }

  function saveLocalTagsInBackground(styleNumber: string, tagsString: string) {
    const existingTimer = tagLocalSaveTimers.current[styleNumber];
    if (existingTimer) window.clearTimeout(existingTimer);
    tagLocalSaveTimers.current[styleNumber] = window.setTimeout(() => {
      void api.updateLocalTags(styleNumber, tagsString).catch(e => {
        console.warn("Failed to save local tag draft", e);
      });
    }, 700);
  }

  const handleAddTagToProduct = async (product: any, newTag: string) => {
    const cleanTag = newTag.trim();
    if (!cleanTag) return;
    const currentTags = parseTagList(product.current_target_tags);
    if (currentTags.some(t => t.toLowerCase() === cleanTag.toLowerCase())) {
      return; // Already exists
    }
    const updatedTagsList = [...currentTags, cleanTag];
    const newTagsString = updatedTagsList.join(", ");
    setProducts(prev => prev.map(p => p.style_number === product.style_number ? { ...p, current_target_tags: newTagsString } : p));
    queueTagEdit(product, newTagsString);
    saveLocalTagsInBackground(product.style_number, newTagsString);
  };

  const handleRemoveTagFromProduct = async (product: any, tagToRemove: string) => {
    const currentTags = parseTagList(product.current_target_tags);
    const updatedTagsList = currentTags.filter(t => t.toLowerCase() !== tagToRemove.toLowerCase());
    const newTagsString = updatedTagsList.join(", ");
    setProducts(prev => prev.map(p => p.style_number === product.style_number ? { ...p, current_target_tags: newTagsString } : p));
    queueTagEdit(product, newTagsString);
    saveLocalTagsInBackground(product.style_number, newTagsString);
  };

  async function pushTagDiffToStores(
    product: Product,
    originalTags: string[],
    currentTags: string[],
    allowFullAddWhenUnchanged = false,
    onProgress?: (done: number, total: number, label: string, succeeded?: boolean) => void,
    storeSelection: BulkTagStoreSelection = "all",
  ): Promise<{ ok: boolean; failures: string[]; pushedStores: string[] }> {
    let { added, removed } = diffTags(originalTags, currentTags);
    if (!added.length && !removed.length && allowFullAddWhenUnchanged) {
      added = currentTags;
    }
    if (!added.length && !removed.length) {
      return { ok: false, failures: [`${product.style_number}: no tag edits to push`], pushedStores: [] };
    }

    const stores = STORES.filter(store =>
      (storeSelection === "all" || storeSelection === store) &&
      (!!(product as any)[`${store}_product_id`] || !!(product as any)[`${store}_admin_link`])
    );
    if (!stores.length) {
      const target = storeSelection === "all" ? "Shopify" : STORE_LABELS[storeSelection];
      return { ok: false, failures: [`${product.style_number}: no ${target} store link found`], pushedStores: [] };
    }

    const failures: string[] = [];
    const pushedStores: string[] = [];
    let processedStores = 0;
    onProgress?.(0, stores.length, "Starting Shopify push");
    for (const store of stores) {
      const adminLink = (product as any)[`${store}_admin_link`] || "";
      let storeSucceeded = false;
      try {
        if (added.length) {
          await api.pushTag({
            style_number: product.style_number,
            admin_link: adminLink,
            action: "add",
            tag: added.join(", "),
            store,
          });
        }
        if (removed.length) {
          await api.pushTag({
            style_number: product.style_number,
            admin_link: adminLink,
            action: "remove",
            tag: removed.join(", "),
            store,
          });
        }
        pushedStores.push(STORE_LABELS[store]);
      } catch (err: any) {
        let errorMsg = err.message || "Unknown error";
        if (errorMsg.includes("404")) {
          errorMsg = "Product not found on store (and search by style failed to resolve a live product)";
        }
        failures.push(`${product.style_number} ${STORE_LABELS[store]}: ${errorMsg}`);
      } finally {
        processedStores += 1;
        onProgress?.(processedStores, stores.length, STORE_LABELS[store], storeSucceeded);
      }
    }
    return { ok: failures.length === 0, failures, pushedStores };
  }

  const handlePushTagsToShopify = async (styleNumber: string, customTagsString?: string, originalTagsOverride?: string[]) => {
    const product = products.find(p => p.style_number === styleNumber);
    if (!product) return;
    const queued = savedTagQueue[styleNumber];
    const tagList = customTagsString !== undefined ? parseTagList(customTagsString) : (queued?.currentTags ?? parseTagList(product.current_target_tags));
    const originalTags = originalTagsOverride ?? queued?.originalTags ?? parseTagList(product.current_target_tags);
    if (!tagList.length && !originalTags.length) { triggerToast("Add at least one tag before pushing", "info"); return; }
    setPushingTagStyle(styleNumber);
    setTagPushStats({ total: 1, pushed: 0, failed: 0 });
    setTagInlinePushProgress({ styleNumber, done: 0, total: 1, label: "Starting Shopify push" });
    try {
      const result = await pushTagDiffToStores(product, originalTags, tagList, true, (done, total, label, succeeded) => {
        setTagInlinePushProgress({ styleNumber, done, total, label });
        if (done === 0) {
          setTagPushStats({ total, pushed: 0, failed: 0 });
        } else {
          setTagPushStats(prev => ({
            total,
            pushed: prev.pushed + (succeeded ? 1 : 0),
            failed: prev.failed + (succeeded === false ? 1 : 0),
          }));
        }
      });
      const successes = result.pushedStores;
      const failures = result.failures.map(f => f.replace(`${styleNumber} `, ""));
      if (failures.length === 0) {
        setSavedTagQueue(prev => {
          const next = { ...prev };
          delete next[styleNumber];
          return next;
        });
        triggerToast(`Tags pushed successfully to Shopify stores: ${successes.join(", ")}`, "success", "Push Success");
      } else if (successes.length === 0) {
        triggerToast(`Failed to push tags to Shopify:\n\n${failures.join("\n")}`, "error", "Push Failed");
      } else {
        triggerToast(`Succeeded: ${successes.join(", ")}\n\nFailed:\n${failures.join("\n")}`, "warning", "Push Status");
      }
    } catch (e: any) {
      triggerToast(`Failed: ${e.message || "Push error"}`, "error");
    } finally {
      setPushingTagStyle(null);
      setTagInlinePushProgress(null);
    }
  };

  function removeSavedTag(styleNumber: string) {
    setSavedTagQueue(prev => {
      const next = { ...prev };
      delete next[styleNumber];
      return next;
    });
  }

  async function pushSavedTagsToShopify() {
    const items = Object.values(savedTagQueue);
    if (items.length === 0) return;
    setPushingTagStyle("__bulk__");
    setTagPushStats({ total: items.length, pushed: 0, failed: 0 });
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    let skippedStatusStores = 0;
    try {
      for (const item of items) {
        setPushingTagStyle(item.product.style_number);
        const result = await pushTagDiffToStores(item.product, item.originalTags, item.currentTags);
        if (result.ok) {
          pushedStyles.push(item.product.style_number);
          removeSavedTag(item.product.style_number);
          setTagPushStats(stats => ({ ...stats, pushed: stats.pushed + 1 }));
        } else {
          failures.push(...result.failures);
          setTagPushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (pushedStyles.length > 0) {
        fetchProducts();
      }

      if (failures.length === 0) {
        triggerToast(`Pushed ${pushedStyles.length} Shopify tag update${pushedStyles.length === 1 ? "" : "s"}.`, "success", "Tag Push Success");
      } else if (pushedStyles.length === 0) {
        triggerToast(`Failed to push Shopify tags:\n${failures.join("\n")}`, "error", "Tag Push Failed");
      } else {
        triggerToast(`Pushed ${pushedStyles.length} tag update${pushedStyles.length === 1 ? "" : "s"}; ${failures.length} failed:\n${failures.join("\n")}`, "warning", "Tag Push Status");
      }
    } finally {
      setPushingTagStyle(null);
    }
  };

  function getCustomLabelValue(p: Product): string {
    return String((p as any).google_shopping_label_0 ?? "").trim();
  }

  function getRowCustomLabelDraft(p: Product): string {
    return rowCustomLabelDrafts[p.style_number] ?? savedCustomLabelQueue[p.style_number]?.label ?? getCustomLabelValue(p);
  }

  function updateRowCustomLabelDraft(p: Product, value: string) {
    setRowCustomLabelDrafts(prev => ({ ...prev, [p.style_number]: value }));
  }
  function saveRowCustomLabel(p: Product) {
    const original = getCustomLabelValue(p);
    const nextLabel = getRowCustomLabelDraft(p).trim();
    if (!nextLabel) {
      triggerToast(`Enter google_shopping_label_0 for ${p.style_number}`, "warning", "Label Required");
      return;
    }
    if (nextLabel === original) {
      removeSavedCustomLabel(p.style_number);
      setRowCustomLabelDrafts(prev => {
        const next = { ...prev };
        delete next[p.style_number];
        return next;
      });
      triggerToast(`No google_shopping_label_0 change for ${p.style_number}`, "info", "No Change");
      return;
    }
    setSavedCustomLabelQueue(prev => ({
      ...prev,
      [p.style_number]: { product: { ...p, google_shopping_label_0: nextLabel } as Product, label: nextLabel },
    }));
    triggerToast(`Saved google_shopping_label_0 edit for ${p.style_number}`, "success", "Label Saved");
  }

  function revertRowCustomLabel(p: Product) {
    setRowCustomLabelDrafts(prev => {
      const next = { ...prev };
      delete next[p.style_number];
      return next;
    });
    removeSavedCustomLabel(p.style_number);
    triggerToast(`Reverted ${p.style_number} google_shopping_label_0 edit`, "info", "Label Reverted");
  }

  function removeSavedCustomLabel(styleNumber: string) {
    setSavedCustomLabelQueue(prev => {
      const next = { ...prev };
      delete next[styleNumber];
      return next;
    });
  }

  async function pushSavedCustomLabelItem(item: SavedCustomLabelItem): Promise<{ ok: boolean; failures: string[] }> {
    const p = item.product;
    const label = item.label.trim();
    if (!label) {
      return { ok: false, failures: [`${p.style_number}: google_shopping_label_0 is empty`] };
    }
    const stores: PushStore[] = ["tdo", "wdo", "kos", "im"].filter(store =>
      Boolean((p as any)[`${store}_admin_link`])
    ) as PushStore[];
    if (stores.length === 0) {
      return { ok: false, failures: [`${p.style_number}: no connected Shopify stores`] };
    }

    const failures: string[] = [];
    for (const store of stores) {
      try {
        await api.pushCustomGoogleLabel({
          style_number: p.style_number,
          admin_link: (p as any)[`${store}_admin_link`] || "",
          label,
          store,
        }) as any;
      } catch (err: any) {
        failures.push(`${p.style_number} ${STORE_LABELS[store]}: ${err?.message || "update failed"}`);
      }
    }
    return { ok: failures.length === 0, failures };
  }

  async function pushSavedCustomLabelsToShopify() {
    const items = Object.values(savedCustomLabelQueue);
    if (items.length === 0) return;
    setPushingCustomLabelStyle("__bulk__");
    setCustomLabelPushStats({ total: items.length, pushed: 0, failed: 0 });
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    let skippedStatusStores = 0;
    try {
      for (const item of items) {
        setPushingCustomLabelStyle(item.product.style_number);
        const result = await pushSavedCustomLabelItem(item);
        if (result.ok) {
          pushedStyles.push(item.product.style_number);
          removeSavedCustomLabel(item.product.style_number);
          setRowCustomLabelDrafts(prev => { const next = { ...prev }; delete next[item.product.style_number]; return next; });
          setProducts(prev => prev.map(p => p.style_number === item.product.style_number ? ({ ...p, google_shopping_label_0: item.label } as Product) : p));
          setCustomLabelPushStats(stats => ({ ...stats, pushed: stats.pushed + 1 }));
        } else {
          failures.push(...result.failures);
          setCustomLabelPushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (failures.length === 0) {
        triggerToast(`Pushed ${pushedStyles.length} google_shopping_label_0 update${pushedStyles.length === 1 ? "" : "s"}.`, "success", "Google Label Push Success");
      } else if (pushedStyles.length === 0) {
        triggerToast(`Failed to push google_shopping_label_0:\n${failures.join("\n")}`, "error", "Google Label Push Failed");
      } else {
        triggerToast(`Pushed ${pushedStyles.length} google_shopping_label_0 update${pushedStyles.length === 1 ? "" : "s"}; ${failures.length} failed:\n${failures.join("\n")}`, "warning", "Google Label Push Status");
      }
    } finally {
      setPushingCustomLabelStyle(null);
    }
  }


  async function pushRowCustomLabelToShopify(p: Product) {
    const item = savedCustomLabelQueue[p.style_number];
    if (!item) {
      triggerToast(`Save ${p.style_number} google_shopping_label_0 before pushing`, "warning", "Save Required");
      return;
    }
    const draft = getRowCustomLabelDraft(p).trim();
    if (draft !== item.label) {
      triggerToast(`Save the latest google_shopping_label_0 edit for ${p.style_number} before pushing`, "warning", "Save Required");
      return;
    }
    setPushingCustomLabelStyle(p.style_number);
    try {
      const result = await pushSavedCustomLabelItem(item);
      if (result.ok) {
        removeSavedCustomLabel(p.style_number);
        setRowCustomLabelDrafts(prev => { const next = { ...prev }; delete next[p.style_number]; return next; });
        setProducts(prev => prev.map(product => product.style_number === p.style_number ? ({ ...product, google_shopping_label_0: item.label } as Product) : product));
        triggerToast(`Pushed google_shopping_label_0 for ${p.style_number} to Shopify`, "success", "Push Success");
        fetchProducts();
      } else {
        triggerToast(`Failed to push google_shopping_label_0 for ${p.style_number}:\n${result.failures.join("\n")}`, "error", "Push Failed");
      }
    } finally {
      setPushingCustomLabelStyle(null);
    }
  }
  function applyDatePreset(preset: Exclude<typeof datePreset, null | "custom">) {
    const now = new Date();
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    let from = "", to = fmt(now);
    if (preset === "24h") { const d = new Date(now); d.setDate(d.getDate() - 1); from = fmt(d); }
    else if (preset === "7d") { const d = new Date(now); d.setDate(d.getDate() - 6); from = fmt(d); }
    else if (preset === "30d") { const d = new Date(now); d.setDate(d.getDate() - 29); from = fmt(d); }
    else if (preset === "60d") { const d = new Date(now); d.setDate(d.getDate() - 59); from = fmt(d); }
    else if (preset === "90d") { const d = new Date(now); d.setDate(d.getDate() - 89); from = fmt(d); }
    else if (preset === "mtd") from = fmt(new Date(now.getFullYear(), now.getMonth(), 1));
    else if (preset === "ytd") from = fmt(new Date(now.getFullYear(), 0, 1));
    setDateFrom(from); setDateTo(to);
    setDatePreset(preset);
  }

  function clearDateFilter() {
    setDateFrom(""); setDateTo(""); setDatePreset(null);
  }

  function money(value: unknown): string {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? `$${n.toFixed(2)}` : "-";
  }

  function getWholesalePrice(p: Product): number | null {
    const candidates = ["wdo", "kos"]
      .map(store => Number((p as any)[`${store}_price`]))
      .filter(price => Number.isFinite(price) && price > 0);
    if (candidates.length > 0) return Math.min(...candidates);

    const im = Number((p as any).im_price);
    return Number.isFinite(im) && im > 0 ? im : null;
  }

  function priceInputValue(value: unknown): string {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n.toFixed(2) : "";
  }

  function getRowPriceDraft(p: Product) {
    return rowPriceDrafts[p.style_number] || {
      retail: priceInputValue(p.tdo_price),
      wholesale: priceInputValue(getWholesalePrice(p)),
    };
  }

  function updateRowPriceDraft(p: Product, key: "retail" | "wholesale", value: string) {
    const current = getRowPriceDraft(p);
    setRowPriceDrafts(prev => ({
      ...prev,
      [p.style_number]: {
        retail: current.retail,
        wholesale: current.wholesale,
        [key]: value,
      },
    }));
  }

  function normalizeRowPrices(p: Product): { retail: number | null; wholesale: number | null; retailText: string; wholesaleText: string } | null {
    const draft = getRowPriceDraft(p);
    const retail = Number(draft.retail);
    const wholesale = Number(draft.wholesale);
    const hasRetail = Number.isFinite(retail) && retail > 0;
    const hasWholesale = Number.isFinite(wholesale) && wholesale > 0;
    if (!hasRetail && !hasWholesale) {
      triggerToast(`Enter a valid retail or wholesale price for ${p.style_number}`, "error", "Invalid Price");
      return null;
    }
    return {
      retail: hasRetail ? retail : null,
      wholesale: hasWholesale ? wholesale : null,
      retailText: hasRetail ? retail.toFixed(2) : "",
      wholesaleText: hasWholesale ? wholesale.toFixed(2) : "",
    };
  }
  function saveRowPrices(p: Product): boolean {
    const normalized = normalizeRowPrices(p);
    if (!normalized) return false;
    const faireText = normalized.wholesale != null ? (normalized.wholesale * 1.05).toFixed(2) : "";
    const originalRetailText = priceInputValue(p.tdo_price);
    const originalWholesaleText = priceInputValue(getWholesalePrice(p));
    const existingSaved = savedPriceQueue[p.style_number];
    const retailEdited = normalized.retailText !== "" && normalized.retailText !== originalRetailText;
    const wholesaleEdited = normalized.wholesaleText !== "" && normalized.wholesaleText !== originalWholesaleText;
    const shouldPushRetail = retailEdited || (Boolean(existingSaved?.retailEdited) && normalized.retailText !== "");
    const shouldPushWholesale = wholesaleEdited || (Boolean(existingSaved?.wholesaleEdited) && normalized.wholesaleText !== "");
    if (!shouldPushRetail && !shouldPushWholesale) {
      removeSavedPrice(p.style_number);
      triggerToast(`No price edits to save for ${p.style_number}`, "info", "Prices Unchanged");
      return false;
    }
    const savedProduct = {
      ...p,
      tdo_price: normalized.retail ?? p.tdo_price,
      wdo_price: normalized.wholesale ?? (p as any).wdo_price,
      kos_price: normalized.wholesale ?? (p as any).kos_price,
      im_price: normalized.wholesale ?? (p as any).im_price,
      faire_price: faireText ? Number(faireText) : (p as any).faire_price,
    } as Product;
    setRowPriceDrafts(prev => ({
      ...prev,
      [p.style_number]: {
        retail: normalized.retailText,
        wholesale: normalized.wholesaleText,
      },
    }));
    setSavedPriceQueue(prev => ({
      ...prev,
      [p.style_number]: {
        product: savedProduct,
        retail: normalized.retailText,
        wholesale: normalized.wholesaleText,
        faire: faireText,
        retailEdited: shouldPushRetail,
        wholesaleEdited: shouldPushWholesale,
      },
    }));
    const savedParts = [shouldPushRetail ? "retail" : "", shouldPushWholesale ? "wholesale" : ""].filter(Boolean).join(" + ");
    triggerToast(`Saved ${p.style_number} ${savedParts} to the top push list`, "success", "Prices Saved");
    return true;
  }
  function removeSavedPrice(styleNumber: string) {
    setSavedPriceQueue(prev => {
      const next = { ...prev };
      delete next[styleNumber];
      return next;
    });
  }

  function revertRowPrices(p: Product) {
    setRowPriceDrafts(prev => {
      const next = { ...prev };
      delete next[p.style_number];
      return next;
    });
    removeSavedPrice(p.style_number);
    triggerToast(`Reverted ${p.style_number} price edits`, "info", "Prices Reverted");
  }

  function commitPushedPrice(item: SavedPriceItem) {
    const styleNumber = item.product.style_number;
    const retail = Number(item.retail);
    const wholesale = Number(item.wholesale);
    setProducts(prev => prev.map(product => product.style_number === styleNumber
      ? ({
        ...product,
        tdo_price: Number.isFinite(retail) && retail > 0 ? retail : product.tdo_price,
        wdo_price: Number.isFinite(wholesale) && wholesale > 0 ? wholesale : (product as any).wdo_price,
        kos_price: Number.isFinite(wholesale) && wholesale > 0 ? wholesale : (product as any).kos_price,
        im_price: Number.isFinite(wholesale) && wholesale > 0 ? wholesale : (product as any).im_price,
      } as Product)
      : product
    ));
    setRowPriceDrafts(prev => {
      const next = { ...prev };
      delete next[styleNumber];
      return next;
    });
    removeSavedPrice(styleNumber);
  }

  type PricePushResult = { ok: boolean; failures: string[]; pushedStores: string[]; skippedStores: string[] };

  function formatPricePushDetails(result: PricePushResult): string {
    const lines: string[] = [];
    if (result.pushedStores.length) lines.push(`Pushed: ${result.pushedStores.join(", ")}`);
    if (result.skippedStores.length) lines.push(`Skipped: ${result.skippedStores.join(", ")}`);
    if (result.failures.length) lines.push(`Failed: ${result.failures.join("; ")}`);
    return lines.join("\n");
  }

  async function pushSavedPriceItem(item: SavedPriceItem): Promise<PricePushResult> {
    const p = item.product;
    const retail = Number(item.retail);
    const wholesale = Number(item.wholesale);
    const hasRetail = item.retailEdited && Number.isFinite(retail) && retail > 0;
    const hasWholesale = item.wholesaleEdited && Number.isFinite(wholesale) && wholesale > 0;
    if (!hasRetail && !hasWholesale) {
      return { ok: false, failures: [`${p.style_number}: no edited retail or wholesale price to push`], pushedStores: [], skippedStores: [] };
    }

    const failures: string[] = [];
    const pushedStores: string[] = [];
    const skippedStores: string[] = [];
    for (const store of ["tdo", "wdo", "kos", "im"] as PushStore[]) {
      const isRetailStore = store === "tdo";
      const priceAvailable = isRetailStore ? hasRetail : hasWholesale;
      const adminLink = (p as any)[`${store}_admin_link`] || "";
      if (!priceAvailable) {
        const wasEdited = isRetailStore ? item.retailEdited : item.wholesaleEdited;
        skippedStores.push(
          wasEdited
            ? `${STORE_LABELS[store]} ${isRetailStore ? "retail" : "wholesale"} price unavailable`
            : `${STORE_LABELS[store]} not changed`
        );
        continue;
      }
      if (!adminLink) {
        skippedStores.push(`${STORE_LABELS[store]} not connected`);
        continue;
      }

      const newPrice = isRetailStore ? retail.toFixed(2) : wholesale.toFixed(2);
      try {
        await api.pushPrice({
          style_number: p.style_number,
          admin_link: adminLink,
          new_price: newPrice,
          store,
        }) as any;
        pushedStores.push(`${STORE_LABELS[store]} $${newPrice}`);
      } catch (err: any) {
        failures.push(`${STORE_LABELS[store]} $${newPrice} (Error: ${err?.message || "update failed"})`);
      }
    }

    return { ok: pushedStores.length > 0 && failures.length === 0, failures, pushedStores, skippedStores };
  }
  async function pushSavedFairePriceItem(item: SavedPriceItem): Promise<{ ok: boolean; failures: string[] }> {
    const p = item.product;
    const retail = Number(item.retail);
    const faire = Number(item.faire);
    if (!Number.isFinite(faire) || faire <= 0) {
      return { ok: false, failures: [`${p.style_number}: invalid Faire price`] };
    }

    try {
      await api.pushFairePrice({
        style_number: p.style_number,
        new_price: item.faire,
        retail_price: Number.isFinite(retail) && retail > 0 ? item.retail : undefined,
      }) as any;
      return { ok: true, failures: [] };
    } catch (err: any) {
      return { ok: false, failures: [`Faire $${item.faire} (Error: ${err?.message || "update failed"})`] };
    }
  }

  async function pushSavedPricesToShopify() {
    const items = Object.values(savedPriceQueue);
    if (items.length === 0) return;
    setPricePushTarget("shopify");
    setPushingPriceStyle("__bulk__");
    setPricePushStats({ total: items.length, pushed: 0, failed: 0 });
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    const pushDetails: string[] = [];
    try {
      for (const item of items) {
        setPushingPriceStyle(item.product.style_number);
        const result = await pushSavedPriceItem(item);
        const detail = formatPricePushDetails(result);
        if (result.pushedStores.length > 0) {
          pushedStyles.push(item.product.style_number);
          if (detail) pushDetails.push(`${item.product.style_number}: ${detail}`);
          commitPushedPrice(item);
          setPricePushStats(stats => ({ ...stats, pushed: stats.pushed + 1 }));
          if (result.failures.length > 0) failures.push(...result.failures);
        } else {
          failures.push(detail ? `${item.product.style_number}: ${detail}` : `${item.product.style_number}: no stores could be pushed`);
          setPricePushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (pushedStyles.length > 0) {
        fetchProducts();
      }

      const detailText = pushDetails.length ? `\n${pushDetails.join("\n")}` : "";
      if (failures.length === 0) {
        triggerToast(`Pushed ${pushedStyles.length} Shopify price update${pushedStyles.length === 1 ? "" : "s"}. Faire is separate.${detailText}`, "success", "Shopify Push Success");
      } else if (pushedStyles.length === 0) {
        triggerToast(`Failed to push Shopify prices:\n${failures.join("\n")}`, "error", "Shopify Push Failed");
      } else {
        triggerToast(`Pushed ${pushedStyles.length} Shopify update${pushedStyles.length === 1 ? "" : "s"}; ${failures.length} issue${failures.length === 1 ? "" : "s"}.${detailText}\n${failures.join("\n")}`, "warning", "Shopify Push Status");
      }
    } finally {
      setPushingPriceStyle(null);
      setPricePushTarget(null);
    }
  }
  async function pushSavedPricesToFaire() {
    const items = Object.values(savedPriceQueue);
    if (items.length === 0) return;
    setPricePushTarget("faire");
    setPushingPriceStyle("__faire__");
    setPricePushStats({ total: items.length, pushed: 0, failed: 0 });
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    let skippedStatusStores = 0;
    try {
      for (const item of items) {
        setPushingPriceStyle(item.product.style_number);
        const result = await pushSavedFairePriceItem(item);
        if (result.ok) {
          pushedStyles.push(item.product.style_number);
          setPricePushStats(stats => ({ ...stats, pushed: stats.pushed + 1 }));
        } else {
          failures.push(...result.failures);
          setPricePushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (failures.length === 0) {
        triggerToast(`Pushed ${pushedStyles.length} Faire price update${pushedStyles.length === 1 ? "" : "s"}`, "success", "Faire Push Success");
      } else if (pushedStyles.length === 0) {
        triggerToast(`Failed to push Faire prices:\n${failures.join("\n")}`, "error", "Faire Push Failed");
      } else {
        triggerToast(`Pushed ${pushedStyles.length} Faire update${pushedStyles.length === 1 ? "" : "s"}; ${failures.length} failed:\n${failures.join("\n")}`, "warning", "Faire Push Status");
      }
    } finally {
      setPushingPriceStyle(null);
      setPricePushTarget(null);
    }
  }

  async function pushRowPricesToShopify(p: Product) {
    const item = savedPriceQueue[p.style_number];
    if (!item) {
      triggerToast(`Save ${p.style_number} before pushing to Shopify`, "warning", "Save Required");
      return;
    }
    const draft = getRowPriceDraft(p);
    if (draft.retail !== item.retail || draft.wholesale !== item.wholesale) {
      triggerToast(`Save the latest price edit for ${p.style_number} before pushing`, "warning", "Save Required");
      return;
    }
    setPushingPriceStyle(p.style_number);
    try {
      const result = await pushSavedPriceItem(item);
      const detail = formatPricePushDetails(result);
      if (result.pushedStores.length > 0) {
        commitPushedPrice(item);
        triggerToast(`Pushed prices for ${p.style_number}\n${detail}`, result.failures.length ? "warning" : "success", result.failures.length ? "Push Partial" : "Push Success");
        fetchProducts();
      } else {
        triggerToast(`Could not push prices for ${p.style_number}${detail ? `\n${detail}` : ""}`, "error", "Push Failed");
      }
    } finally {
      setPushingPriceStyle(null);
      setPricePushTarget(null);
    }
  }
  function openRowPricePush(p: Product, priceDirty: boolean, priceQueued: boolean) {
    if (!priceQueued || priceDirty) {
      const saved = saveRowPrices(p);
      if (!saved) return;
    }
    setShowSavedPriceQueue(true);
  }

  async function openPricePlanner(p: Product) {
    const tdo = Number(p.tdo_price);
    const wdo = Number((p as any).wdo_price);
    const kos = Number((p as any).kos_price);
    const im = Number((p as any).im_price);
    const wholesale = getWholesalePrice(p);
    const tdoSuggested = Math.max(
      Number.isFinite(tdo) && tdo > 0 ? tdo : 0,
      wholesale || 0,
    );

    setPlannerMsg("");
    setPendingPush(null);
    setPricePlannerProduct(p);
    setPlannerExactPrices({
      tdo: Number.isFinite(tdo) && tdo > 0 ? tdo : null,
      wdo: Number.isFinite(wdo) && wdo > 0 ? wdo : null,
      kos: Number.isFinite(kos) && kos > 0 ? kos : null,
      im: Number.isFinite(im) && im > 0 ? im : null,
      faire: null,
    });
    setPlannedPrices({
      tdo: tdoSuggested ? tdoSuggested.toFixed(2) : "",
      wdo: wholesale ? wholesale.toFixed(2) : "",
      kos: wholesale ? wholesale.toFixed(2) : "",
      im: wholesale ? wholesale.toFixed(2) : "",
      faire: wholesale ? (wholesale * 1.05).toFixed(2) : "",
    });

    try {
      const faireCard = await api.getProductCard(p.style_number, "faire") as any;
      const fairePrice = Number(faireCard?.retail_price || faireCard?.store_price);
      if (Number.isFinite(fairePrice) && fairePrice > 0) {
        setPlannerExactPrices(prev => ({ ...prev, faire: fairePrice }));
      }
    } catch {
      setPlannerExactPrices(prev => ({ ...prev, faire: null }));
    }
  }

  function requestPushConfirmation(store: PushStore) {
    if (!pricePlannerProduct) return;
    const newPrice = plannedPrices[store];
    if (!newPrice) return;
    const numericPrice = Number(newPrice);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      setPlannerMsg(`Failed: Enter a valid ${STORE_LABELS[store]} price before pushing`);
      return;
    }
    setPlannerMsg("");
    setPendingPush({
      label: STORE_LABELS[store],
      stores: [store],
      prices: { [store]: numericPrice.toFixed(2) },
    });
  }

  function requestPushGroupConfirmation(label: string, stores: PushStore[], priceKey: PushStore) {
    if (!pricePlannerProduct) return;
    const basePrice = plannedPrices[priceKey];
    const numericPrice = Number(basePrice);
    if (!basePrice || !Number.isFinite(numericPrice) || numericPrice <= 0) {
      setPlannerMsg(`Failed: Enter a valid ${label} price before pushing`);
      return;
    }
    const validStores = stores.filter(store =>
      store === "faire" || Boolean((pricePlannerProduct as any)[`${store}_admin_link`])
    );
    if (validStores.length === 0) {
      setPlannerMsg(`Failed: No connected stores available for ${label}`);
      return;
    }
    setPlannerMsg("");
    setPendingPush({
      label,
      stores: validStores,
      prices: Object.fromEntries(validStores.map(store => [store, numericPrice.toFixed(2)])) as Partial<Record<PushStore, string>>,
    });
  }

  function requestRetailWholesaleConfirmation() {
    if (!pricePlannerProduct) return;
    const retail = Number(plannedPrices.tdo);
    const wholesale = Number(plannedPrices.wdo);
    if (!Number.isFinite(retail) || retail <= 0) {
      setPlannerMsg("Failed: Enter a valid Retail price before pushing");
      return;
    }
    if (!Number.isFinite(wholesale) || wholesale <= 0) {
      setPlannerMsg("Failed: Enter a valid Wholesale price before pushing");
      return;
    }
    const stores: PushStore[] = ["tdo", "wdo", "kos", "im"].filter(store =>
      Boolean((pricePlannerProduct as any)[`${store}_admin_link`])
    ) as PushStore[];
    if (stores.length === 0) {
      setPlannerMsg("Failed: No connected Shopify stores available");
      return;
    }
    setPlannerMsg("");
    setPendingPush({
      label: "Retail + Wholesale",
      stores,
      prices: Object.fromEntries(stores.map(store => [
        store,
        store === "tdo" ? retail.toFixed(2) : wholesale.toFixed(2),
      ])) as Partial<Record<PushStore, string>>,
    });
  }

  async function pushPlannedPrice(store: PushStore, priceOverride?: string) {
    if (!pricePlannerProduct) return;
    const newPrice = priceOverride || plannedPrices[store];
    if (!newPrice) return;
    setPushingPriceStore(store);
    setPlannerMsg("");
    try {
      const res = store === "faire"
        ? await api.pushFairePrice({ style_number: pricePlannerProduct.style_number, new_price: newPrice }) as any
        : await api.pushPrice({
          style_number: pricePlannerProduct.style_number,
          admin_link: (pricePlannerProduct as any)[`${store}_admin_link`] || "",
          new_price: newPrice,
          store,
        }) as any;
      const pushedPrice = Number(newPrice);
      if (Number.isFinite(pushedPrice) && pushedPrice > 0) {
        setPlannerExactPrices(prev => ({ ...prev, [store]: pushedPrice }));
        setPricePlannerProduct(prev => prev ? ({ ...prev, [`${store}_price`]: pushedPrice } as Product) : prev);
      }
      setPlannerMsg(`Success: ${STORE_LABELS[store]} ${res?.message || "price updated"}`);
      setPendingPush(null);
      fetchProducts();
    } catch (e: any) {
      setPlannerMsg(`Failed: ${e?.message || `${STORE_LABELS[store]} update failed`}`);
    } finally {
      setPushingPriceStore(null);
    }
  }

  function sortArrow(k: string) {
    if (sortKey !== k) return <span className="text-dark-text3">-</span>;
    const Icon = sortDir === "asc" ? ChevronDown : ChevronUp;
    return <Icon size={11} className="inline-block text-indigo-400" />;
  }
  function SortTh({ k, label, className, style, dataCol, title }: { k: string; label: string; className?: string; style?: any; dataCol?: ProductColumnKey; title?: string }) {
    const active = sortKey === k;
    return (
      <th data-col={dataCol} className={`sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium cursor-pointer select-none border-b border-dark-border ${className || ""}`}
        style={style}
        title={title}
        onClick={() => toggleSort(k)}>
        <span className={`${TH_PILL} ${active ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200" : ""} hover:bg-indigo-500/20`}>
          {label} <span className="opacity-70">{sortArrow(k)}</span>
        </span>
      </th>
    );
  }
  function ColumnOrderedTr({ children, ...props }: any) {
    const activeColumnOrder = columnPresetView === "tag" ? ["bulkEdit", "image", "style", "vendor", "tags"] as ProductColumnKey[] : columnOrder;
    const orderIndex = new Map(activeColumnOrder.map((key, index) => [key, index]));
    const cells = Children.toArray(children).filter(Boolean) as any[];
    const ordered = cells
      .map((child, index) => {
        const key = child?.props?.["data-col"] || child?.props?.dataCol;
        return { child, index, key };
      })
      .sort((a, b) => {
        const ai = orderIndex.has(a.key) ? orderIndex.get(a.key)! : Number.MAX_SAFE_INTEGER;
        const bi = orderIndex.has(b.key) ? orderIndex.get(b.key)! : Number.MAX_SAFE_INTEGER;
        return ai === bi ? a.index - b.index : ai - bi;
      })
      .map(item => item.child);
    return <tr {...props}>{ordered}</tr>;
  }

  const fmtDate = (s: string | null) => s ? new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" }) : "-";
  const fmtPushHistoryTime = (value?: string | null) => {
    if (!value) return "-";
    const normalized = value.includes("T") ? value : value.replace(" ", "T") + "Z";
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
  };

  const pushActionLabel = (action: string) => {
    const labels: Record<string, string> = {
      price_update: "Price",
      google_label_update: "Google Label",
      custom_google_label_update: "Google Label",
      tag_add: "Tag Add",
      tag_remove: "Tag Remove",
      status_update: "Status",
      publish_channels: "Publish Channels",
    };
    return labels[action] || action.replace(/_/g, " ");
  };


  const isFiltering = tab === "issues"
    ? !!(search || vendorFilter !== "all" || channelStatusFilter !== "all")
    : !!(search || vendorFilter !== "all" || approvalFilter !== "all" || inventoryFilter !== "all" || dateFrom || dateTo || includeTags.length || tagPrefixFilter);

  function csvCell(value: unknown): string {
    if (value === null || value === undefined) return "";
    const text = Array.isArray(value) || typeof value === "object" ? JSON.stringify(value) : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  async function exportProductsCsv() {
    if (selectedExportColumns.length === 0) return;
    setExportingCsv(true);
    try {
      const params = buildProductParams(page, PAGE_SIZE);
      const res = await api.getProducts(params) as any;
      const rows: Product[] = res.products || [];
      const header = selectedExportColumns.map(col => csvCell(col.label)).join(",");
      const body = rows.map(product =>
        selectedExportColumns.map(col => csvCell(col.getValue(product))).join(",")
      );
      const csv = `\uFEFF${[header, ...body].join("\r\n")}`;
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const vendorSlug = exportVendor === "all" ? "all-vendors" : exportVendor.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
      link.href = url;
      link.download = `products-${vendorSlug}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      triggerToast(`Exported ${rows.length.toLocaleString()} products`, "success", "CSV Export");
      setExportMenuOpen(false);
    } catch (e: any) {
      console.error("CSV export failed", e);
      triggerToast(e?.message || "CSV export failed", "error", "CSV Export");
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleCreateOrApplyTag(rawTag: string) {
    const tag = rawTag.trim();
    if (!tag) return;
    const existing = tags.find(t => t.tag.toLowerCase() === tag.toLowerCase());
    if (existing) {
      applyTagFilter(existing.tag);
      return;
    }
    try {
      await api.addCustomTag(tag);
      setTags(prev => {
        if (prev.some(t => t.tag.toLowerCase() === tag.toLowerCase())) return prev;
        return [...prev, { tag, count: 0 }].sort((a, b) => a.tag.localeCompare(b.tag));
      });
      triggerToast(`Tag "${tag}" created in list`, "success");
    } catch (e) {
      console.error("Failed to add custom tag", e);
      setTags(prev => {
        if (prev.some(t => t.tag.toLowerCase() === tag.toLowerCase())) return prev;
        return [...prev, { tag, count: 0 }].sort((a, b) => a.tag.localeCompare(b.tag));
      });
    }
    setPage(1);
    setTagPrefixFilter(null);
    setIncludeTags([tag]);
    setTagAddOpen(false);
  }

  async function addTagOption() {
    const tag = tagFilterDraft.trim();
    if (!tag) return;
    await handleCreateOrApplyTag(tag);
    setTagFilterDraft("");
    setTagAddOpen(false);
  }

  async function pushPlannedPriceGroup(stores: PushStore[], prices: Partial<Record<PushStore, string>>, label: string) {
    if (!pricePlannerProduct) return;
    setPushingPriceStore(stores[0] || null);
    setPlannerMsg("");
    const results: string[] = [];
    try {
      for (const store of stores) {
        const newPrice = prices[store];
        if (!newPrice) continue;
        setPushingPriceStore(store);
        const res = store === "faire"
          ? await api.pushFairePrice({ style_number: pricePlannerProduct.style_number, new_price: newPrice }) as any
          : await api.pushPrice({
            style_number: pricePlannerProduct.style_number,
            admin_link: (pricePlannerProduct as any)[`${store}_admin_link`] || "",
            new_price: newPrice,
            store,
          }) as any;
        results.push(`${STORE_LABELS[store]} ${res?.message || "updated"}`);
      }
      setPlannerExactPrices(prev => {
        const next = { ...prev };
        for (const store of stores) {
          const pushedPrice = Number(prices[store]);
          if (Number.isFinite(pushedPrice) && pushedPrice > 0) next[store] = pushedPrice;
        }
        return next;
      });
      setPricePlannerProduct(prev => {
        if (!prev) return prev;
        const next: any = { ...prev };
        for (const store of stores) {
          const pushedPrice = Number(prices[store]);
          if (Number.isFinite(pushedPrice) && pushedPrice > 0) next[`${store}_price`] = pushedPrice;
        }
        return next as Product;
      });
      setPlannerMsg(`Success: ${label} pushed (${results.join("; ")})`);
      setPendingPush(null);
      fetchProducts();
    } catch (e: any) {
      setPlannerMsg(`Failed: ${e?.message || `${label} update failed`}`);
    } finally {
      setPushingPriceStore(null);
    }
  }

  function applyTagFilter(tag: string) {
    setPage(1);
    setTagPrefixFilter(null);
    setIncludeTags([tag]);
    setTagMenuOpen(false);
    setTagAddOpen(false);
    setTagMenuSearch("");
  }

  function clearTagFilters() {
    setPage(1);
    setTagPrefixFilter(null);
    setIncludeTags([]);
    setTagAddOpen(false);
    setTagMenuSearch("");
  }

  function applyTagPrefixFilter(prefix: TagPrefixFilter) {
    setPage(1);
    setTagPrefixFilter(prefix);
    setIncludeTags([]);
    setTagAddOpen(false);
    setTagMenuSearch("");
  }

  async function removeTagOption(tag: string) {
    try {
      await api.deleteCustomTag(tag);
      setTags(prev => prev.filter(t => t.tag.toLowerCase() !== tag.toLowerCase()));
      setIncludeTags(prev => prev.filter(t => t.toLowerCase() !== tag.toLowerCase()));
    } catch (e) {
      console.error("Failed to delete custom tag", e);
    }
  }

  const savedPriceItems = Object.values(savedPriceQueue);
  const pricePushing = pricePushTarget !== null;
  const priceQueueDisplayCount = pricePushing && pricePushStats.total > 0
    ? Math.max(pricePushStats.total - pricePushStats.pushed - pricePushStats.failed, 0)
    : savedPriceItems.length;
  const priceProgressTotal = Math.max(pricePushStats.total, priceQueueDisplayCount + pricePushStats.pushed + pricePushStats.failed, 1);
  const queuedPct = (priceQueueDisplayCount / priceProgressTotal) * 100;
  const pushedPct = (pricePushStats.pushed / priceProgressTotal) * 100;
  const failedPct = (pricePushStats.failed / priceProgressTotal) * 100;
  const savedTagItems = Object.values(savedTagQueue);
  const tagPushing = pushingTagStyle !== null;
  const tagQueueDisplayCount = tagPushing && tagPushStats.total > 0
    ? Math.max(tagPushStats.total - tagPushStats.pushed - tagPushStats.failed, 0)
    : savedTagItems.length;
  const savedCustomLabelItems = Object.values(savedCustomLabelQueue);
  const customLabelPushing = pushingCustomLabelStyle !== null;
  const customLabelQueueDisplayCount = customLabelPushing && customLabelPushStats.total > 0
    ? Math.max(customLabelPushStats.total - customLabelPushStats.pushed - customLabelPushStats.failed, 0)
    : savedCustomLabelItems.length;
  const customLabelProgressTotal = Math.max(customLabelPushStats.total, customLabelQueueDisplayCount + customLabelPushStats.pushed + customLabelPushStats.failed, 1);
  const customLabelQueuedPct = (customLabelQueueDisplayCount / customLabelProgressTotal) * 100;
  const customLabelPushedPct = (customLabelPushStats.pushed / customLabelProgressTotal) * 100;
  const customLabelFailedPct = (customLabelPushStats.failed / customLabelProgressTotal) * 100;
  const tagProgressTotal = Math.max(tagPushStats.total, tagQueueDisplayCount + tagPushStats.pushed + tagPushStats.failed, 1);
  const tagQueuedPct = (tagQueueDisplayCount / tagProgressTotal) * 100;
  const tagPushedPct = (tagPushStats.pushed / tagProgressTotal) * 100;
  const tagFailedPct = (tagPushStats.failed / tagProgressTotal) * 100;
  const formatConnectionUpdatedAt = useCallback((value?: string | Date | null) => {
    if (!value) return "Not synced yet";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }, []);
  const latestShopifySyncAt = useMemo(() => {
    const timestamps = products
      .map(product => (product as any).live_inventory_checked_at)
      .filter(Boolean)
      .map(value => new Date(String(value)))
      .filter(date => !Number.isNaN(date.getTime()))
      .sort((a, b) => b.getTime() - a.getTime());
    return timestamps[0] || lastLoaded;
  }, [products, lastLoaded]);
  const connectionUpdatedAt = useMemo(() => ({
    db: formatConnectionUpdatedAt(lastLoaded),
    shopify: formatConnectionUpdatedAt(latestShopifySyncAt),
    ga4: formatConnectionUpdatedAt(lastLoaded),
    redo: formatConnectionUpdatedAt(lastLoaded),
    gmc: formatConnectionUpdatedAt(lastLoaded),
    semrush: formatConnectionUpdatedAt(lastLoaded),
    reviews: formatConnectionUpdatedAt(lastLoaded),
    faire: formatConnectionUpdatedAt(lastLoaded),
    ui: "Current session",
  }), [formatConnectionUpdatedAt, lastLoaded, latestShopifySyncAt]);
  const connectionSheetColumns = useMemo(() => {
    const keys = connectionSheetMode === "issues"
      ? PRODUCT_COLUMNS.filter(col => ISSUE_COLUMN_KEYS.has(col.key)).map(col => col.key)
      : columnOrder.filter(key => isColumnVisible(key));
    return keys
      .map(key => PRODUCT_COLUMNS.find(col => col.key === key))
      .filter((col): col is { key: ProductColumnKey; label: string } => Boolean(col));
  }, [connectionSheetMode, columnOrder, visibleColumns]);

  

  return <PageLoadingBoundary name="Products" loading={overviewLoading && !error && !stats && products.length === 0} compact skeleton={<PageSkeleton name="Products" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-4"><SkCardGrid count={4} columns={4} cardHeight={72} /><SkTable rows={8} rowHeight={40} columns={PRODUCT_COLUMNS.filter(column => isTableColumnVisible(column.key)).map(column => ({ key: column.key, label: column.label, kind: column.key === "image" ? "image" as const : "text" as const }))} /></div></PageSkeleton>}>
        {(overviewLoading && !error && !stats && products.length === 0) ? null : ((
    <div className="p-6 max-w-[1400px]">
      {/* Top bar */}
      <div className="mb-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <PanelTitle className="text-xl font-bold">Master Product</PanelTitle>
            <p className="text-xs text-dark-text3 mt-0.5">Live data from data.db - Multi-store Shopify push</p>
          </div>
          <div className="flex items-center gap-3">
            {tab !== "issues" && (
              <div className="flex h-9 items-center rounded-lg border border-dark-border bg-dark-bg2 p-0.5" title="Metric date window">
                {METRIC_WINDOWS.map(window => (
                  <button
                    key={window}
                    type="button"
                    onClick={() => setMetricWindow(window)}
                    className={`h-7 rounded-md px-2.5 text-[11px] font-semibold transition-colors ${metricWindow === window
                      ? "bg-indigo-500/20 text-indigo-200"
                      : "text-dark-text3 hover:text-dark-text2"}`}
                  >
                    {window}
                  </button>
                ))}
              </div>
            )}
            <button aria-busy={Boolean(syncing)} onClick={() => { loadOverview(true); fetchProducts(); }} disabled={syncing} className="btn-primary">
              <RefreshCw size={11} />
              {syncing ? "Syncing..." : "Refresh"}
            </button>
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-3">
          {auth.canEdit("shopify_push") && (
            <>
              <button
                onClick={() => setShowSavedPriceQueue(true)}
                disabled={savedPriceItems.length === 0}
                className="btn-secondary relative inline-flex min-w-[102px] items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                title="View saved price updates"
              >
                <ShoppingBag size={12} />
                Push Price
                {savedPriceItems.length > 0 && (
                  <span className="ml-1 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                    {savedPriceItems.length}
                  </span>
                )}
              </button>
              <button
                onClick={() => setShowSavedTagQueue(true)}
                disabled={savedTagItems.length === 0}
                className="btn-secondary relative inline-flex min-w-[102px] items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                title="View edited tags ready to push"
              >
                <ShoppingBag size={12} />
                Push Tags
                {savedTagItems.length > 0 && (
                  <span className="ml-1 rounded-full bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-bold text-indigo-300">
                    {savedTagItems.length}
                  </span>
                )}
              </button>
              <button
                onClick={() => setShowSavedCustomLabelQueue(true)}
                disabled={savedCustomLabelItems.length === 0 || customLabelPushing}
                className="btn-secondary relative inline-flex min-w-[178px] items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                title="Push edited Google Label values to Shopify"
              >
                <ShoppingBag size={12} />
                Push Google Label
                {savedCustomLabelItems.length > 0 && (
                  <span className="ml-1 rounded-full bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-bold text-cyan-300">
                    {savedCustomLabelItems.length}
                  </span>
                )}
              </button>
            </>
          )}
          {(tab === "all" || tab === "issues") && (
            <>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setExportMenuOpen(open => !open)}
                  className="btn-secondary inline-flex items-center gap-2"
                >
                  <Download size={12} />
                  Export CSV
                  <ChevronDown size={12} className="text-dark-text3" />
                </button>
                {exportMenuOpen && (
                  <div className="absolute right-0 top-full z-[60] mt-1 w-72 rounded-lg border border-dark-border bg-dark-bg2 shadow-xl shadow-black/40">
                    <div className="border-b border-dark-border px-3 py-2">
                      <div className="text-xs font-semibold text-dark-text2">Export CSV</div>
                      <div className="mt-2 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Vendor</div>
                      <select
                        value={exportVendor}
                        onChange={e => setExportVendor(e.target.value)}
                        className="mt-1 w-full rounded-md border border-dark-border bg-dark-bg3 px-2 py-1.5 text-xs text-dark-text outline-none focus:border-indigo-500/60"
                      >
                        <option value="all">All Vendors</option>
                        {visibleVendors.map(v => <option key={v.vendor} value={v.vendor}>{v.vendor} ({v.count})</option>)}
                      </select>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-b border-dark-border px-3 py-2">
                      <div className="text-xs font-semibold text-dark-text2">Select Columns</div>
                      <button
                        type="button"
                        onClick={resetExportColumns}
                        className="text-[10px] font-semibold text-indigo-300 hover:text-indigo-200"
                      >
                        Reset
                      </button>
                    </div>
                    <div className="grid max-h-72 grid-cols-2 gap-x-2 overflow-y-auto px-3 py-2">
                      {EXPORT_COLUMNS.map(col => (
                        <label
                          key={col.key}
                          className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1.5 text-[11px] text-dark-text2 hover:bg-dark-bg3/70"
                        >
                          <input
                            type="checkbox"
                            checked={exportColumns[col.key]}
                            onChange={() => toggleExportColumn(col.key)}
                            className="h-3.5 w-3.5 accent-indigo-500"
                          />
                          <span className="truncate">{col.label}</span>
                        </label>
                      ))}
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-dark-border px-3 py-2">
                      <span className="text-[10px] text-dark-text3">{selectedExportColumns.length} columns selected</span>
                      <button aria-busy={Boolean(exportingCsv)}
                        type="button"
                        onClick={exportProductsCsv}
                        disabled={exportingCsv || selectedExportColumns.length === 0}
                        className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/15 px-2.5 py-1.5 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <Download size={11} />
                        
                        {Boolean(exportingCsv) ? "Downloading…" : "Download"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <ColumnVisibilityMenu menu="products-v2" columns={columnOrder.map(key => PRODUCT_COLUMNS.find(col => col.key === key)!).filter(Boolean)} isVisible={isColumnVisible} onToggle={toggleColumn} onReset={resetColumns} onReorder={moveColumn} extraControls={<><div className="flex gap-1"><button type="button" className="btn-secondary" onClick={applyAnalyticsColumns}>Analytics</button><button type="button" className="btn-secondary" onClick={applyListingColumns}>Listing</button><button type="button" className="btn-secondary" onClick={() => setColumnTagPresetOpen(open => !open)}>All Tag</button></div>{columnTagPresetOpen && <div className="flex flex-wrap gap-1">{TAG_PREFIX_FILTERS.map(item => <button key={item.prefix} type="button" className="btn-secondary" onClick={() => { applyTagPrefixFilter(item.prefix); applyColumnPreset(Array.from(TAG_FILTER_COLUMN_KEYS), "tag"); setColumnTagPresetOpen(false); }}>{item.label}</button>)}</div>}</>} />
            </>
          )}
          <button
            type="button"
            onClick={refreshLiveInventory}
            disabled={liveInventoryLoading || productsLoading || total === 0}
            className="btn-secondary inline-flex items-center gap-2"
            title="Fetch and save latest inventory from TDO, WDO, KOS, and IM for all matching products"
          >
            <Database size={11} className={liveInventoryLoading ? "animate-pulse" : ""} />
            {liveInventoryLoading ? "Checking all inventory..." : "Live Inventory"}
          </button>
          <button aria-busy={Boolean(liveGoogleLabelLoading)}
            type="button"
            onClick={refreshLiveGoogleLabels}
            disabled={liveGoogleLabelLoading || productsLoading || total === 0}
            className="btn-secondary inline-flex items-center gap-2"
            title="Fetch google_shopping_label_0 live from TDO Shopify and save it to data.db"
          >
            <RefreshCw size={11} />
            {liveGoogleLabelLoading ? "Syncing labels..." : "Sync Labels"}
          </button>
          <button
            type="button"
            onClick={openPushHistory}
            className="btn-secondary inline-flex items-center gap-2"
            title="View today's Shopify push history"
          >
            <History size={11} />
            Push History
          </button>
          {lastLoaded && (
            <span className="text-[10px] text-dark-text3">
              Updated {lastLoaded.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
        </div>
      </div>


      {/* Tabs - ai-audit hidden from UI but tab content still works */}
      <div className="flex gap-1 mb-6 border-b border-dark-border pb-0">
        {tabs.map(t => (

          <button key={t} onClick={() => setTab(t)}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${tab === t
              ? "bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px"
              : "text-dark-text3 hover:text-dark-text2"
              }`}
          >
            {t === "sku" ? "SKU Analysis" : t === "connection" ? "Connection" : t === "connectionSheet" ? "Connection Sheet" : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {/* ═══════ OVERVIEW TAB ═══════ */}
      {error && !stats && products.length === 0 && (
        <div className="card border border-red-500/40 bg-red-500/5">
          <div className="flex items-start gap-3">
            <AlertTriangle size={16} className="text-red-400 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-red-200">Product data unavailable</h2>
              <p className="text-xs text-dark-text3 mt-1">{error}</p>
            </div>
          </div>
        </div>
      )}

      {tab === "connectionSheet" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
            <div>
              <h2 className="text-sm font-bold text-dark-text">Connection Sheet</h2>
              <p className="mt-0.5 text-[11px] text-dark-text3">Column source and latest sync timestamp for the product table.</p>
            </div>
            <div className="flex items-center gap-1 rounded-lg border border-dark-border bg-dark-bg3 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setConnectionSheetMode("all")}
                className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${connectionSheetMode === "all" ? "bg-indigo-500/15 text-indigo-200" : "text-dark-text3 hover:text-dark-text2"}`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setConnectionSheetMode("issues")}
                className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${connectionSheetMode === "issues" ? "bg-indigo-500/15 text-indigo-200" : "text-dark-text3 hover:text-dark-text2"}`}
              >
                Issues
              </button>
            </div>
          </div>

          <div className="card overflow-hidden">
            <div className="overflow-auto">
              <ColorableTable id="ProductsPage2-1"><table className="w-full min-w-max table-fixed text-xs">
                <thead>
                  <tr className="border-b border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                    <th className="sticky left-0 z-20 w-[150px] border-r border-dark-border bg-dark-bg2 px-3 py-3 text-left font-bold">Row</th>
                    {connectionSheetColumns.map(col => (
                      <th key={col.key} className="w-[160px] border-r border-dark-border/40 bg-dark-bg2 px-3 py-3 text-left font-bold last:border-r-0">
                        <span className="block truncate" title={col.label}>{col.label}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-dark-border/60">
                    <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-3 py-4 font-bold text-indigo-200">Connection</td>
                    {connectionSheetColumns.map(col => {
                      const showFullFormula = col.key === "returns" || col.key === "conversionRate";
                      return (
                        <td key={col.key} className={`${showFullFormula ? "w-[260px]" : "w-[160px]"} border-r border-dark-border/30 px-3 py-4 text-dark-text2 last:border-r-0`}>
                          <span className={`inline-flex max-w-full items-center rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] font-semibold ${showFullFormula ? "whitespace-normal leading-relaxed" : ""}`}>
                            <span className={showFullFormula ? "" : "truncate"} title={PRODUCT_COLUMN_SOURCE[col.key]}>{PRODUCT_COLUMN_SOURCE[col.key]}</span>
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                  <tr>
                    <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-3 py-4 font-bold text-emerald-200">Updated At</td>
                    {connectionSheetColumns.map(col => {
                      const group = PRODUCT_COLUMN_SYNC_GROUP[col.key];
                      return (
                        <td key={col.key} className="border-r border-dark-border/30 px-3 py-4 text-dark-text2 last:border-r-0">
                          <span className="block truncate" title={connectionUpdatedAt[group]}>{connectionUpdatedAt[group]}</span>
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table></ColorableTable>
            </div>
          </div>
        </div>
      )}

      {tab === "overview" && stats && (
        <>
          <div className="grid grid-cols-6 gap-3 mb-5">
            {[
              { label: "Products", value: stats.total, sub: "tracked", color: "border-indigo-500" },
              { label: "Page Views (90d)", value: stats.total_views.toLocaleString(), sub: "across all styles", color: "border-sky-500" },
              { label: "Units Sold (90d)", value: stats.total_sold.toLocaleString(), sub: "aggregate", color: "border-emerald-500" },
              { label: "Avg CVR", value: stats.avg_cvr.toFixed(2) + "%", sub: "conversion rate", color: "border-violet-500" },
              { label: "High Returns", value: stats.high_return, sub: "> 15% return rate", color: "border-amber-500" },
              { label: "Pending AI Actions", value: stats.pending_actions, sub: "awaiting approval", color: "border-red-500" },
            ].map((kpi, i) => (
              <div key={i} className={`card border-t-[3px] ${kpi.color}`}>
                <div className="text-[10px] text-dark-text3 font-medium mb-1">{kpi.label}</div>
                <div className="text-lg font-bold">{kpi.value}</div>
                <div className="text-[10px] text-dark-text3">{kpi.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="card">
              <div className="flex items-center gap-2 mb-3">
                <Trophy size={14} className="text-amber-400" />
                <h3 className="text-sm font-semibold">Top Performers</h3>
                <span className="text-[10px] text-dark-text3">Highest units sold (90d)</span>
              </div>
              <ColorableTable id="ProductsPage2-2"><table className="w-full text-xs">
                <thead><tr className="text-dark-text3 border-b border-dark-border">
                  <th className="text-left py-2">Style</th><th className="text-left py-2">Vendor</th>
                  <th className="text-right py-2">Sold</th><th className="text-right py-2">CVR</th>
                </tr></thead>
                <tbody>
                  {topPerformers.map(p => (
                    <tr key={p.style_number} className="border-b border-dark-border/50">
                      <td className="py-1.5">
                        <button onClick={() => {
                          if (auth.canSubEditDetails("products")) {
                            setTab("all");
                            openSingleEditSection(p.style_number);
                          } else {
                            triggerToast("Insufficient permissions to view product details", "warning", "Access Denied");
                          }
                        }}
                          className="text-indigo-400 hover:text-indigo-300 font-semibold">{p.style_number}</button>
                      </td>
                      <td className="text-dark-text3">{p.vendor || "-"}</td>
                      <td className="text-right text-emerald-400 font-semibold">{p.units_sold_90d?.toLocaleString() ?? "-"}</td>
                      <td className="text-right">{p.conversion_rate != null ? p.conversion_rate.toFixed(1) + "%" : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table></ColorableTable>
            </div>

            <div className="card">
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle size={14} className="text-amber-400" />
                <h3 className="text-sm font-semibold">High Returns</h3>
                <span className="text-[10px] text-dark-text3">Return rate &gt; 15% (90d)</span>
              </div>
              {highReturns.length === 0 ? (
                <div className="py-8 text-center text-dark-text3 text-xs">No high-return styles</div>
              ) : (
                <ColorableTable id="ProductsPage2-3"><table className="w-full text-xs">
                  <thead><tr className="text-dark-text3 border-b border-dark-border">
                    <th className="text-left py-2">Style</th><th className="text-right py-2">Return %</th><th className="text-right py-2">Sold</th>
                  </tr></thead>
                  <tbody>
                    {highReturns.slice(0, 6).map(p => (
                      <tr key={p.style_number} className="border-b border-dark-border/50">
                        <td className="py-1.5">
                          <button onClick={() => {
                            if (auth.canSubEditDetails("products")) {
                              setTab("all");
                              openSingleEditSection(p.style_number);
                            } else {
                              triggerToast("Insufficient permissions to view product details", "warning", "Access Denied");
                            }
                          }}
                            className="text-indigo-400 font-semibold">{p.style_number}</button>
                        </td>
                        <td className="text-right text-amber-400 font-semibold">{p.return_rate_90d?.toFixed(1) ?? "-"}%</td>
                        <td className="text-right">{p.units_sold_90d?.toLocaleString() ?? "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></ColorableTable>
              )}
            </div>
          </div>
        </>
      )}

      {/* ═══════ ALL PRODUCTS TAB (modified) ═══════ */}
      {(tab === "all" || tab === "issues") && (
        <>
          <div className={`mt-2 mb-4 grid ${tab === "issues" ? "max-w-[900px] grid-cols-[280px_260px_200px_118px]" : "grid-cols-[minmax(220px,1.1fr)_minmax(240px,1.05fr)_140px_118px_126px_28px_140px_minmax(150px,0.7fr)_76px]"} items-center gap-2`}>
            <div className="relative min-w-0 tag-filter-menu">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
              <input value={searchInput} onChange={e => setSearchInput(e.target.value)}
                placeholder="Search style, vendor, tags..."
                className="input-field h-9 w-full pl-7" />
              {searchInput && searchInput !== search && (
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[9px] text-dark-text3">...</span>
              )}
            </div>
            <select value={vendorFilter} onChange={e => setVendorFilter(e.target.value)} className="input-field h-9 w-full min-w-0 truncate">
              <option value="all">All Vendors</option>
              {visibleVendors.map(v => <option key={v.vendor} value={v.vendor}>{v.vendor} ({v.count})</option>)}
            </select>

            {tab !== "issues" && (
              <select
                value={approvalFilter}
                onChange={e => setApprovalFilter(e.target.value as ApprovalFilter)}
                className="input-field h-9 w-full min-w-0"
                title="Filter by GMC approval"
              >
                <option value="all">All Approval</option>
                <option value="disapproved">Disapproved</option>
                <option value="partial">Partial</option>
                <option value="approved">Approved</option>
                <option value="pending">Pending</option>
                <option value="unknown">Unknown</option>
              </select>
            )}
            {tab === "issues" && (
              <select
                value={channelStatusFilter}
                onChange={e => setChannelStatusFilter(e.target.value as ChannelStatusFilter)}
                className="input-field h-9 w-full min-w-0"
                title="Filter by store channel status"
              >
                <option value="all">All Channels</option>
                <option value="tdo_only">Only Active on TDO</option>
                <option value="tdo_wholesale">TDO + Wholesale</option>
                <option value="inventory_sync">Inventory Sync</option>
              </select>
            )}

            <button
              type="button"
              onClick={openBulkPushModal}
              disabled={selectedBulkProducts.length === 0 || bulkPushing || !hasAnyBulkPushViewPermission()}
              className="btn-secondary h-9 w-full justify-center disabled:cursor-not-allowed disabled:opacity-50"
              title={hasAnyBulkPushViewPermission() ? "Open selected styles for bulk push" : "Bulk push disabled - insufficient permissions"}
            >
              Bulk Push{selectedBulkProducts.length ? " (" + selectedBulkProducts.length + ")" : ""}
            </button>
            {tab !== "issues" && (
              <select
                value={inventoryFilter}
                onChange={e => setInventoryFilter(e.target.value as InventoryFilter)}
                className="input-field h-9 w-full min-w-0"
                title="Filter by Stock column"
              >
                <option value="all">Inventory</option>
                <option value="lt10">Less than 10</option>
                <option value="gt10">More than 10</option>
              </select>
            )}
            {tab !== "issues" && (<>
              {/* Date range filter — dropdown */}
              <div className="flex h-9 items-center justify-center border-l border-dark-border pl-2">
                <Calendar size={12} className="text-dark-text3" />
              </div>
              <div className="flex h-9 min-w-0 items-center gap-1.5">
                <select
                  value={datePreset ?? ""}
                  onChange={e => {
                    const v = e.target.value;
                    if (v === "") clearDateFilter();
                    else if (v === "custom") { setDatePreset("custom"); }
                    else applyDatePreset(v as Exclude<typeof datePreset, null | "custom">);
                  }}
                  className="input-field h-9 w-full min-w-0">
                  <option value="">All time</option>
                  <option value="24h">24 hrs</option>
                  <option value="7d">7D</option>
                  <option value="30d">30D</option>
                  <option value="60d">60D</option>
                  <option value="90d">90D</option>
                  <option value="mtd">MTD</option>
                  <option value="ytd">YTD</option>
                  <option value="custom">Custom</option>
                </select>

                {datePreset === "custom" && (
                  <>
                    <input type="date" value={dateFrom}
                      onChange={e => setDateFrom(e.target.value)}
                      className="input-field h-9 w-[120px] text-[10px]" />
                    <span className="text-[10px] text-dark-text3">-&gt;</span>
                    <input type="date" value={dateTo}
                      onChange={e => setDateTo(e.target.value)}
                      className="input-field h-9 w-[120px] text-[10px]" />
                  </>
                )}

                {datePreset && datePreset !== "custom" && (
                  <span className="text-[9px] text-dark-text3">
                    {dateFrom} -&gt; {dateTo}
                  </span>
                )}
              </div>

              {/* Tag filters */}
              <div className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => { setTagMenuOpen(open => !open); setTagAddOpen(false); setTagMenuSearch(""); }}
                  className="input-field flex h-9 w-full min-w-0 items-center justify-between gap-2 text-left"
                >
                  <span className={includeTags.length ? "text-dark-text" : ""}>
                    {tagPrefixFilter ? TAG_PREFIX_FILTERS.find(item => item.prefix === tagPrefixFilter)?.label : includeTags.length ? `${includeTags.length} Tag Filters` : "All Tags"}
                  </span>
                  <ChevronDown size={13} className="text-dark-text3" />
                </button>

                {tagMenuOpen && (
                  <div className="tag-filter-menu absolute right-0 top-full z-[60] mt-1 w-[340px] max-w-[min(340px,calc(100vw-2rem))] rounded-lg border border-dark-border bg-dark-bg2 shadow-xl shadow-black/40">
                    <div className="flex items-center justify-between gap-2 border-b border-dark-border px-3 py-2">
                      <button
                        type="button"
                        onClick={clearTagFilters}
                        className={`h-7 rounded-md border px-1.5 text-[9px] font-semibold transition-colors ${!tagPrefixFilter && !includeTags.length
                          ? "border-indigo-400/60 bg-indigo-500/20 text-indigo-200"
                          : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text2"}`}
                        title="Clear tag filters and show all data"
                      >
                        All Tags
                      </button>
                      <div className="flex items-center gap-1">
                        {TAG_PREFIX_FILTERS.map(item => (
                          <button
                            key={item.prefix}
                            type="button"
                            onClick={() => applyTagPrefixFilter(item.prefix)}
                            className={`h-7 rounded-md border px-1.5 text-[9px] font-semibold transition-colors ${tagPrefixFilter === item.prefix
                              ? "border-indigo-400/60 bg-indigo-500/20 text-indigo-200"
                              : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text2"}`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setTagAddOpen(open => !open)}
                          className="h-7 w-7 rounded-md border border-dark-border bg-dark-bg3 text-dark-text2 hover:border-emerald-500/40 hover:text-emerald-300 flex items-center justify-center transition-colors"
                          title="Add new filter"
                        >
                          <Plus size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => { setTagMenuOpen(false); setTagAddOpen(false); }}
                          className="text-dark-text3 hover:text-dark-text2"
                          title="Close"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                    <div className="border-b border-dark-border px-2 py-2">
                      <div className="relative">
                        <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                        <input
                          value={tagMenuSearch}
                          onChange={e => setTagMenuSearch(e.target.value)}
                          onKeyDown={async e => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.preventDefault();
                              const q = tagMenuSearch.trim();
                              if (!q) return;
                              await handleCreateOrApplyTag(q);
                            }
                          }}
                          onClick={e => e.stopPropagation()}
                          placeholder="Search or add tag... (Enter to create)"
                          className="input-field h-8 w-full pl-8 text-xs"
                        />
                      </div>
                    </div>
                    {tagAddOpen && (
                      <div className="flex items-center gap-2 border-b border-dark-border px-2 py-2">
                        <input
                          autoFocus
                          value={tagFilterDraft}
                          onChange={e => setTagFilterDraft(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === "Enter") addTagOption();
                            if (e.key === "Escape") setTagAddOpen(false);
                          }}
                          placeholder="Add new filter"
                          className="input-field min-w-0 flex-1"
                        />
                        <button
                          type="button"
                          onClick={addTagOption}
                          disabled={!tagFilterDraft.trim()}
                          className="h-8 w-8 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40 flex items-center justify-center"
                          title="Add filter"
                        >
                          <Check size={13} />
                        </button>
                      </div>
                    )}
                    <div className="max-h-80 overflow-y-auto py-1">
                      {(() => {
                        const query = tagMenuSearch.trim().toLowerCase();
                        const compactQuery = query.replace(/[^a-z0-9]/g, "");
                        const prefixTags = tagPrefixFilter
                          ? tags.filter(t => t.tag.trim().toLowerCase().startsWith(tagPrefixFilter))
                          : tags;
                        const filteredTags = prefixTags.filter(t => {
                          if (!query) return true;
                          const tagName = t.tag.toLowerCase();
                          const compactTag = tagName.replace(/[^a-z0-9]/g, "");
                          return tagName.includes(query) || compactTag.includes(compactQuery);
                        });
                        if (!filteredTags.length) {
                          return (
                            <div className="px-3 py-3 text-center text-xs text-dark-text3 space-y-2">
                              <div>{query ? "No matching tags" : tagPrefixFilter ? "No tags for this prefix" : "No tags available"}</div>
                              {query && (
                                <button
                                  type="button"
                                  onClick={() => handleCreateOrApplyTag(query)}
                                  className="mx-auto flex items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-3 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/20 transition-colors"
                                >
                                  <Plus size={11} />
                                  Create tag &quot;{query}&quot; in list
                                </button>
                              )}
                            </div>
                          );
                        }
                        return filteredTags.map(t => {
                          const active = includeTags.some(tag => tag.toLowerCase() === t.tag.toLowerCase()) || Boolean(tagPrefixFilter && t.tag.trim().toLowerCase().startsWith(tagPrefixFilter));
                          return (
                            <div
                              key={t.tag}
                              role="button"
                              tabIndex={0}
                              onClick={() => applyTagFilter(t.tag)}
                              onKeyDown={e => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  applyTagFilter(t.tag);
                                }
                              }}
                              className={`flex cursor-pointer items-center gap-2 px-2 py-1 ${active ? "bg-indigo-500/10" : "hover:bg-dark-bg3/70"}`}
                              title={t.tag}
                            >
                              <button
                                type="button"
                                onClick={e => { e.stopPropagation(); removeTagOption(t.tag); }}
                                className="h-6 w-6 shrink-0 rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 flex items-center justify-center transition-colors"
                                title="Remove from All Tags list"
                              >
                                <Minus size={13} />
                              </button>
                              <span className="min-w-0 flex-1 truncate text-left text-xs text-dark-text">
                                {t.tag}
                              </span>
                              <div className="text-[10px] tabular-nums text-dark-text3">{t.count}</div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                )}
              </div>

            </>)}

            {tab !== "issues" && (isFiltering ? (
              <button onClick={() => { setSearchInput(""); setSearch(""); setVendorFilter("all"); setApprovalFilter("all"); setInventoryFilter("all"); setChannelStatusFilter("all"); setIncludeTags([]); setTagPrefixFilter(null); setTagFilterDraft(""); setTagAddOpen(false); setTagMenuSearch(""); setDateFrom(""); setDateTo(""); setDatePreset(null); }}
                className="flex h-9 w-full shrink-0 items-center justify-center gap-1 rounded-md px-1 text-[10px] text-red-400 hover:bg-red-500/10 hover:text-red-300">
                <X size={10} /> Clear all
              </button>
            ) : (
              <div />
            ))}
          </div>

          <div className="-mt-1 mb-2 flex justify-end">
            <span className="rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1 text-[10px] font-semibold text-dark-text3">
              {total.toLocaleString()} {tab === "issues" ? "issues" : "products"}
            </span>
          </div>

          <div className="card p-0 overflow-hidden flex flex-col max-h-[calc(100vh-230px)]">
            <div ref={productTableScrollRef} className="overflow-auto flex-1">
              {/* w-max keeps table-fixed from inflating every column to fill a forced min-width */}
              {/* border-separate: with collapsed borders Chrome won't paint sticky cell
                  backgrounds over adjacent scrolled cells, so rows bleed through the
                  frozen columns. Separate borders keep each cell opaque while sliding. */}
              <ColorableTable id="ProductsPage2-4"><table ref={productTableRef} className={`${columnPresetView === "tag" ? "min-w-[900px] w-full" : "w-max min-w-full"} text-xs table-fixed border-separate border-spacing-0`}>
                {columnPresetView === "tag" && (
                  <colgroup>
                    <col style={{ width: "96px" }} />
                    <col style={{ width: "96px" }} />
                    <col style={{ width: "220px" }} />
                    <col style={{ width: "260px" }} />
                    <col />
                  </colgroup>
                )}
                <thead>
                  <ColumnOrderedTr className="text-[11px] [&_th]:bg-dark-bg2 [&_th]:py-2.5 [&_th]:align-middle [&_th]:text-center [&_th]:z-40 [&_th]:border-b-2 [&_th]:border-b-dark-border">
                    {isTableColumnVisible("bulkEdit") && <th data-col="bulkEdit" onMouseDown={e => e.preventDefault()} onClick={e => toggleAllDisplayedBulkStyles(e)} className={`sticky left-0 top-0 !z-50 ${columnPresetView === "tag" ? "w-[96px]" : "w-[56px]"} cursor-pointer border-b border-r border-dark-border bg-dark-bg2 px-1 py-2 text-center font-medium`} title={allDisplayedBulkSelected ? "Click to deselect all rows on this page" : "Click to select all rows on this page"}><span className={`${TH_PILL} ${allDisplayedBulkSelected ? "border-indigo-400/60 bg-indigo-500/25 text-indigo-100" : ""} hover:bg-indigo-500/20`}>Edit</span></th>}
                    {isTableColumnVisible("image") && <th data-col="image" className={`sticky top-0 bg-dark-bg2 !z-50 py-2 px-2 text-center font-medium ${tab === "issues" ? "w-[72px]" : columnPresetView === "tag" ? "w-[96px]" : "w-[52px]"} border-b border-r border-dark-border`} style={{ left: isTableColumnVisible("bulkEdit") ? (columnPresetView === "tag" ? 96 : 56) : 0, boxShadow: STICKY_SEAM }}>{tab === "issues" || columnPresetView === "tag" ? "Image" : ""}</th>}
                    {isTableColumnVisible("style") && <SortTh dataCol="style" k="style_number" label="Style #" className={`${tab === "issues" ? "w-[140px]" : columnPresetView === "tag" ? "w-[220px]" : "w-[100px]"} !z-50 border-r`} style={{ left: (isTableColumnVisible("bulkEdit") ? (columnPresetView === "tag" ? 96 : 56) : 0) + (isTableColumnVisible("image") ? (tab === "issues" ? 72 : columnPresetView === "tag" ? 96 : 52) : 0), boxShadow: STICKY_EDGE }} />}
                    {isTableColumnVisible("approval") && <th data-col="approval" className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium w-[92px] border-b border-dark-border"><span className={TH_PILL}>Approval</span></th>}
                    {isTableColumnVisible("vendor") && <SortTh dataCol="vendor" k="vendor" label="Vendor" className={columnPresetView === "tag" ? "w-[260px]" : "w-[118px]"} />}
                    {isTableColumnVisible("retail") && <SortTh dataCol="retail" k="tdo_price" label="Retail" className="w-[118px]" />}
                    {isTableColumnVisible("wholesale") && <SortTh dataCol="wholesale" k="wholesale_price" label="Wholesale" className="w-[118px]" />}
                    {isTableColumnVisible("customLabel") && <th data-col="customLabel" className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium w-[170px] border-b border-dark-border" title="google_shopping_label_0"><span className={TH_PILL}>Google Label</span></th>}
                    {isTableColumnVisible("semrushVolume") && <SortTh dataCol="semrushVolume" k="semrush_volume" label="Volume" className="w-[90px]" />}
                    {isTableColumnVisible("semrushPosition") && <SortTh dataCol="semrushPosition" k="semrush_position" label="Position" className="w-[92px]" />}
                    {isTableColumnVisible("views") && <SortTh dataCol="views" k="views" label="Views" className="w-[90px]" />}
                    {isTableColumnVisible("sold") && <SortTh dataCol="sold" k="sold" label="Sold" className={tab === "issues" ? "w-[110px]" : "w-[85px]"} />}
                    {isTableColumnVisible("retailSold") && <SortTh dataCol="retailSold" k="retailSold" label="Retail Sold" className={tab === "issues" ? "w-[120px]" : "w-[105px]"} />}
                    {isTableColumnVisible("returnNo") && <SortTh dataCol="returnNo" k="returnNo" label="Return No" className={tab === "issues" ? "w-[120px]" : "w-[105px]"} />}
                    {isTableColumnVisible("returns") && <SortTh dataCol="returns" k="returns" label="Return" className="w-[95px]" title="Returns / Units Sold * 100" />}
                    {isTableColumnVisible("conversionRate") && <SortTh dataCol="conversionRate" k="conversionRate" label="Conversion Rate" className="w-[135px]" title="Units Sold / Product Page Views * 100" />}
                    {isTableColumnVisible("stock") && <SortTh dataCol="stock" k="total_inventory" label="Stock" className={tab === "issues" ? "w-[110px]" : "w-[80px]"} />}

                    {isTableColumnVisible("totalReviews") && <SortTh dataCol="totalReviews" k="totalReviews" label="Total Reviews" className="w-[120px]" />}
                    {isTableColumnVisible("avgRating") && <SortTh dataCol="avgRating" k="avgRating" label="Avg Rating" className="w-[105px]" />}
                    {isTableColumnVisible("tdoChannelStatus") && <th data-col="tdoChannelStatus" className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium w-[100px] border-b border-dark-border"><span className={TH_PILL}>TDO Status</span></th>}

                    {isTableColumnVisible("inventoryIssues") && <th data-col="inventoryIssues" className={`sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium ${tab === "issues" ? "w-[180px]" : "w-[168px]"} border-b border-dark-border`}><span className={TH_PILL}>Inventory Issues</span></th>}
                    {isTableColumnVisible("status") && (
                      <th
                        data-col="status"
                        className={`sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium ${tab === "issues" ? "w-[200px]" : "w-[160px]"} cursor-pointer select-none border-b border-dark-border`}
                        onClick={() => toggleSort("status")}
                      >
                        <span className={`${TH_PILL} ${sortKey === "status" ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200" : ""} hover:bg-indigo-500/20`}>
                          Status
                          <span className="opacity-70">{sortArrow("status")}</span>
                        </span>
                      </th>
                    )}
                    {isTableColumnVisible("tags") && <th data-col="tags" className={`sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium ${columnPresetView === "tag" ? "w-auto" : "w-[160px]"} border-b border-dark-border`}><span className={TH_PILL}>Tags</span></th>}
                    {isTableColumnVisible("notes") && <th data-col="notes" className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium w-[190px] border-b border-dark-border"><span className={TH_PILL}>Notes</span></th>}
                    {isTableColumnVisible("createdAt") && <SortTh dataCol="createdAt" k="date_created" label="Created At" className="w-[110px]" />}
                  </ColumnOrderedTr>
                </thead>
                <tbody>
                  {<TableLoadingBoundary loading={Boolean(productsLoading && displayedProducts.length === 0)} colSpan={tableVisibleColumnCount} skeleton={<PageSkeleton name="Products" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={8} rowHeight={40} columns={PRODUCT_COLUMNS.filter(column => isTableColumnVisible(column.key)).map(column => ({ key: column.key, label: column.label, kind: column.key === "image" ? "image" as const : "text" as const }))} /></PageSkeleton>}>{displayedProducts.length === 0 ? (
                    <tr><td colSpan={tableVisibleColumnCount} className="text-center py-12 text-dark-text3">No products found</td></tr>
                  ) : displayedProducts.map(p => {
                    const statusInfo = getStatusInfo(p);
                    const tdoChannelStatusInfo = getTdoChannelStatusInfo(p);
                    const inventoryIssueInfo = getInventoryIssueInfo(p);
                    const gmcApprovalInfo = getGmcApprovalInfo(p);
                    const tags = parseTagList(p.current_target_tags);
                    const displayTags = tagPrefixFilter
                      ? tags.filter(tag => tag.trim().toLowerCase().startsWith(tagPrefixFilter))
                      : tags;
                    const priceNote = getPriceNote(p);
                    const priceDraft = getRowPriceDraft(p);
                    const queuedPrice = savedPriceQueue[p.style_number];
                    const savedRetail = queuedPrice?.retail ?? priceInputValue(p.tdo_price);
                    const savedWholesale = queuedPrice?.wholesale ?? priceInputValue(getWholesalePrice(p));
                    const priceDirty =
                      priceDraft.retail !== savedRetail ||
                      priceDraft.wholesale !== savedWholesale;
                    const priceQueued = Boolean(queuedPrice);
                    const canRevertPrice = priceDirty || priceQueued;
                    const customLabelDraft = getRowCustomLabelDraft(p);
                    const savedCustomLabel = savedCustomLabelQueue[p.style_number];
                    const customLabelQueued = Boolean(savedCustomLabel);
                    const customLabelOriginal = getCustomLabelValue(p);
                    const customLabelDirty = customLabelDraft.trim() !== customLabelOriginal;
                    const canRevertCustomLabel = customLabelDirty || customLabelQueued;
                    const customLabelNeedsSave = customLabelDirty && (!savedCustomLabel || savedCustomLabel.label !== customLabelDraft.trim());
                    const styleAdminLink = adminLinkForProduct(p, vendorFilter);
                    const bulkColumnWidth = columnPresetView === "tag" ? 96 : 56;
                    const imageColumnWidth = tab === "issues" ? 72 : columnPresetView === "tag" ? 96 : 52;
                    const stickyBulkWidth = isTableColumnVisible("bulkEdit") ? bulkColumnWidth : 0;
                    const stickyImageLeft = stickyBulkWidth;
                    const stickyStyleLeft = stickyBulkWidth + (isTableColumnVisible("image") ? imageColumnWidth : 0);
                    return (
                      <ColumnOrderedTr key={p.id || p.style_number} onMouseLeave={() => setHoverPreview(null)} className={`hover:bg-dark-bg3/50 transition-colors [&>td]:align-middle [&>td]:text-center [&>td]:border-b [&>td]:border-b-dark-border/50 ${tab === "issues" ? "h-[64px]" : ""}`}>
                        {isTableColumnVisible("bulkEdit") && <td data-col="bulkEdit" onMouseDown={e => e.preventDefault()} onClick={e => toggleBulkStyle(p, e)} className={`sticky left-0 z-30 ${columnPresetView === "tag" ? "w-[96px]" : "w-[56px]"} cursor-pointer border-r border-dark-border bg-dark-bg2 px-2 text-center`} style={{ boxShadow: STICKY_SEAM }}><input type="checkbox" checked={Boolean(selectedBulkStyles[p.style_number])} readOnly tabIndex={-1} className="pointer-events-none h-3.5 w-3.5 accent-indigo-500" /></td>}
                        {/* Image thumbnail */}
                        {isTableColumnVisible("image") && <td data-col="image" onMouseLeave={() => setHoverPreview(null)} className="sticky z-30 bg-dark-bg2 py-1 px-2 text-center border-r border-dark-border" style={{ left: stickyImageLeft, boxShadow: STICKY_SEAM }}>
                          {p.first_image_url ? (
                            <div
                              data-product-image-preview-trigger="true"
                              className={`${tab === "issues" ? "h-12 w-10 rounded-lg" : "w-9 h-11 rounded"} mx-auto overflow-hidden bg-dark-bg3 border border-dark-border cursor-pointer`}
                              onMouseEnter={(e) => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                const previewWidth = 160;
                                const leftSpace = rect.left - previewWidth - 12;
                                setHoverPreview({
                                  url: p.first_image_url!,
                                  style: p.style_number,
                                  left: leftSpace > 270 ? leftSpace : rect.right + 12,
                                  top: Math.max(12, Math.min(rect.top + rect.height / 2 - 112, window.innerHeight - 236)),
                                });
                              }}
                              onMouseLeave={() => setHoverPreview(null)}
                              onClick={() => {
                                setHoverPreview(null);
                                setEnlargedImg(p.first_image_url!);
                              }}>
                              <img src={p.first_image_url} alt={p.style_number} className="w-full h-full object-cover" loading="lazy" />
                            </div>
                          ) : (
                            <div className={`${tab === "issues" ? "h-12 w-10 rounded-lg" : "w-9 h-11 rounded"} mx-auto bg-dark-bg3 border border-dark-border flex items-center justify-center`}>
                              <Package size={10} className="text-dark-text3" />
                            </div>
                          )}
                        </td>}
                        {/* Style # */}
                        {isTableColumnVisible("style") && <td data-col="style" className="sticky z-30 bg-dark-bg2 py-1.5 px-2 border-r border-dark-border" style={{ left: stickyStyleLeft, boxShadow: STICKY_EDGE }}>
                          <button onClick={() => {
                            if (auth.canSubEditDetails("products")) {
                              openSingleEditSection(p.style_number);
                            } else {
                              triggerToast("Insufficient permissions to view product details", "warning", "Access Denied");
                            }
                          }}
                            className="font-bold text-indigo-400 hover:text-indigo-300">{p.style_number}</button>
                          {styleAdminLink && (
                            <a href={styleAdminLink} target="_blank" rel="noreferrer" className="ml-1 text-dark-text3 hover:text-dark-text2" title="Open in Shopify admin">
                              <ExternalLink size={10} className="inline" />
                            </a>
                          )}
                        </td>}
                        {/* GMC approval */}
                        {isTableColumnVisible("approval") && <td data-col="approval" className="px-2">
                          <button
                            type="button"
                            onClick={() => {
                              const approval = (p.gmc_approval_status || "").toLowerCase();
                              if (approval === "partial" || approval === "disapproved") {
                                setGmcApprovalProduct(p);
                              }
                            }}
                            className={`inline-flex max-w-full items-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${gmcApprovalInfo.cls} ${["partial", "disapproved"].includes((p.gmc_approval_status || "").toLowerCase())
                              ? "cursor-pointer hover:brightness-125"
                              : "cursor-default"
                              }`}
                            title={
                              ["partial", "disapproved"].includes((p.gmc_approval_status || "").toLowerCase())
                                ? `${gmcApprovalInfo.title}\nClick to view reason`
                                : gmcApprovalInfo.title
                            }
                          >
                            <span className="truncate">{gmcApprovalInfo.label}</span>
                          </button>
                        </td>}
                        {/* Vendor */}
                        {isTableColumnVisible("vendor") && <td data-col="vendor" className="text-dark-text3 px-2">
                          <span className="block truncate" title={p.vendor || ""}>{p.vendor || "-"}</span>
                        </td>}
                        {/* Price (TDO) */}
                        {isTableColumnVisible("retail") && <td data-col="retail" className="px-2 py-1 text-center align-middle">
                          <div className="relative flex items-center justify-center">
                            <input
                              ref={(node) => { productEditInputRefs.current[`${p.style_number}:retail`] = node; }}
                              value={priceDraft.retail}
                              disabled={!auth.canSubEditPrices("products")}
                              onFocus={e => rememberProductEditFocus(`${p.style_number}:retail`, e.currentTarget)}
                              onChange={e => { rememberProductEditFocus(`${p.style_number}:retail`, e.currentTarget); updateRowPriceDraft(p, "retail", e.target.value); }}
                              onBlur={() => handleProductEditBlur(`${p.style_number}:retail`, () => { if (priceDirty) saveRowPrices(p); })}
                              className={`input-field h-7 w-[84px] px-2 text-center text-[11px] ${priceQueued ? "border-emerald-500/60 text-emerald-200" : ""} disabled:opacity-50 disabled:cursor-not-allowed`}
                              placeholder="Retail"
                              inputMode="decimal"
                            />
                            {auth.canEdit("shopify_push") && auth.canSubEditPrices("products") && (
                              <div className={`absolute right-0 top-1/2 -translate-y-1/2 flex flex-nowrap items-center justify-center gap-1 ${canRevertPrice ? "" : "hidden"}`}>
                                <button
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => revertRowPrices(p)}
                                  disabled={pushingPriceStyle === p.style_number}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                                  title="Revert price"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            )}
                          </div>
                        </td>}
                        {/* Wholesale */}
                        {isTableColumnVisible("wholesale") && <td data-col="wholesale" className="px-2 py-1 text-center align-middle">
                          <div className="relative flex items-center justify-center">
                            <input
                              ref={(node) => { productEditInputRefs.current[`${p.style_number}:wholesale`] = node; }}
                              value={priceDraft.wholesale}
                              disabled={!auth.canSubEditPrices("products")}
                              onFocus={e => rememberProductEditFocus(`${p.style_number}:wholesale`, e.currentTarget)}
                              onChange={e => { rememberProductEditFocus(`${p.style_number}:wholesale`, e.currentTarget); updateRowPriceDraft(p, "wholesale", e.target.value); }}
                              onBlur={() => handleProductEditBlur(`${p.style_number}:wholesale`, () => { if (priceDirty) saveRowPrices(p); })}
                              className={`input-field h-7 w-[84px] px-2 text-center text-[11px] ${priceQueued ? "border-emerald-500/60 text-emerald-200" : ""} disabled:opacity-50 disabled:cursor-not-allowed`}
                              placeholder="Wholesale"
                              inputMode="decimal"
                            />
                            {auth.canEdit("shopify_push") && auth.canSubEditPrices("products") && (
                              <div className={`absolute right-0 top-1/2 -translate-y-1/2 flex flex-nowrap items-center justify-center gap-1 ${canRevertPrice ? "" : "hidden"}`}>
                                <button
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => revertRowPrices(p)}
                                  disabled={pushingPriceStyle === p.style_number}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                                  title="Revert price"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            )}
                          </div>
                        </td>}
                        {/* google_shopping_label_0 */}
                        {isTableColumnVisible("customLabel") && <td data-col="customLabel" className="px-2 py-1 text-center align-middle">
                          <div className="relative flex items-center justify-center">
                            <input
                              ref={(node) => { productEditInputRefs.current[`${p.style_number}:customLabel`] = node; }}
                              value={customLabelDraft}
                              disabled={!auth.canSubEditPrices("products")}
                              onFocus={e => rememberProductEditFocus(`${p.style_number}:customLabel`, e.currentTarget)}
                              onChange={e => { rememberProductEditFocus(`${p.style_number}:customLabel`, e.currentTarget); updateRowCustomLabelDraft(p, e.target.value); }}
                              onBlur={() => handleProductEditBlur(`${p.style_number}:customLabel`, () => { if (customLabelNeedsSave) saveRowCustomLabel(p); })}
                              className={`input-field h-7 w-[150px] px-2 text-center text-[11px] ${customLabelQueued ? "border-cyan-500/60 text-cyan-200" : ""} disabled:opacity-50 disabled:cursor-not-allowed`}
                              placeholder="-"
                              title={customLabelQueued ? "Queued for google_shopping_label_0 push" : "google_shopping_label_0"}
                            />
                            {auth.canEdit("shopify_push") && auth.canSubEditPrices("products") && (
                              <div className={`absolute right-0 top-1/2 -translate-y-1/2 flex flex-nowrap items-center justify-center gap-1 ${canRevertCustomLabel ? "" : "hidden"}`}>
                                <button
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => revertRowCustomLabel(p)}
                                  disabled={pushingCustomLabelStyle === p.style_number}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                                  title="Revert google_shopping_label_0"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            )}
                          </div>
                        </td>}
                        {isTableColumnVisible("semrushVolume") && <td data-col="semrushVolume" className="px-2 text-center">
                          <span className="font-semibold text-blue-600 dark:text-blue-400">{Number((p as any).semrush_volume || 0).toLocaleString()}</span>
                        </td>}
                        {isTableColumnVisible("semrushPosition") && <td data-col="semrushPosition" className="px-2 text-center">
                          {Number((p as any).semrush_position || 0) > 0 ? (
                            <span className="font-semibold text-indigo-200">#{Number((p as any).semrush_position || 0).toLocaleString()}</span>
                          ) : (
                            <span className="text-dark-text3">-</span>
                          )}
                        </td>}
                        {/* Views (clickable → graph popup) */}
                        {isTableColumnVisible("views") && <td data-col="views" className="px-2 text-center">
                          <button className="text-indigo-400 hover:text-indigo-300 font-semibold transition-colors"
                            onClick={() => {
                              if (auth.canSubEditGraphs("products")) {
                                openGraph(p.style_number, "views");
                              } else {
                                triggerToast("Insufficient permissions to view graph popups", "warning", "Access Denied");
                              }
                            }}>
                            {getViews(p).toLocaleString()}
                          </button>
                        </td>}
                        {/* Sold (clickable → graph popup) */}
                        {isTableColumnVisible("sold") && <td data-col="sold" className="px-2 text-center">
                          {(() => {
                            const sold = getSold(p);
                            return (
                              <button className={`${sold >= 15 ? "text-emerald-400 hover:text-emerald-300" : "text-indigo-400 hover:text-indigo-300"} font-semibold transition-colors`}
                                onClick={() => {
                                  if (auth.canSubEditGraphs("products")) {
                                    openGraph(p.style_number, "sold");
                                  } else {
                                    triggerToast("Insufficient permissions to view graph popups", "warning", "Access Denied");
                                  }
                                }}>
                                {sold.toLocaleString()}
                              </button>
                            );
                          })()}
                        </td>}
                        {isTableColumnVisible("retailSold") && <td data-col="retailSold" className="px-2 text-center">
                          {(() => {
                            const retailSold = getRetailSold(p);
                            return (
                              <span className={`font-semibold ${retailSold > 0 ? "text-emerald-300" : "text-dark-text3"}`}>
                                {retailSold.toLocaleString()}
                              </span>
                            );
                          })()}
                        </td>}
                        {isTableColumnVisible("returnNo") && <td data-col="returnNo" className="px-2 text-center">
                          {(() => {
                            const returnNo = getReturnNo(p);
                            return (
                              <button
                                className={`font-semibold transition-colors ${returnNo > 0 ? "text-amber-300 hover:text-amber-200" : "text-dark-text3 hover:text-dark-text2"}`}
                                onClick={() => {
                                  if (auth.canSubEditGraphs("products")) {
                                    openGraph(p.style_number, "returns", p);
                                  } else {
                                    triggerToast("Insufficient permissions to view graph popups", "warning", "Access Denied");
                                  }
                                }}
                              >
                                {returnNo.toLocaleString()}
                              </button>
                            );
                          })()}
                        </td>}
                        {isTableColumnVisible("returns") && <td data-col="returns" className="px-2 text-center">
                          {(() => {
                            const returnRate = getReturnRate(p);
                            return (
                              <button
                                title="Returns / Units Sold * 100"
                                className={`font-semibold transition-colors ${returnRate > 0 ? "text-amber-400 hover:text-amber-300" : "text-dark-text3 hover:text-dark-text2"}`}
                                onClick={() => {
                                  if (auth.canSubEditGraphs("products")) {
                                    openGraph(p.style_number, "returns", p);
                                  } else {
                                    triggerToast("Insufficient permissions to view graph popups", "warning", "Access Denied");
                                  }
                                }}
                              >
                                {returnRate > 0 ? `${returnRate.toFixed(1)}%` : "0%"}
                              </button>
                            );
                          })()}
                        </td>}
                        {isTableColumnVisible("conversionRate") && <td data-col="conversionRate" className="px-2 text-center">
                          {(() => {
                            const conversion = getConversionRate(p);
                            return (
                              <span className={`font-semibold ${conversion > 0 ? "text-cyan-300" : "text-dark-text3"}`}>
                                {conversion > 0 ? `${conversion.toFixed(1)}%` : "0%"}
                              </span>
                            );
                          })()}
                        </td>}
                        {/* Stock */}
                        {isTableColumnVisible("stock") && <td data-col="stock" className="px-2 text-center">
                          <span className={`font-semibold ${(p.total_inventory || 0) > 0 ? "text-emerald-400" : "text-red-400"}`}>
                            {(p.total_inventory || 0).toLocaleString()}
                          </span>
                        </td>}

                        {isTableColumnVisible("totalReviews") && <td data-col="totalReviews" className="px-2 text-center">
                          <span className="font-semibold text-indigo-300">{(p.total_reviews || 0).toLocaleString()}</span>
                        </td>}
                        {isTableColumnVisible("avgRating") && <td data-col="avgRating" className="px-2 text-center">
                          <span className="font-semibold text-amber-300">{(p.avg_rating || 0) > 0 ? Number(p.avg_rating).toFixed(1) : "-"}</span>
                        </td>}
                        {isTableColumnVisible("tdoChannelStatus") && <td data-col="tdoChannelStatus" className="px-2">
                          <span className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${tdoChannelStatusInfo.cls}`} title={tdoChannelStatusInfo.label}>
                            <span className={`h-2 w-2 rounded-full ${tdoChannelStatusInfo.dot}`} />
                            <span className="truncate">{tdoChannelStatusInfo.label}</span>
                          </span>
                        </td>}

                        {/* Inventory Issues */}
                        {isTableColumnVisible("inventoryIssues") && <td data-col="inventoryIssues" className="px-2 py-2 overflow-visible align-middle">
                          <div className="group/inv relative inline-flex items-center justify-center gap-1">
                            <span className="w-5 shrink-0" aria-hidden />
                            <button
                              type="button"
                              onClick={() => {
                                if (auth.canSubEditInventory("products")) {
                                  setInventoryKpiProduct(p);
                                } else {
                                  triggerToast("Insufficient permissions to view inventory popup", "warning", "Access Denied");
                                }
                              }}
                              className={`inline-flex w-[96px] justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none transition hover:brightness-125 ${inventoryIssueInfo.cls}`}
                              title={`${inventoryIssueInfo.title}\nClick to view 4-store inventory`}
                            >
                              <span className="truncate">{inventoryIssueInfo.chips.length ? inventoryIssueInfo.chips[0] : inventoryIssueInfo.label}</span>
                            </button>
                            <span className={`inline-flex w-5 shrink-0 justify-center rounded bg-indigo-500/20 py-0.5 text-[9px] font-bold leading-4 text-indigo-300 ring-1 ring-indigo-500/20 ${inventoryIssueInfo.chips.length > 1 ? "" : "invisible"}`}>
                              +{Math.max(inventoryIssueInfo.chips.length - 1, 0)}
                            </span>
                            {inventoryIssueInfo.chips.length > 1 && (
                              <div className="pointer-events-none absolute left-0 top-full z-50 mt-1.5 hidden min-w-[200px] max-w-[320px] rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/40 ring-1 ring-white/5 group-hover/inv:block">
                                <div className="flex max-h-44 flex-wrap gap-1 overflow-y-auto">
                                  {inventoryIssueInfo.chips.map((c, i) => (
                                    <span key={i} className={`inline-flex rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${inventoryIssueInfo.cls}`}>
                                      {c}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        </td>}
                        {/* Status (merged TDO/WDO/KOS/IM) */}
                        {isTableColumnVisible("status") && <td data-col="status" className="px-2 py-2 overflow-visible align-middle">
                          <div className="group/status relative inline-flex items-center justify-center gap-1">
                            <span className="w-5 shrink-0" aria-hidden />
                            <span
                              className={`inline-flex w-[96px] items-center justify-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${statusInfo.cls}`}
                              title={statusInfo.chips.length ? statusInfo.chips.join(", ") : statusInfo.label}
                            >
                              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusInfo.dot}`} />
                              <span className="truncate">{statusInfo.chips.length ? statusInfo.chips[0] : statusInfo.label}</span>
                            </span>
                            <span className={`inline-flex w-5 shrink-0 justify-center rounded bg-indigo-500/20 py-0.5 text-[9px] font-bold leading-4 text-indigo-300 ring-1 ring-indigo-500/20 ${statusInfo.chips.length > 1 ? "" : "invisible"}`}>
                              +{Math.max(statusInfo.chips.length - 1, 0)}
                            </span>
                            {statusInfo.chips.length > 1 && (
                              <div className="pointer-events-none absolute left-0 top-full z-50 mt-1.5 hidden min-w-[200px] max-w-[320px] rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/40 ring-1 ring-white/5 group-hover/status:block">
                                <div className="flex max-h-44 flex-wrap gap-1 overflow-y-auto">
                                  {statusInfo.chips.map((c, i) => (
                                    <span key={i} className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${statusInfo.cls}`}>
                                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusInfo.dot}`} />
                                      {c}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        </td>}
                        {/* Tags */}
                        {isTableColumnVisible("tags") && <td data-col="tags" className={`${columnPresetView === "tag" ? "" : "w-[160px]"} px-2 py-2 overflow-visible`}>
                          <div className="group/tags relative inline-flex items-center justify-center gap-1">
                            <span className="w-5 shrink-0" aria-hidden />
                            {displayTags.length === 0 ? (
                              <>
                                <span className="inline-flex w-[96px] justify-center rounded-md border border-dark-border/70 bg-dark-bg3 px-2 py-1 text-[10px] italic leading-none text-dark-text3">
                                  No tags
                                </span>
                                <span className="w-5 shrink-0" aria-hidden />
                              </>
                            ) : (
                              <>
                                <span className="inline-flex w-[96px] justify-center truncate rounded-md border border-dark-border/70 bg-dark-bg3 px-2 py-1 text-[10px] leading-none text-dark-text2" title={displayTags[0]}>
                                  <span className="truncate">{displayTags[0]}</span>
                                </span>
                                <span className={`inline-flex w-5 shrink-0 justify-center rounded bg-indigo-500/20 py-0.5 text-[9px] font-bold leading-4 text-indigo-300 ring-1 ring-indigo-500/20 ${displayTags.length > 1 ? "" : "invisible"}`}>
                                  +{Math.max(displayTags.length - 1, 0)}
                                </span>
                                <div className="pointer-events-none absolute left-0 top-full z-50 mt-1.5 hidden min-w-[220px] max-w-[360px] rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/40 ring-1 ring-white/5 group-hover/tags:block">
                                  <div className="flex max-h-44 flex-wrap gap-1 overflow-y-auto">
                                    {displayTags.map(t => (
                                      <span key={t} className="rounded bg-dark-bg3 px-2 py-1 text-[10px] leading-tight text-dark-text2 ring-1 ring-dark-border/60">
                                        {t}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              </>
                            )}
                          </div>
                        </td>}
                        {/* Notes */}
                        {isTableColumnVisible("notes") && <td data-col="notes" className="px-2 w-[190px] overflow-visible">
                          {(() => {
                            const style = p.style_number;
                            const savedNote = productNotes[style] ?? "";
                            const draftNote = noteDrafts[style] ?? savedNote;
                            const isEditing = editingNoteStyle === style;
                            if (isEditing && auth.canEdit("products") && auth.canSubEditNotes("products")) {
                              return (
                                <textarea
                                  autoFocus
                                  value={draftNote}
                                  onChange={(e) => setNoteDrafts(prev => ({ ...prev, [style]: e.target.value }))}
                                  onBlur={() => saveProductNote(style)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape") {
                                      setNoteDrafts(prev => ({ ...prev, [style]: savedNote }));
                                      setEditingNoteStyle(null);
                                    }
                                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") saveProductNote(style);
                                  }}
                                  className="mx-auto block min-h-[58px] w-[124px] resize-y rounded-md border border-indigo-500/40 bg-dark-bg3 px-2 py-1 text-[10px] leading-tight text-dark-text outline-none focus:border-indigo-400"
                                  placeholder="Add notes..."
                                  disabled={savingNoteStyle === style}
                                />
                              );
                            }
                            return (
                              <button
                                type="button"
                                onClick={() => {
                                  if (!auth.canEdit("products") || !auth.canSubEditNotes("products")) return;
                                  setNoteDrafts(prev => ({ ...prev, [style]: savedNote }));
                                  setEditingNoteStyle(style);
                                }}
                                className={`mx-auto block w-[124px] rounded-md border px-2 py-1 text-left text-[10px] leading-tight transition ${(auth.canEdit("products") && auth.canSubEditNotes("products")) ? "border-dark-border bg-dark-bg3/70 text-dark-text2 hover:border-indigo-500/50 hover:text-dark-text" : "border-transparent text-dark-text3 pointer-events-none"}`}
                                title={(auth.canEdit("products") && auth.canSubEditNotes("products")) ? "Click to edit note" : savedNote}
                              >
                                <span className={savedNote ? "line-clamp-3" : "text-dark-text3"}>{savingNoteStyle === style ? "Saving..." : savedNote || "Add note"}</span>
                              </button>
                            );
                          })()}
                        </td>}
                        {isTableColumnVisible("createdAt") && <td data-col="createdAt" className="px-2 w-[110px] text-[10px] text-dark-text2 whitespace-nowrap">
                          {p.date_created ? new Date(p.date_created).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" }) : "-"}
                        </td>}
                      </ColumnOrderedTr>
                    );
                  })}</TableLoadingBoundary>}
                </tbody>
              </table></ColorableTable>
            </div>

            {/* Pagination — always shown */}
            {totalPages > 1 ? (
              <div className="flex items-center justify-between px-4 py-2.5 border-t border-dark-border bg-dark-bg2">
                <div className="text-[10px] text-dark-text3">
                  Page {page} of {totalPages.toLocaleString()} - Showing {((page - 1) * PAGE_SIZE + 1).toLocaleString()}-{Math.min(page * PAGE_SIZE, total).toLocaleString()} of {total.toLocaleString()}
                </div>
                <div className="flex items-center gap-1">
                  <button disabled={page === 1} onClick={() => setPage(p => p - 1)}
                    className="p-1.5 rounded-lg bg-dark-bg3 border border-dark-border text-dark-text3 hover:text-dark-text disabled:opacity-30 transition-colors">
                    <ChevronLeft size={14} />
                  </button>
                  {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => {
                    let num: number;
                    if (totalPages <= 7) num = i + 1;
                    else if (page <= 4) num = i + 1;
                    else if (page >= totalPages - 3) num = totalPages - 6 + i;
                    else num = page - 3 + i;
                    return (
                      <button key={num} onClick={() => setPage(num)}
                        className={`w-8 h-8 rounded-lg text-[10px] font-bold transition-all ${page === num
                          ? "bg-indigo-500/20 text-indigo-400 border border-indigo-500/40"
                          : "bg-dark-bg3 text-dark-text3 border border-dark-border hover:text-dark-text"
                          }`}>
                        {num}
                      </button>
                    );
                  })}
                  <button disabled={page === totalPages} onClick={() => setPage(p => p + 1)}
                    className="p-1.5 rounded-lg bg-dark-bg3 border border-dark-border text-dark-text3 hover:text-dark-text disabled:opacity-30 transition-colors">
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            ) : (
              <div className="px-4 py-2.5 border-t border-dark-border bg-dark-bg2 text-[10px] text-dark-text3">
                Showing {products.length} of {total.toLocaleString()} products
              </div>
            )}
          </div>
        </>
      )
      }

      {/* ═══════ SKU ANALYSIS TAB (unchanged) ═══════ */}
      {tab === "sku" && <SkuAnalysisPanel data={skuData} />}


      {openTagsDropdownStyle && (() => {
        const tagProduct = products.find(product => product.style_number === openTagsDropdownStyle);
        if (!tagProduct) return null;
        const modalTags = parseTagList(tagProduct.current_target_tags);
        const modalTagKeys = new Set(modalTags.map(tagKey));
        const queuedTagEdit = savedTagQueue[tagProduct.style_number];
        const pendingTagDiff = queuedTagEdit ? diffTags(queuedTagEdit.originalTags, queuedTagEdit.currentTags) : { added: [], removed: [] };
        const pendingTagCount = pendingTagDiff.added.length + pendingTagDiff.removed.length;
        const tagEditorNeedle = tagEditorQuery.trim().toLowerCase();
        const modalAvailableTags = tagEditorNeedle ? tags.filter(({ tag }) => tag.toLowerCase().includes(tagEditorNeedle)) : tags;
        const modalSuggestions = tagEditorNeedle ? modalAvailableTags.slice(0, 8) : [];
        const inputId = "tag-modal-input-" + tagProduct.style_number;
        const activeInlinePushProgress = tagInlinePushProgress?.styleNumber === tagProduct.style_number ? tagInlinePushProgress : null;
        const inlinePushPercent = activeInlinePushProgress ? Math.round((activeInlinePushProgress.done / Math.max(activeInlinePushProgress.total, 1)) * 100) : 0;
        return (
          <>
            <div className="tdo-dialog-scrim fixed inset-0 z-[70] bg-black/70 backdrop-blur-md" onMouseDown={() => setOpenTagsDropdownStyle(null)} />
            <div className="fixed inset-0 z-[71] flex items-center justify-center p-4 sm:p-6" onMouseDown={() => setOpenTagsDropdownStyle(null)}>
              <div className="tags-dropdown-container flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-dark-border/90 bg-dark-bg2 shadow-[0_28px_90px_rgba(0,0,0,0.72)] ring-1 ring-white/5" onMouseDown={e => e.stopPropagation()}>
                <div className="h-1 w-full bg-indigo-500" />
                <div className="flex items-start justify-between gap-4 border-b border-dark-border bg-dark-bg3/30 px-5 py-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="h-14 w-11 shrink-0 overflow-hidden rounded-lg border border-dark-border bg-dark-bg3">
                      {tagProduct.first_image_url ? (
                        <img src={tagProduct.first_image_url} alt={tagProduct.style_number} className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[10px] font-bold text-dark-text3">TAG</div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Tags Editor</div>
                      <div className="mt-1 flex min-w-0 items-center gap-2">
                        <div className="truncate text-xl font-extrabold text-dark-text">Style {tagProduct.style_number}</div>
                        <span className="shrink-0 rounded-full border border-indigo-500/35 bg-indigo-500/15 px-2.5 py-1 text-[10px] font-bold text-indigo-200">
                          {modalTags.length} {modalTags.length === 1 ? "tag" : "tags"}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-dark-text3">Manage local tags, then push changes to Shopify.</div>
                    </div>
                  </div>
                  <button type="button" onClick={() => setOpenTagsDropdownStyle(null)} className="rounded-lg border border-transparent p-2 text-dark-text3 transition-colors hover:border-dark-border hover:bg-dark-bg3 hover:text-dark-text" title="Close">
                    <X size={18} />
                  </button>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                  <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/[0.04] p-3">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        id={inputId}
                        value={tagEditorQuery}
                        onChange={e => setTagEditorQuery(e.target.value)}
                        placeholder="Type a tag and press Enter"
                        className="min-w-0 flex-1 rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2.5 text-sm text-dark-text outline-none transition-colors placeholder:text-dark-text3 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                        autoFocus
                        onKeyDown={async (e) => {
                          if (e.key === "Enter") {
                            const val = e.currentTarget.value.trim();
                            if (val) {
                              setTagEditorQuery("");
                              await handleAddTagToProduct(tagProduct, val);
                            }
                          }
                        }}
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const val = tagEditorQuery.trim();
                          if (val) {
                            setTagEditorQuery("");
                            await handleAddTagToProduct(tagProduct, val);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/20 px-4 py-2.5 text-xs font-bold text-indigo-100 transition-colors hover:bg-indigo-500/30"
                      >
                        <Plus size={14} />
                        Add
                      </button>
                    </div>
                  </div>

                  {tagEditorNeedle && (
                    <div className="mt-2 rounded-xl border border-dark-border bg-dark-bg2/80 p-2">
                      {modalSuggestions.length ? (
                        <div className="space-y-1">
                          {modalSuggestions.map(({ tag, count }) => {
                            const selected = modalTagKeys.has(tagKey(tag));
                            return (
                              <button
                                key={tag}
                                type="button"
                                disabled={selected}
                                onClick={() => { setTagEditorQuery(""); handleAddTagToProduct(tagProduct, tag); }}
                                className={"flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition-colors " + (selected ? "cursor-default bg-emerald-500/10 text-emerald-300" : "text-dark-text2 hover:bg-indigo-500/10 hover:text-indigo-200")}
                              >
                                <span className="truncate font-semibold">{tag}</span>
                                <span className="ml-3 shrink-0 rounded-md bg-dark-bg3 px-2 py-0.5 text-[10px] text-dark-text3">{selected ? "Added" : count}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="px-3 py-2 text-xs text-dark-text3">No matching saved tags</div>
                      )}
                    </div>
                  )}


                  <div className="sticky top-0 z-20 mt-4 rounded-xl border border-emerald-500/20 bg-dark-bg2 shadow-lg shadow-black/20">
                    <div className="flex items-center justify-between border-b border-emerald-500/15 px-4 py-3">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">Available for Push</div>
                        <div className="mt-0.5 text-[11px] text-dark-text3">Only pending tag changes selected in this editor.</div>
                      </div>
                      <span className="rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2 py-1 text-[10px] font-bold text-emerald-300">{pendingTagCount} ready</span>
                    </div>
                    <div className="max-h-36 overflow-y-auto p-3">
                      {pendingTagCount ? (
                        <div className="grid gap-2 sm:grid-cols-2">
                          {pendingTagDiff.added.map(tag => (
                            <div key={`add-${tag}`} className="group flex min-w-0 items-center justify-between gap-2 rounded-xl border border-emerald-500/15 bg-emerald-500/[0.06] px-3 py-2.5 text-xs text-emerald-100 transition-colors hover:border-emerald-500/30 hover:bg-emerald-500/[0.09]">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-extrabold text-emerald-300">ADD</span>
                                <span className="truncate font-medium" title={tag}>{tag}</span>
                              </div>
                              <button type="button" onClick={() => handleRemoveTagFromProduct(tagProduct, tag)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-red-500/25 bg-red-500/10 text-red-300 opacity-80 transition-all hover:bg-red-500/20 hover:opacity-100" title="Remove from push">
                                <Minus size={12} />
                              </button>
                            </div>
                          ))}
                          {pendingTagDiff.removed.map(tag => (
                            <div key={`remove-${tag}`} className="group flex min-w-0 items-center justify-between gap-2 rounded-xl border border-red-500/15 bg-red-500/[0.06] px-3 py-2.5 text-xs text-red-100 transition-colors hover:border-red-500/30 hover:bg-red-500/[0.09]">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="shrink-0 rounded bg-red-500/15 px-1.5 py-0.5 text-[9px] font-extrabold text-red-300">REMOVE</span>
                                <span className="truncate font-medium" title={tag}>{tag}</span>
                              </div>
                              <button type="button" onClick={() => handleAddTagToProduct(tagProduct, tag)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-300 opacity-80 transition-all hover:bg-emerald-500/20 hover:opacity-100" title="Undo remove">
                                <Plus size={12} />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-dark-border bg-dark-bg3/25 px-4 py-6 text-center text-xs text-dark-text3">No tags ready yet. Add from search or All Tags.</div>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 rounded-xl border border-dark-border bg-dark-bg/20">
                    <div className="flex items-center justify-between border-b border-dark-border px-4 py-3">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Current Tags</div>
                        <div className="mt-0.5 text-[11px] text-dark-text3">Tags currently on this style. Remove any tag to queue it for push.</div>
                      </div>
                      <span className="rounded-md bg-dark-bg3 px-2 py-1 text-[10px] font-semibold text-dark-text3">{modalTags.length} current</span>
                    </div>
                    <div className="max-h-40 overflow-y-auto p-3">
                      {modalTags.length ? (
                        <div className="grid gap-2 sm:grid-cols-2">
                          {modalTags.map(tag => (
                            <div key={`current-${tag}`} className="group flex min-w-0 items-center justify-between gap-2 rounded-xl border border-dark-border bg-dark-bg3/45 px-3 py-2.5 text-xs text-dark-text2 transition-colors hover:border-red-500/25 hover:bg-red-500/[0.04]">
                              <span className="truncate font-medium" title={tag}>{tag}</span>
                              <button type="button" onClick={() => handleRemoveTagFromProduct(tagProduct, tag)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-red-500/25 bg-red-500/10 text-red-300 opacity-80 transition-all hover:bg-red-500/20 hover:opacity-100" title="Remove tag">
                                <Minus size={12} />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-dark-border bg-dark-bg3/25 px-4 py-6 text-center text-xs text-dark-text3">No current tags on this style.</div>
                      )}
                    </div>
                  </div>
                  <div className="mt-4 rounded-xl border border-dark-border bg-dark-bg/20">
                    <div className="flex items-center justify-between border-b border-dark-border px-4 py-3">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">All Tags</div>
                        <div className="mt-0.5 text-[11px] text-dark-text3">Saved tag list. Use search above to filter.</div>
                      </div>
                      <span className="rounded-md bg-dark-bg3 px-2 py-1 text-[10px] font-semibold text-dark-text3">{modalAvailableTags.length} shown</span>
                    </div>
                    <div className="max-h-56 overflow-y-auto p-2">
                      {modalAvailableTags.length ? (
                        <div className="overflow-hidden rounded-lg border border-dark-border bg-dark-bg2/50">
                          <ColorableTable id="ProductsPage2-5"><table className="w-full text-xs">
                            <thead className="sticky top-0 z-10 bg-dark-bg3 text-[9px] uppercase tracking-wider text-dark-text3">
                              <tr>
                                <th className="px-3 py-2 text-left font-bold">Tag</th>
                                <th className="w-20 px-3 py-2 text-right font-bold">Count</th>
                                <th className="w-24 px-3 py-2 text-right font-bold">Action</th>
                              </tr>
                            </thead>
                            <tbody>
                              {modalAvailableTags.map(({ tag, count }) => {
                                const selected = modalTagKeys.has(tagKey(tag));
                                return (
                                  <tr key={tag} className={"border-t border-dark-border/60 transition-colors " + (selected ? "bg-emerald-500/[0.05]" : "hover:bg-dark-bg3/65")}>
                                    <td className="px-3 py-2.5 text-dark-text2"><div className="truncate font-medium" title={tag}>{tag}</div></td>
                                    <td className="px-3 py-2.5 text-right font-mono text-[11px] text-dark-text3">{count}</td>
                                    <td className="px-3 py-2.5 text-right">
                                      {selected ? (
                                        <span className="inline-flex items-center rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-[10px] font-bold text-emerald-300">Added</span>
                                      ) : (
                                        <button type="button" onClick={() => handleAddTagToProduct(tagProduct, tag)} className="inline-flex items-center rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-bold text-indigo-200 transition-colors hover:bg-indigo-500/20">Add</button>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table></ColorableTable>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-dark-border bg-dark-bg3/25 px-4 py-7 text-center text-xs text-dark-text3">{tagEditorNeedle ? "No matching saved tags" : "No saved tags found"}</div>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 rounded-xl border border-dark-border bg-dark-bg/20 p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Active Stores</div>
                        <div className="mt-0.5 text-[11px] text-dark-text3">Push only affects stores with active product links.</div>
                      </div>
                      <div className="flex flex-wrap justify-end gap-2">
                        {STORES.map(store => {
                          const active = !!(tagProduct as any)[store + "_product_id"] || !!(tagProduct as any)[store + "_admin_link"];
                          return (
                            <span key={store} className={"inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10px] font-bold uppercase " + (active ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" : "border-dark-border bg-dark-bg3 text-dark-text3/55")}>
                              <span className={"h-1.5 w-1.5 rounded-full " + (active ? "bg-emerald-400" : "bg-dark-text3/40")} />
                              {store}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>


                <div className="flex items-center justify-between gap-3 border-t border-dark-border bg-dark-bg3/30 px-5 py-4">
                  <div className="text-[11px] text-dark-text3">Local edits are saved first; Shopify push is explicit.</div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setOpenTagsDropdownStyle(null)} className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-2 text-xs font-semibold text-dark-text2 transition-colors hover:text-dark-text">Close</button>
                    {auth.canEdit("shopify_push") && (
                      <button aria-busy={Boolean(pushingTagStyle === tagProduct.style_number)}
                        type="button"
                        onClick={async () => {
                          const inputEl = document.getElementById(inputId) as HTMLInputElement;
                          let tagsString = tagProduct.current_target_tags;
                          let originalTagsForPush: string[] | undefined;
                          if (inputEl) {
                            const val = inputEl.value.trim();
                            if (val) {
                              inputEl.value = "";
                              const currentTags = parseTagList(tagProduct.current_target_tags);
                              originalTagsForPush = currentTags;
                              if (!currentTags.some(tag => tag.toLowerCase() === val.toLowerCase())) {
                                const updatedTagsList = [...currentTags, val];
                                tagsString = updatedTagsList.join(", ");
                                await handleAddTagToProduct(tagProduct, val);
                              }
                            }
                          }
                          await handlePushTagsToShopify(tagProduct.style_number, tagsString ?? undefined, originalTagsForPush);
                        }}
                        disabled={pushingTagStyle === tagProduct.style_number}
                        className="inline-flex items-center justify-center gap-2 rounded-lg border border-indigo-500/35 bg-indigo-500/25 px-4 py-2 text-xs font-bold text-indigo-100 transition-colors hover:bg-indigo-500/35 disabled:opacity-50"
                      >
                        <ShoppingBag size={14} />
                        
                        {Boolean(pushingTagStyle === tagProduct.style_number) ? "Sending…" : "Push to Shopify"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </>
        );
      })()}

      {hoverPreview && !enlargedImg && isTableColumnVisible("image") && (
        <div
          className="pointer-events-none fixed z-[100] h-56 w-40 overflow-hidden rounded-xl border border-dark-border bg-dark-bg3 shadow-2xl"
          style={{ left: hoverPreview.left, top: hoverPreview.top }}
        >
          <img src={hoverPreview.url} alt={hoverPreview.style} className="h-full w-full object-cover" />
        </div>
      )}
      {/* ═══════ Image Enlarge Modal ═══════ */}
      {
        enlargedImg && (
          <>
            <div className="fixed inset-0 bg-black/70 z-50" onClick={() => setEnlargedImg(null)} />
            <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setEnlargedImg(null)}>
              <div className="relative max-w-lg max-h-[80vh] rounded-2xl overflow-hidden border border-dark-border shadow-2xl" onClick={e => e.stopPropagation()}>
                <img src={enlargedImg} alt="Enlarged" className="max-w-full max-h-[80vh] object-contain" />
                <button onClick={() => setEnlargedImg(null)}
                  className="absolute top-2 right-2 bg-black/60 text-white rounded-full w-7 h-7 flex items-center justify-center hover:bg-black/80">
                  <X size={14} />
                </button>
              </div>
            </div>
          </>
        )
      }

      {/* ═══════ Graph Popup (Views or Sold) ═══════ */}
      {/* Inventory KPI Modal */}
      {
        inventoryKpiProduct && (() => {
          const items = STORES.map(store => {
            const value = (inventoryKpiProduct as any)[`${store}_inventory`] as number | null | undefined;
            const numericValue = typeof value === "number" && Number.isFinite(value) ? value : null;
            return {
              store,
              label: STORE_LABELS[store],
              value: numericValue,
              productId: (inventoryKpiProduct as any)[`${store}_product_id`],
            };
          });
          const present = items.filter(item => item.value !== null);
          const isSynced = present.length === STORES.length && present.every(item => item.value === present[0]?.value);
          const maxInventory = Math.max(1, ...items.map(item => item.value ?? 0));
          const issueInfo = getInventoryIssueInfo(inventoryKpiProduct);

          return (
            <>
              <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setInventoryKpiProduct(null)} />
              <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => setInventoryKpiProduct(null)}>
                <div className="w-full max-w-2xl rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
                  <div className="flex items-start justify-between gap-4 border-b border-dark-border px-5 py-4">
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Inventory KPI</div>
                      <div className="mt-1 text-lg font-bold text-dark-text">Style {inventoryKpiProduct.style_number}</div>
                      <div className="mt-1 text-xs text-dark-text3">4-store inventory comparison from saved live data</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`rounded-md border px-2.5 py-1 text-[10px] font-bold ${issueInfo.cls}`}>{issueInfo.label}</span>
                      <button onClick={() => setInventoryKpiProduct(null)} className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
                        <X size={16} />
                      </button>
                    </div>
                  </div>

                  <div className="grid gap-3 px-5 py-4 sm:grid-cols-4">
                    {items.map(item => {
                      const missing = item.value === null;
                      const differs = !missing && !isSynced && present.length > 1;
                      const width = `${Math.max(6, Math.round(((item.value ?? 0) / maxInventory) * 100))}%`;
                      return (
                        <div key={item.store} className={`rounded-lg border p-3 ${missing ? "border-amber-500/25 bg-amber-500/10" : differs ? "border-red-500/25 bg-red-500/10" : "border-emerald-500/20 bg-emerald-500/10"}`}>
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">{item.label}</div>
                            <span className={`h-2 w-2 rounded-full ${missing ? "bg-amber-300" : differs ? "bg-red-300" : "bg-emerald-300"}`} />
                          </div>
                          <div className="mt-3 text-2xl font-bold text-dark-text">{missing ? "--" : item.value?.toLocaleString()}</div>
                          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-dark-bg">
                            <div className={`h-full rounded-full ${missing ? "bg-amber-400" : differs ? "bg-red-400" : "bg-emerald-400"}`} style={{ width }} />
                          </div>
                          <div className="mt-2 truncate text-[10px] text-dark-text3" title={String(item.productId || "Missing product id")}>{item.productId ? `Product ID ${item.productId}` : "Missing product id"}</div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="border-t border-dark-border px-5 py-4">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="rounded-lg border border-dark-border bg-dark-bg p-3">
                        <div className="text-[10px] font-semibold uppercase text-dark-text3">Result</div>
                        <div className={`mt-1 text-sm font-bold ${isSynced ? "text-emerald-300" : "text-red-300"}`}>{isSynced ? "Inventory synced" : "Needs inventory sync"}</div>
                      </div>
                      <div className="rounded-lg border border-dark-border bg-dark-bg p-3">
                        <div className="text-[10px] font-semibold uppercase text-dark-text3">Total Visible Stock</div>
                        <div className="mt-1 text-sm font-bold text-emerald-300">{(inventoryKpiProduct.total_inventory || 0).toLocaleString()}</div>
                      </div>
                      <div className="rounded-lg border border-dark-border bg-dark-bg p-3">
                        <div className="text-[10px] font-semibold uppercase text-dark-text3">Last Live Check</div>
                        <div className="mt-1 truncate text-sm font-bold text-dark-text2">{inventoryKpiProduct.live_inventory_checked_at || "Saved DB data"}</div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </>
          );
        })()
      }
      {
        gmcApprovalProduct && (
          <>
            <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setGmcApprovalProduct(null)} />
            <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => setGmcApprovalProduct(null)}>
              <div className="w-full max-w-lg rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
                <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">GMC Approval Reason</div>
                    <div className="mt-1 text-sm font-bold text-dark-text">{gmcApprovalProduct.style_number}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setAssignTaskProduct(gmcApprovalProduct)}
                      className="flex items-center gap-1.5 rounded-md border border-emerald-500/20 bg-emerald-500/15 px-2.5 py-1 text-[10px] font-medium text-emerald-400 transition-colors hover:bg-emerald-500/25"
                      title="Assign a work order for this product"
                    >
                      <ClipboardList size={11} /> Assign Task
                    </button>
                    <button onClick={() => setGmcApprovalProduct(null)} className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
                      <X size={16} />
                    </button>
                  </div>
                </div>

                <div className="space-y-4 px-5 py-4">
                  <div className="grid grid-cols-4 gap-2">
                    <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3">
                      <div className="text-[9px] font-semibold uppercase text-emerald-300">Approved</div>
                      <div className="mt-1 text-lg font-bold text-emerald-300">{gmcApprovalProduct.gmc_shopping_approved_count || 0}</div>
                    </div>
                    <div className="rounded-lg border border-red-500/20 bg-red-500/10 p-3">
                      <div className="text-[9px] font-semibold uppercase text-red-300">Disapproved</div>
                      <div className="mt-1 text-lg font-bold text-red-300">{gmcApprovalProduct.gmc_shopping_disapproved_count || 0}</div>
                    </div>
                    <div className="rounded-lg border border-sky-500/20 bg-sky-500/10 p-3">
                      <div className="text-[9px] font-semibold uppercase text-sky-300">Pending</div>
                      <div className="mt-1 text-lg font-bold text-sky-300">{gmcApprovalProduct.gmc_shopping_pending_count || 0}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border bg-dark-bg3 p-3">
                      <div className="text-[9px] font-semibold uppercase text-dark-text3">Unknown</div>
                      <div className="mt-1 text-lg font-bold text-dark-text2">{gmcApprovalProduct.gmc_shopping_unknown_count || 0}</div>
                    </div>
                  </div>

                  <div>
                    <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Top Reasons</div>
                    <div className="space-y-2">
                      {(gmcApprovalProduct.gmc_top_issues || []).length > 0 ? (
                        (gmcApprovalProduct.gmc_top_issues || []).slice(0, 6).map(issue => (
                          <div key={issue.description} className="flex items-start justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                            <div className="text-xs font-semibold text-dark-text2">{issue.description}</div>
                            <div className="shrink-0 rounded bg-dark-bg2 px-2 py-0.5 text-[10px] font-bold text-dark-text3">{issue.count}</div>
                          </div>
                        ))
                      ) : (
                        <div className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-3 text-xs text-dark-text3">
                          No item-level reason found in the latest GMC report.
                        </div>
                      )}
                    </div>
                  </div>

                  {(gmcApprovalProduct.gmc_top_codes || []).length > 0 && (
                    <div>
                      <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Issue Codes</div>
                      <div className="flex flex-wrap gap-1.5">
                        {(gmcApprovalProduct.gmc_top_codes || []).slice(0, 6).map(code => (
                          <span key={code.code} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] font-semibold text-dark-text2">
                            {code.code} - {code.count}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {!!gmcApprovalProduct.gmc_local_disapproved_count && (
                    <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                      Local inventory disapproved rows: {gmcApprovalProduct.gmc_local_disapproved_count}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </>
        )
      }

      {assignTaskProduct && (
        <ProductWorkOrderModal
          product={{
            styleNumber: assignTaskProduct.style_number,
            vendor: assignTaskProduct.vendor || undefined,
            price: assignTaskProduct.tdo_price ?? null,
            status: assignTaskProduct.gmc_approval_status || undefined,
            imageUrl: assignTaskProduct.first_image_url || undefined,
          }}
          initialTitle={`GMC ${getGmcApprovalInfo(assignTaskProduct).label}: ${assignTaskProduct.style_number}`}
          initialDescription={buildGmcTaskDescription(assignTaskProduct)}
          onClose={() => setAssignTaskProduct(null)}
          onSuccess={() => setAssignTaskProduct(null)}
        />
      )}

      {showPushHistory && (
        <>
          <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setShowPushHistory(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => setShowPushHistory(false)}>
            <div className="w-full max-w-4xl overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
              <div className="flex items-start justify-between gap-4 border-b border-dark-border px-5 py-4">
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Same-day Push History</div>
                  <h3 className="mt-1 text-base font-bold text-dark-text">Shopify Push History</h3>
                  <p className="mt-1 text-xs text-dark-text3">{pushHistory?.date || todayForPushHistory()}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button aria-busy={Boolean(pushHistoryLoading)} type="button" className="btn-secondary h-9" onClick={loadPushHistory} disabled={pushHistoryLoading}>
                    <RefreshCw size={13} />
                    {(pushHistoryLoading) ? "Refreshing…" : "Refresh"}
                  </button>
                  <button type="button" className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" onClick={() => setShowPushHistory(false)} title="Close">
                    <X size={18} />
                  </button>
                </div>
              </div>

              <div className="p-5">
                {pushHistoryError && (
                  <div className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-300">
                    {pushHistoryError}
                  </div>
                )}

                <div className="mb-4 grid grid-cols-4 gap-3">
                  <div className="rounded-lg border border-dark-border bg-dark-bg px-3 py-3">
                    <div className="text-[10px] font-bold uppercase text-dark-text3">Total</div>
                    <div className="mt-1 text-xl font-black text-dark-text">{pushHistory?.summary?.total ?? 0}</div>
                  </div>
                  <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-3">
                    <div className="text-[10px] font-bold uppercase text-emerald-300/80">Done</div>
                    <div className="mt-1 text-xl font-black text-emerald-300">{pushHistory?.summary?.done ?? 0}</div>
                  </div>
                  <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-3">
                    <div className="text-[10px] font-bold uppercase text-red-300/80">Failed</div>
                    <div className="mt-1 text-xl font-black text-red-300">{pushHistory?.summary?.failed ?? 0}</div>
                  </div>
                  <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3 py-3">
                    <div className="text-[10px] font-bold uppercase text-indigo-300/80">Pending</div>
                    <div className="mt-1 text-xl font-black text-indigo-300">{pushHistory?.summary?.pending ?? 0}</div>
                  </div>
                </div>

                <div className="max-h-[55vh] overflow-auto rounded-lg border border-dark-border">
                  <ColorableTable id="ProductsPage2-6"><table className="min-w-full text-xs">
                    <thead className="sticky top-0 bg-dark-bg3 text-dark-text3">
                      <tr>
                        <th className="px-3 py-2 text-left font-bold uppercase">Time</th>
                        <th className="px-3 py-2 text-left font-bold uppercase">Style</th>
                        <th className="px-3 py-2 text-left font-bold uppercase">Action</th>
                        <th className="px-3 py-2 text-left font-bold uppercase">Status</th>
                        <th className="px-3 py-2 text-left font-bold uppercase">Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-dark-border">
                      {<TableLoadingBoundary loading={Boolean(pushHistoryLoading && !(pushHistory?.history || []).length)} colSpan={5} skeleton={<PageSkeleton name="history" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={5} rowHeight={40} columns={["Time","Style","Action","Status","Message"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "20.00%" }))} /></PageSkeleton>}>{(pushHistory?.history || []).length === 0 ? (
                        <tr><td colSpan={5} className="px-3 py-8 text-center text-dark-text3">No pushes found for today.</td></tr>
                      ) : (
                        (pushHistory?.history || []).map(item => (
                          <tr key={item.id} className="hover:bg-dark-bg/60">
                            <td className="whitespace-nowrap px-3 py-2 text-dark-text2">{fmtPushHistoryTime(item.processed_at || item.created_at)}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-bold text-indigo-300">{item.style_number}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-dark-text">{pushActionLabel(item.action_type)}</td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <span className={`rounded-md px-2 py-1 text-[10px] font-bold uppercase ${item.status === "done" ? "bg-emerald-500/15 text-emerald-300" : item.status === "failed" ? "bg-red-500/15 text-red-300" : "bg-indigo-500/15 text-indigo-300"}`}>
                                {item.status}
                              </span>
                            </td>
                            <td className="max-w-[360px] px-3 py-2 text-dark-text2">
                              <span className="line-clamp-2" title={item.result_message || ""}>{item.result_message || "-"}</span>
                            </td>
                          </tr>
                        ))
                      )}</TableLoadingBoundary>}
                    </tbody>
                  </table></ColorableTable>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {pricePushing && !showSavedPriceQueue && (
        <button
          type="button"
          onClick={() => setShowSavedPriceQueue(true)}
          className="fixed left-1/2 top-4 z-[9999] w-[430px] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-2xl border border-indigo-400/35 bg-dark-bg2/95 p-4 text-left shadow-[0_18px_60px_rgba(0,0,0,0.45)] backdrop-blur transition hover:-translate-y-0.5 hover:border-indigo-300/60 hover:shadow-[0_22px_70px_rgba(0,0,0,0.55)]"
          title="Open push progress"
          aria-label="Open push progress"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-400/35 bg-indigo-500/15 text-indigo-200">
              <RefreshCw className="h-4 w-4 " />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Push Progress</div>
                  <div className="mt-1 truncate text-sm font-bold text-dark-text">
                    {pricePushTarget === "faire" ? "Faire Price Push" : "Shopify Price Push"}
                  </div>
                </div>
                <div className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2.5 py-1 text-xs font-bold text-indigo-100">
                  {Math.round(((pricePushStats.pushed + pricePushStats.failed) / priceProgressTotal) * 100)}%
                </div>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-[11px] font-semibold">
                <div className="rounded-lg border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-2 text-indigo-200">
                  <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wide text-indigo-200/70">
                    <span className="h-1.5 w-1.5 rounded-full bg-indigo-300" />
                    Queued
                  </div>
                  <div className="mt-0.5 text-sm font-black">{priceQueueDisplayCount}</div>
                </div>
                <div className="rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-2 text-emerald-200">
                  <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wide text-emerald-200/70">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />
                    Pushed
                  </div>
                  <div className="mt-0.5 text-sm font-black">{pricePushStats.pushed}</div>
                </div>
                <div className="rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 py-2 text-red-200">
                  <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wide text-red-200/70">
                    <span className="h-1.5 w-1.5 rounded-full bg-red-300" />
                    Failed
                  </div>
                  <div className="mt-0.5 text-sm font-black">{pricePushStats.failed}</div>
                </div>
              </div>
              <div className="mt-3">
                <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold text-dark-text3">
                  <span>{pricePushStats.pushed + pricePushStats.failed}/{priceProgressTotal} processed</span>
                  <span>Click for details</span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-dark-bg3 ring-1 ring-white/5">
                  <div className="flex h-full w-full">
                    <div className="bg-emerald-400 transition-all" style={{ width: `${pushedPct}%` }} />
                    <div className="bg-red-400 transition-all" style={{ width: `${failedPct}%` }} />
                    <div className="bg-indigo-400/80 transition-all" style={{ width: `${queuedPct}%` }} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </button>
      )}

      {tagPushing && !showSavedTagQueue && (
        <button
          type="button"
          onClick={() => setShowSavedTagQueue(true)}
          className="fixed left-1/2 top-4 z-[9999] w-[430px] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-2xl border border-indigo-400/35 bg-dark-bg2/95 p-4 text-left shadow-[0_18px_60px_rgba(0,0,0,0.45)] backdrop-blur transition hover:-translate-y-0.5 hover:border-indigo-300/60 hover:shadow-[0_22px_70px_rgba(0,0,0,0.55)]"
          title="Open tag push progress"
          aria-label="Open tag push progress"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-400/35 bg-indigo-500/15 text-indigo-200">
              <RefreshCw className="h-4 w-4 " />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Push Progress</div>
                  <div className="mt-1 truncate text-sm font-bold text-dark-text">Shopify Tags Push</div>
                </div>
                <div className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2.5 py-1 text-xs font-bold text-indigo-100">
                  {Math.round(((tagPushStats.pushed + tagPushStats.failed) / tagProgressTotal) * 100)}%
                </div>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-[11px] font-semibold">
                <div className="rounded-lg border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-2 text-indigo-200">
                  <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wide text-indigo-200/70">
                    <span className="h-1.5 w-1.5 rounded-full bg-indigo-300" />
                    Queued
                  </div>
                  <div className="mt-0.5 text-sm font-black">{tagQueueDisplayCount}</div>
                </div>
                <div className="rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-2 text-emerald-200">
                  <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wide text-emerald-200/70">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />
                    Pushed
                  </div>
                  <div className="mt-0.5 text-sm font-black">{tagPushStats.pushed}</div>
                </div>
                <div className="rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 py-2 text-red-200">
                  <div className="flex items-center gap-1.5 text-[9px] uppercase tracking-wide text-red-200/70">
                    <span className="h-1.5 w-1.5 rounded-full bg-red-300" />
                    Failed
                  </div>
                  <div className="mt-0.5 text-sm font-black">{tagPushStats.failed}</div>
                </div>
              </div>
              <div className="mt-3">
                <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold text-dark-text3">
                  <span>{tagPushStats.pushed + tagPushStats.failed}/{tagProgressTotal} processed</span>
                  <span>Click for details</span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-dark-bg3 ring-1 ring-white/5">
                  <div className="flex h-full w-full">
                    <div className="bg-emerald-400 transition-all" style={{ width: `${tagPushedPct}%` }} />
                    <div className="bg-red-400 transition-all" style={{ width: `${tagFailedPct}%` }} />
                    <div className="bg-indigo-400/80 transition-all" style={{ width: `${tagQueuedPct}%` }} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </button>
      )}

      {showSavedPriceQueue && (
        <>
          <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setShowSavedPriceQueue(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => setShowSavedPriceQueue(false)}>
            <div className="w-full max-w-2xl rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
              <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Push to Shopify</div>
                  <div className="mt-1 text-sm font-bold text-dark-text">{savedPriceItems.length} ready to push with Faire price</div>
                </div>
                <button onClick={() => setShowSavedPriceQueue(false)} className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
                  <X size={16} />
                </button>
              </div>

              <div className="border-b border-dark-border px-5 py-4">
                <div className="grid grid-cols-[120px_1fr] gap-4">
                  <div className="relative flex h-28 w-28 items-center justify-center rounded-full border border-dark-border bg-dark-bg3">
                    <div
                      className="absolute inset-2 rounded-full"
                      style={{
                        background: `conic-gradient(#34d399 0 ${pushedPct}%, #f87171 ${pushedPct}% ${pushedPct + failedPct}%, #818cf8 ${pushedPct + failedPct}% ${pushedPct + failedPct + queuedPct}%, rgb(var(--bg2)) ${pushedPct + failedPct + queuedPct}% 100%)`,
                      }}
                    />
                    <div className="relative flex h-20 w-20 flex-col items-center justify-center rounded-full border border-dark-border bg-dark-bg2">
                      <div className="text-xl font-black text-dark-text">{priceProgressTotal === 1 && savedPriceItems.length === 0 && pricePushStats.pushed === 0 && pricePushStats.failed === 0 ? 0 : priceProgressTotal}</div>
                      <div className="text-[9px] font-semibold uppercase text-dark-text3">Total</div>
                    </div>
                  </div>

                  <div className="min-w-0">
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-indigo-300">
                          <span className="h-2 w-2 rounded-full bg-indigo-400" /> Queued
                        </div>
                        <div className="mt-1 text-lg font-bold text-indigo-200">{priceQueueDisplayCount}</div>
                      </div>
                      <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-emerald-300">
                          <span className="h-2 w-2 rounded-full bg-emerald-400" /> Pushed
                        </div>
                        <div className="mt-1 text-lg font-bold text-emerald-300">{pricePushStats.pushed}</div>
                      </div>
                      <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-red-300">
                          <span className="h-2 w-2 rounded-full bg-red-400" /> Failed
                        </div>
                        <div className="mt-1 text-lg font-bold text-red-300">{pricePushStats.failed}</div>
                      </div>
                    </div>

                    <div className="mt-3 rounded-lg border border-dark-border bg-dark-bg3 p-3">
                      <div className="mb-2 flex items-center justify-between text-[10px] text-dark-text3">
                        <span>{pricePushStats.pushed > 0 || pricePushStats.failed > 0 ? "Last push progress" : "Waiting to push"}</span>
                        <span>{Math.round(((pricePushStats.pushed + pricePushStats.failed) / priceProgressTotal) * 100)}% processed</span>
                      </div>
                      <div className="h-2.5 overflow-hidden rounded-full bg-dark-bg2">
                        <div className="flex h-full w-full">
                          <div className="bg-emerald-400 transition-all" style={{ width: `${pushedPct}%` }} />
                          <div className="bg-red-400 transition-all" style={{ width: `${failedPct}%` }} />
                          <div className="bg-indigo-400/80 transition-all" style={{ width: `${queuedPct}%` }} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="max-h-[55vh] overflow-y-auto px-5 py-4">
                {savedPriceItems.length === 0 ? (
                  <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">
                    No saved price updates yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {savedPriceItems.map(item => (
                      <div key={item.product.style_number} className="flex items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                        {item.product.first_image_url ? (
                          <img src={item.product.first_image_url} alt={item.product.style_number} className="h-12 w-9 shrink-0 rounded object-cover" />
                        ) : (
                          <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dark-border bg-dark-bg2">
                            <Package size={12} className="text-dark-text3" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-bold text-indigo-300">{item.product.style_number}</div>
                          <div className="mt-0.5 truncate text-[10px] text-dark-text3">{item.product.vendor || "-"}</div>
                        </div>
                        <div className="grid shrink-0 grid-cols-3 gap-2 text-right">
                          <div className="rounded-md border border-dark-border bg-dark-bg2 px-2 py-1">
                            <div className="text-[9px] font-semibold uppercase text-dark-text3">Retail</div>
                            <div className="text-xs font-bold text-dark-text">${item.retail}</div>
                          </div>
                          <div className="rounded-md border border-dark-border bg-dark-bg2 px-2 py-1">
                            <div className="text-[9px] font-semibold uppercase text-dark-text3">Wholesale</div>
                            <div className="text-xs font-bold text-dark-text">${item.wholesale}</div>
                          </div>
                          <div className="rounded-md border border-dark-border bg-dark-bg2 px-2 py-1">
                            <div className="text-[9px] font-semibold uppercase text-dark-text3">Faire</div>
                            <div className="text-xs font-bold text-dark-text">${item.faire}</div>
                          </div>
                        </div>
                        <button
                          onClick={() => removeSavedPrice(item.product.style_number)}
                          disabled={pushingPriceStyle !== null}
                          className="shrink-0 rounded-md border border-red-500/30 bg-red-500/10 p-1.5 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                          title="Remove saved price"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-dark-border px-5 py-4">
                <button
                  onClick={() => setShowSavedPriceQueue(false)}
                  className="rounded-md border border-dark-border bg-dark-bg3 px-3 py-2 text-xs font-semibold text-dark-text2 hover:text-dark-text disabled:opacity-40"
                >
                  Close
                </button>
                <div className="flex items-center gap-2">
                  <button
                    onClick={pushSavedPricesToFaire}
                    disabled={savedPriceItems.length === 0 || pushingPriceStyle !== null || !auth.canSubEditPush("products")}
                    className="rounded-lg border border-amber-500/30 bg-amber-500/15 px-4 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {pricePushTarget === "faire" ? "Pushing..." : "Push Faire"}
                  </button>
                  <button
                    onClick={pushSavedPricesToShopify}
                    disabled={savedPriceItems.length === 0 || pushingPriceStyle !== null || !auth.canSubEditPush("products")}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {pricePushTarget === "shopify" ? "Pushing..." : "Push to Shopify"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}


      {singleEditStyle && (() => {
        const product = singleEditProduct;
        const singleProducts = product ? [product] : [];
        const canEditCurrentSingleMode =
          singleEditMode === "tags" ? auth.canSubEditPushEditTags("products") :
            singleEditMode === "googleLabel" ? auth.canSubEditPushEditGoogleLabel("products") :
              singleEditMode === "status" ? auth.canSubEditPushEditStatus("products") :
                singleEditMode === "price" ? auth.canSubEditPushEditPrice("products") :
                  singleEditMode === "publishChannels" ? auth.canSubEditPushEditPublishChannels("products") :
                    singleEditMode === "notes" ? auth.canSubEditPushEditNotes("products") : true;
        const singlePushOptions = singleEditMode === "tags" ? bulkTagOptions : singleEditMode === "status" ? [...BULK_STATUS_OPTIONS] : singleEditMode === "price" || singleEditMode === "publishChannels" || singleEditMode === "notes" || singleEditMode === "work" || singleEditMode === "access" || singleEditMode === "analytics" || singleEditMode === "taskTracker" ? [] : bulkGoogleLabelDbOptions;
        const singleModeLabel = () => {
          if (singleEditMode === "tags") return "All Tags";
          if (singleEditMode === "googleLabel") return "google_shopping_label_0";
          if (singleEditMode === "status") return "Status";
          if (singleEditMode === "price") return "Price";
          if (singleEditMode === "publishChannels") return "Publish Channels";
          if (singleEditMode === "work") return "Work";
          if (singleEditMode === "notes") return "Notes";
          if (singleEditMode === "access") return "Access";
          return "Analytics";
        };
        const singleValuePlaceholder = () => {
          if (singleEditMode === "tags") return "Select tag";
          if (singleEditMode === "status") return "Select status";
          if (singleEditMode === "price") return "Enter price";
          if (singleEditMode === "publishChannels") return "No value needed";
          if (singleEditMode === "notes") return "Write note";
          return "Select Google Label";
        };
        const singleCurrentValue = (item: Product) => {
          if (singleEditMode === "tags") return parseTagList(item.current_target_tags).join(", ") || "-";
          if (singleEditMode === "status") return bulkStatusSummary(item);
          if (singleEditMode === "price") return `Retail: ${priceInputValue(item.tdo_price) || "-"} | Wholesale: ${priceInputValue(getWholesalePrice(item)) || "-"}`;
          if (singleEditMode === "publishChannels") return availableShopifyStoreLabels(item).join(", ") || "No Shopify links";
          if (singleEditMode === "notes") return noteDrafts[item.style_number] ?? productNotes[item.style_number] ?? "";
          return getRowCustomLabelDraft(item) || "-";
        };
        const closeEditSection = () => setSingleEditStyle(null);
        return (
          <>
            <div className="tdo-dialog-scrim fixed inset-0 z-50 bg-black/60" onClick={() => !bulkPushing && closeEditSection()} />
            <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => !bulkPushing && closeEditSection()}>
              <div className="flex h-[calc(100vh-1.5rem)] max-h-[calc(100vh-1.5rem)] w-full max-w-none flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" style={{ width: "calc(100vw - 1rem)" }} onClick={e => e.stopPropagation()}>
                <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Edit Section</div>
                    <div className="mt-1 text-sm font-bold text-dark-text">{product ? `1 selected style - ${product.style_number}` : singleEditStyle}</div>
                  </div>
                  {auth.canEdit("products") && currentBulkAccessKey && (
                    <div className="ml-auto hidden w-fit max-w-[520px] rounded-md border border-dark-border bg-dark-bg px-1.5 py-1 lg:block">
                      <div className="flex min-w-0 items-center justify-end gap-1.5">
                        <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-dark-text3">
                          <Users size={12} className="text-indigo-300" />
                          <span className="hidden xl:inline">{currentBulkAccessLabel} Access</span><span className="xl:hidden">Access</span>
                        </div>
                        <div className="relative w-[170px] shrink-0">
                          <button
                            type="button"
                            onClick={() => setBulkAccessDropdownOpen(open => !open)}
                            className="input-field flex h-7 w-full items-center justify-between gap-1.5 px-2 text-left text-[10px]"
                          >
                            <span className="truncate">
                              {selectedBulkAccessIds.length === 0
                                ? "Select users"
                                : selectedBulkAccessIds.length === 1
                                  ? bulkAccessUsers.find(u => Number(u.user_id) === selectedBulkAccessIds[0])?.name || "1 user selected"
                                  : `${selectedBulkAccessIds.length} users selected`}
                            </span>
                            <ChevronDown size={13} className={`shrink-0 text-dark-text3 transition-transform ${bulkAccessDropdownOpen ? "rotate-180" : ""}`} />
                          </button>
                          {bulkAccessDropdownOpen && (
                            <div className="absolute left-0 top-full z-50 mt-1 w-80 rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/50">
                              <div className="mb-1 flex items-center justify-between gap-2 border-b border-dark-border/70 pb-1.5 text-[10px]">
                                <button
                                  type="button"
                                  onClick={() => setBulkAccessSelectedUsers(Object.fromEntries(bulkAccessUsers.map(u => [u.user_id, true])) as Record<number, boolean>)}
                                  className="font-semibold text-indigo-300 hover:text-indigo-200"
                                >
                                  Select all
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setBulkAccessSelectedUsers({})}
                                  className="font-semibold text-red-300 hover:text-red-200"
                                >
                                  Clear
                                </button>
                              </div>
                              <div className="custom-scrollbar max-h-56 space-y-1 overflow-y-auto pr-1">
                                {<PageLoadingBoundary loading={Boolean(bulkAccessLoading)} compact skeleton={<PageSkeleton name="users" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-center gap-2"><SkBlock width={18} height={18} /><SkBlock width="65%" height={10} /></div>)}</div></PageSkeleton>}>{(bulkAccessLoading) ? null : (bulkAccessUsers.length === 0 ? (
                                  <div className="px-2 py-3 text-center text-[11px] text-dark-text3">No Products access users</div>
                                ) : bulkAccessUsers.map(user => {
                                  const checked = Boolean(bulkAccessSelectedUsers[user.user_id]);
                                  const rule = getBulkAccessUserRule(user.user_id);
                                  return (
                                    <button
                                      key={user.user_id}
                                      type="button"
                                      onClick={() => setBulkAccessSelectedUsers(prev => ({ ...prev, [user.user_id]: !prev[user.user_id] }))}
                                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors ${checked ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"}`}
                                    >
                                      <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border shadow-inner ${checked ? "border-indigo-300 bg-indigo-500 text-white shadow-indigo-900/40" : "border-slate-400/80 bg-slate-700/70 text-transparent"}`}>
                                        {checked && <Check size={11} />}
                                      </span>
                                      <span className="min-w-0 flex-1">
                                        <span className="block truncate font-semibold">{user.name}</span>
                                        <span className="block truncate text-[10px] text-dark-text3">{user.email}</span>
                                      </span>
                                      <span className="flex shrink-0 items-center gap-1" onClick={e => e.stopPropagation()}>
                                        <button type="button" disabled={bulkAccessSaving} onClick={() => saveBulkAccessUserRule(user.user_id, "can_view", !rule.can_view)} className={`flex h-6 w-6 items-center justify-center rounded border transition-colors disabled:opacity-50 ${rule.can_view ? "border-indigo-500/50 bg-indigo-500/25 text-indigo-100" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title={`${user.name} view`}><Eye size={12} /></button>
                                        <button type="button" disabled={bulkAccessSaving} onClick={() => saveBulkAccessUserRule(user.user_id, "can_edit", !rule.can_edit)} className={`flex h-6 w-6 items-center justify-center rounded border transition-colors disabled:opacity-50 ${rule.can_edit ? "border-emerald-500/50 bg-emerald-500/25 text-emerald-100" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title={`${user.name} edit`}><Edit2 size={12} /></button>
                                      </span>
                                    </button>
                                  );
                                }))}</PageLoadingBoundary>}
                              </div>
                            </div>
                          )}
                        </div>
                        {(() => {
                          const rule = getSelectedBulkAccessRule();
                          return (
                            <>
                              <button
                                type="button"
                                disabled={selectedBulkAccessIds.length === 0}
                                onClick={() => setSelectedBulkTabAccess("can_view", !rule.can_view)}
                                className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${rule.can_view ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}
                                title={`${currentBulkAccessLabel} view access`}
                              >
                                <Eye size={12} />
                              </button>
                              <button
                                type="button"
                                disabled={selectedBulkAccessIds.length === 0}
                                onClick={() => setSelectedBulkTabAccess("can_edit", !rule.can_edit)}
                                className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${rule.can_edit ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}
                                title={`${currentBulkAccessLabel} edit access`}
                              >
                                <Edit2 size={12} />
                              </button>
                            </>
                          );
                        })()}
                        <button aria-busy={Boolean(bulkAccessSaving)}
                          type="button"
                          disabled={selectedBulkAccessIds.length === 0 || bulkAccessSaving}
                          onClick={saveSelectedBulkTabAccess}
                          className="ml-0 flex h-7 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-1.5 text-[10px] font-bold text-indigo-200 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {bulkAccessSaved ? <Check size={12} className="text-emerald-300" /> : <Shield size={12} />}
                          {bulkAccessSaving ? "Saving" : bulkAccessSaved ? "Saved" : "Save"}
                        </button>
                      </div>
                      {bulkAccessError && <div className="mt-1 text-[10px] font-semibold text-red-300">{bulkAccessError}</div>}
                    </div>
                  )}
                  <button onClick={closeEditSection} disabled={bulkPushing} className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-40">
                    <X size={16} />
                  </button>
                </div>

                <div className="shrink-0 flex flex-wrap items-center gap-3 border-b border-dark-border px-5 py-3">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <div className="flex min-w-0 flex-wrap gap-1 rounded-lg border border-dark-border bg-dark-bg px-1 py-1">
                      {([
                        ["tags", "All Tags"],
                        ["googleLabel", "Google Label"],
                        ["status", "Status"],
                        ["price", "Price"],
                        ["publishChannels", "Publish Channels"],
                        ["work", "Work"],
                        ["notes", "Notes"],
                        ["access", "Access"],
                        ["analytics", "Analytics"],
                        ["taskTracker", "Task Tracker"],
                      ] as [SingleEditMode, string][]).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            setSingleEditMode(mode);
                            setBulkPushValue("");
                            setBulkCustomOpen(false);
                            setBulkCustomDraft("");
                            setBulkTagPickerOpen(false);
                            setBulkValuePickerOpen(false);
                            setBulkPriceDraft({ retail: "", wholesale: "" });
                            setBulkRowValues({});
                            setBulkRowCustomDrafts({});
                            setBulkRowPriceDrafts({});
                            setBulkSelectedSalesChannels({});
                          }}
                          className={`rounded-md px-3 py-2 text-xs font-bold transition-colors ${singleEditMode === mode ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {singleEditMode === "publishChannels" && (
                      <div className="basis-full max-h-[34vh] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-3 text-xs text-dark-text2">
                        <div className="mb-2 text-[10px] font-bold uppercase tracking-wide text-dark-text3">Sales Channels</div>
                        {<PageLoadingBoundary loading={Boolean(bulkSalesChannelsLoading)} compact skeleton={<PageSkeleton name="sales channels" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-center gap-2"><SkBlock width={18} height={18} /><SkBlock width="65%" height={10} /></div>)}</div></PageSkeleton>}>{(bulkSalesChannelsLoading) ? null : (bulkSalesChannelsError ? (
                          <div className="text-red-300">{bulkSalesChannelsError}</div>
                        ) : (
                          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
                            {STORES.map(store => {
                              const channels = bulkSalesChannels[store] || [];
                              const selectableChannels = channels.filter(channel => !channel.id.startsWith("error:"));
                              const selectedCount = getSelectedPublicationIds(store).length;
                              return (
                                <div key={store} className="flex max-h-56 min-h-0 flex-col rounded-md border border-dark-border bg-dark-bg px-2 py-2">
                                  <div className="mb-2 flex items-center justify-between gap-2">
                                    <div className="font-bold text-indigo-300">{store.toUpperCase()}</div>
                                    {selectableChannels.length > 0 && (
                                      <button
                                        type="button"
                                        disabled={!canEditCurrentSingleMode}
                                        onClick={() => toggleAllSalesChannelsForStore(store, selectedCount !== selectableChannels.length)}
                                        className="rounded border border-dark-border px-2 py-0.5 text-[10px] font-semibold text-dark-text3 hover:text-dark-text2 disabled:opacity-40"
                                      >
                                        {selectedCount === selectableChannels.length ? "Clear" : "All"}
                                      </button>
                                    )}
                                  </div>
                                  {channels.length ? (
                                    <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
                                      {channels.map(channel => channel.id.startsWith("error:") ? (
                                        <div key={channel.id} className="text-[11px] leading-4 text-red-300">{channel.name}</div>
                                      ) : (
                                        <label key={channel.id} className={`flex cursor-pointer items-start gap-2 rounded border border-dark-border/60 bg-dark-bg2 px-2 py-1.5 text-[11px] text-dark-text2 hover:border-indigo-500/40 ${!canEditCurrentSingleMode ? "pointer-events-none" : ""}`}>
                                          <input
                                            type="checkbox"
                                            checked={Boolean(bulkSelectedSalesChannels[store]?.[channel.id])}
                                            onChange={() => toggleSalesChannel(store, channel.id)}
                                            className="mt-0.5 rounded bg-dark-bg3 border-dark-border text-indigo-500 focus:ring-0 focus:ring-offset-0"
                                          />
                                          <span className="leading-4">{channel.name}</span>
                                        </label>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="text-[11px] text-dark-text3">No channels loaded</div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ))}</PageLoadingBoundary>}
                      </div>
                    )}
                  </div>
                  {singleEditMode === "status" ? (
                    <div className="ml-auto flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
                      <button
                        type="button"
                        onClick={() => product && pushSingleStatusGroup(product, "retail")}
                        disabled={!product || bulkPushing || !canEditCurrentSingleMode || !hasDraftStatusStore(product, "retail")}
                        className="min-h-9 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {bulkPushing ? "Pushing..." : "Retail Active Push"}
                      </button>
                      <button
                        type="button"
                        onClick={() => product && pushSingleStatusGroup(product, "wholesale")}
                        disabled={!product || bulkPushing || !canEditCurrentSingleMode || !hasDraftStatusStore(product, "wholesale")}
                        className="min-h-9 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {bulkPushing ? "Pushing..." : "Wholesale Active Push"}
                      </button>
                    </div>
                  ) : singleEditMode === "work" || singleEditMode === "access" || singleEditMode === "analytics" || singleEditMode === "taskTracker" ? null : (
                    <button
                      onClick={singleEditMode === "notes" ? () => product && saveProductNote(product.style_number) : () => product && pushSingleEditToShopify(product)}
                      disabled={!product || bulkPushing || !canEditCurrentSingleMode || (singleEditMode !== "notes" && !hasSingleEditValueForProduct(product))}
                      className="ml-auto min-h-9 w-full shrink-0 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40 sm:w-auto"
                    >
                      {bulkPushing ? (singleEditMode === "notes" ? "Saving..." : "Pushing...") : singleEditMode === "notes" ? "Save Notes" : singleEditMode === "publishChannels" ? "Push Selected Channels" : "Push to Shopify for Style"}
                    </button>
                  )}
                </div>

                {singleEditMode !== "notes" && singleEditMode !== "publishChannels" && singleEditMode !== "work" && singleEditMode !== "access" && singleEditMode !== "analytics" && (
                  <div className="shrink-0 border-b border-dark-border px-5 py-3">
                    <div className="rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-3">
                      <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">{singleModeLabel()}</div>
                      {singleEditMode === "price" ? (
                        <div className="flex max-w-xl flex-wrap items-start gap-4">
                          <PriceInputWithModifiers
                            value={bulkPriceDraft.retail}
                            disabled={!canEditCurrentSingleMode}
                            onChange={val => setBulkPriceDraft(prev => ({ ...prev, retail: val }))}
                            placeholder="Retail price"
                            widthClass="w-[240px]"
                            theme="indigo"
                            pctMod={retailPctMod}
                            setPctMod={setRetailPctMod}
                            addMod={retailAddMod}
                            setAddMod={setRetailAddMod}
                            onApplyPct={() => adjustTopPrice("retail", "pct")}
                            onApplyAdd={() => adjustTopPrice("retail", "add")}
                          />

                          <PriceInputWithModifiers
                            value={bulkPriceDraft.wholesale}
                            disabled={!canEditCurrentSingleMode}
                            onChange={val => setBulkPriceDraft(prev => ({ ...prev, wholesale: val }))}
                            placeholder="Wholesale price"
                            widthClass="w-[250px]"
                            theme="emerald"
                            pctMod={wholesalePctMod}
                            setPctMod={setWholesalePctMod}
                            addMod={wholesaleAddMod}
                            setAddMod={setWholesaleAddMod}
                            onApplyPct={() => adjustTopPrice("wholesale", "pct")}
                            onApplyAdd={() => adjustTopPrice("wholesale", "add")}
                          />
                        </div>
                      ) : singleEditMode === "tags" ? (
                        <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-4">
                          <TagPrefixSelectorColumn title="Best Tag" disabled={!canEditCurrentSingleMode} themeColor="indigo" prefix="best" allTags={bulkTagOptions} exactTags={bulkBestTags} selectedTags={bulkSelectedTags} removeTags={bulkSelectedRemoveTags} removableTags={bulkSelectedCurrentTags} onToggleRemoveTag={toggleBulkRemoveTagValue} onToggleTag={toggleBulkTagValue} onToggleAll={selectAll => toggleBulkTagList(bulkBestTags, selectAll)} />
                          <TagPrefixSelectorColumn title="Top Tag" disabled={!canEditCurrentSingleMode} themeColor="emerald" prefix="top" allTags={bulkTagOptions} exactTags={bulkTopTags} selectedTags={bulkSelectedTags} removeTags={bulkSelectedRemoveTags} removableTags={bulkSelectedCurrentTags} onToggleRemoveTag={toggleBulkRemoveTagValue} onToggleTag={toggleBulkTagValue} onToggleAll={selectAll => toggleBulkTagList(bulkTopTags, selectAll)} />
                          <TagPrefixSelectorColumn title="Pin Tag" disabled={!canEditCurrentSingleMode} themeColor="cyan" prefix="pin" allTags={bulkTagOptions} exactTags={bulkPinTags} selectedTags={bulkSelectedTags} removeTags={bulkSelectedRemoveTags} removableTags={bulkSelectedCurrentTags} onToggleRemoveTag={toggleBulkRemoveTagValue} onToggleTag={toggleBulkTagValue} onToggleAll={selectAll => toggleBulkTagList(bulkPinTags, selectAll)} />
                          <TagPrefixSelectorColumn title="No Tag" disabled={!canEditCurrentSingleMode} themeColor="indigo" prefix="no" allTags={bulkTagOptions} exactTags={bulkNoTags} selectedTags={bulkSelectedTags} removeTags={bulkSelectedRemoveTags} removableTags={bulkSelectedCurrentTags} onToggleRemoveTag={toggleBulkRemoveTagValue} onToggleTag={toggleBulkTagValue} onToggleAll={selectAll => toggleBulkTagList(bulkNoTags, selectAll)} />
                          <TagPrefixSelectorColumn
                            title="Other / Custom Tags"
                            disabled={!canEditCurrentSingleMode}
                            themeColor="cyan"
                            prefix={null}
                            allTags={bulkTagOptions}
                            selectedTags={bulkSelectedTags}
                            removeTags={bulkSelectedRemoveTags}
                            removableTags={bulkSelectedCurrentTags}
                            onToggleRemoveTag={toggleBulkRemoveTagValue}
                            onToggleTag={toggleBulkTagValue}
                            onToggleAll={selectAll => toggleAllTagsInCategory(null, selectAll)}
                            customInput={
                              <div className="flex items-center gap-1.5">
                                <input
                                  value={bulkCustomDraft}
                                  onChange={e => setBulkCustomDraft(e.target.value)}
                                  onKeyDown={e => { if (e.key === "Enter") applyBulkCustomValue(); }}
                                  placeholder="Add custom tag"
                                  className="input-field h-8 min-w-0 flex-1 text-xs"
                                />
                                <button type="button" onClick={applyBulkCustomValue} disabled={!bulkCustomDraft.trim()} title="Add custom tag" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"><Plus size={14} /></button>
                              </div>
                            }
                          />
                        </div>
                      ) : (
                        <div className="flex max-w-xl flex-wrap items-center gap-2">
                          <div className="relative w-[360px] max-w-full">
                            <button type="button" onClick={() => setBulkValuePickerOpen(open => !open)} className="input-field flex h-9 w-full items-center justify-between text-left text-xs" title={singleEditMode === "status" ? "Select status to push" : "Select google_shopping_label_0 to push"}>
                              <span className="truncate">{bulkPushValue || singleValuePlaceholder()}</span>
                              <ChevronDown size={14} className={`shrink-0 text-dark-text3 transition-transform ${bulkValuePickerOpen ? "rotate-180" : ""}`} />
                            </button>
                            {bulkValuePickerOpen && (
                              <div className="absolute left-0 top-full z-50 mt-1 w-full rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/40">
                                <div className="max-h-56 overflow-y-auto pr-1">
                                  <button type="button" onClick={() => { setBulkPushValue(""); setBulkCustomOpen(false); setBulkCustomDraft(""); setBulkValuePickerOpen(false); }} className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors ${!bulkPushValue && !bulkCustomOpen ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3"}`}><span className="truncate">{singleValuePlaceholder()}</span></button>
                                  {singleEditMode !== "status" && (
                                    <button type="button" onClick={() => { setBulkCustomOpen(true); setBulkPushValue(""); setBulkCustomDraft(""); setBulkValuePickerOpen(false); }} className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors ${bulkCustomOpen ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3"}`}><span className="truncate">+ Custom add</span></button>
                                  )}
                                  {singlePushOptions.map(option => (
                                    <button key={option} type="button" onClick={() => { setBulkCustomOpen(false); setBulkCustomDraft(""); setBulkPushValue(option); setBulkValuePickerOpen(false); }} className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors ${bulkPushValue === option ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3"}`}><span className="truncate">{option}</span></button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                          {bulkCustomOpen && singleEditMode !== "status" && (
                            <>
                              <input value={bulkCustomDraft} disabled={!canEditCurrentSingleMode} onChange={e => setBulkCustomDraft(e.target.value)} onKeyDown={e => { if (e.key === "Enter") applyBulkCustomValue(); }} placeholder="Custom Google Label" className="input-field h-9 min-w-[220px] flex-1 text-xs disabled:opacity-40" />
                              <button type="button" onClick={applyBulkCustomValue} disabled={!bulkCustomDraft.trim() || !canEditCurrentSingleMode} title="Use custom value" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"><Plus size={15} /></button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="min-h-[220px] flex-1 overflow-y-auto px-5 py-4">
                  {!product ? (
                    <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Loading style data...</div>
                  ) : singleEditMode === "analytics" ? (
                    <ProductDrawer
                      embedded
                      styleNumber={product.style_number}
                      products={products}
                      onClose={closeEditSection}
                      onRefresh={() => { loadOverview(); fetchProducts(); }}
                      note={productNotes[product.style_number] ?? ""}
                      noteDraft={noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? ""}
                      canEditNotes={auth.canEdit("products")}
                      savingNote={savingNoteStyle === product.style_number}
                      onNoteDraftChange={(note) => setNoteDrafts(prev => ({ ...prev, [product.style_number]: note }))}
                      onSaveNote={() => saveProductNote(product.style_number)}
                      onSelectWorkOrder={(id) => setSelectedWorkOrderId(id)}
                    />
                  ) : singleEditMode === "work" ? (
                    <div className="min-h-[220px] h-[60vh]">
                      <WorkOrderKanban
                        workOrders={singleEditWorkOrders}
                        isAdmin={auth.canEdit("products")}
                        onSelectWorkOrder={(id: number) => setSelectedWorkOrderId(id)}
                        onStatusChange={(id: number, status: string) => handleSingleEditWorkOrderStatusChange(id, status)}
                        onPriorityChange={async (id: number, priority: string) => { await api.workOrders.update(id, { priority }); loadSingleEditWorkOrders(); }}
                        onUpdated={() => loadSingleEditWorkOrders()}
                      />
                    </div>
                  ) : singleEditMode === "access" ? (
                    <div className="p-2"><ProductsAccessTab /></div>
                  ) : singleEditMode === "taskTracker" ? (
                    <StyleTaskTracker
                      styleNumber={product.style_number}
                      onSelectWorkOrder={(id: number) => setSelectedWorkOrderId(id)}
                    />
                  ) : (
                    <div className="space-y-2">
                      {singleProducts.map(item => (
                        <div key={item.style_number} className="flex items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                          <button type="button" onClick={closeEditSection} title="Close edit section" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-red-500/40 bg-red-500/10 text-red-300 transition-colors hover:bg-red-500/20 hover:text-red-200"><X size={14} /></button>
                          {item.first_image_url ? (
                            <img src={item.first_image_url} alt={item.style_number} className="h-12 w-9 shrink-0 rounded object-cover" />
                          ) : (
                            <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dark-border bg-dark-bg2"><Package size={12} className="text-dark-text3" /></div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 flex-col gap-2">
                              <div className="min-w-0">
                                <div className="truncate text-xs font-bold text-indigo-300">{item.style_number}</div>
                                <div className="mt-0.5 truncate text-[10px] text-dark-text3">{item.vendor || "-"}</div>
                              </div>
                              {singleEditMode === "tags" && (
                                <div className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-1.5 py-1">
                                  <select
                                    value={bulkRowTagStoreSelections[item.style_number] || bulkTagStoreSelection}
                                    disabled={!canEditCurrentSingleMode}
                                    onChange={e => setBulkRowTagStoreSelections(prev => ({ ...prev, [item.style_number]: e.target.value as BulkTagStoreSelection }))}
                                    className="input-field h-7 w-[132px] max-w-full border-indigo-500/30 bg-dark-bg text-[11px] text-dark-text"
                                    title="Store to remove tags from for this style"
                                  >
                                    <option value="all">All stores</option>
                                    {availableShopifyStores(item).map(store => <option key={store} value={store}>{STORE_LABELS[store]}</option>)}
                                  </select>
                                  <button
                                    type="button"
                                    disabled={!canEditCurrentSingleMode}
                                    onClick={() => {
                                      setBulkRowRemoveAllTags(prev => ({ ...prev, [item.style_number]: !prev[item.style_number] }));
                                      setBulkRowValues(prev => {
                                        const next = { ...prev };
                                        delete next[item.style_number];
                                        return next;
                                      });
                                    }}
                                    className={`h-7 whitespace-nowrap rounded-md px-2 text-[11px] font-bold transition-colors ${bulkRowRemoveAllTags[item.style_number] ? "bg-red-600 text-white" : "border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20"}`}
                                    title={bulkRowRemoveAllTags[item.style_number] ? "Click again to cancel remove all for this style" : "Remove every current tag for this style"}
                                  >
                                    {bulkRowRemoveAllTags[item.style_number] ? "Undo remove all" : "Remove all tags"}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="min-w-[340px] rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-2 shadow-inner shadow-black/20">
                            <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">{singleModeLabel()}</div>
                            {singleEditMode === "price" ? (
                              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                <PriceInputWithModifiers value={bulkRowPriceDrafts[item.style_number]?.retail || ""} disabled={!canEditCurrentSingleMode} onChange={val => setBulkRowPriceDrafts(prev => ({ ...prev, [item.style_number]: { retail: val, wholesale: prev[item.style_number]?.wholesale || "" } }))} placeholder={bulkPriceDraft.retail ? `Top retail: ${bulkPriceDraft.retail}` : "Retail override"} heightClass="h-8" theme="indigo" pctMod={retailPctMod} setPctMod={setRetailPctMod} addMod={retailAddMod} setAddMod={setRetailAddMod} onApplyPct={() => adjustRowPrice(item, "retail", "pct")} onApplyAdd={() => adjustRowPrice(item, "retail", "add")} />
                                <PriceInputWithModifiers value={bulkRowPriceDrafts[item.style_number]?.wholesale || ""} disabled={!canEditCurrentSingleMode} onChange={val => setBulkRowPriceDrafts(prev => ({ ...prev, [item.style_number]: { retail: prev[item.style_number]?.retail || "", wholesale: val } }))} placeholder={bulkPriceDraft.wholesale ? `Top wholesale: ${bulkPriceDraft.wholesale}` : "Wholesale override"} heightClass="h-8" theme="emerald" pctMod={wholesalePctMod} setPctMod={setWholesalePctMod} addMod={wholesaleAddMod} setAddMod={setWholesaleAddMod} onApplyPct={() => adjustRowPrice(item, "wholesale", "pct")} onApplyAdd={() => adjustRowPrice(item, "wholesale", "add")} />
                              </div>
                            ) : singleEditMode === "notes" ? (
                              <textarea value={noteDrafts[item.style_number] ?? productNotes[item.style_number] ?? ""} readOnly={!canEditCurrentSingleMode} onChange={e => setNoteDrafts(prev => ({ ...prev, [item.style_number]: e.target.value }))} placeholder="Add note" className="input-field min-h-[96px] w-full resize-y text-xs" />
                            ) : singleEditMode === "tags" && bulkRowRemoveAllTags[item.style_number] ? (
                              <div className="max-w-full overflow-hidden rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">
                                Remove every current tag from {(bulkRowTagStoreSelections[item.style_number] || bulkTagStoreSelection) === "all" ? "All connected stores" : STORE_LABELS[bulkRowTagStoreSelections[item.style_number] || bulkTagStoreSelection]}.
                              </div>
                            ) : (
                              <>
                                <div className={!canEditCurrentSingleMode ? "pointer-events-none" : ""}>
                                  <select value={bulkRowValues[item.style_number] === "__custom__" ? "__custom__" : (bulkRowValues[item.style_number] || "")} onChange={e => { const value = e.target.value; setBulkRowValues(prev => ({ ...prev, [item.style_number]: value })); if (value !== "__custom__") { setBulkRowCustomDrafts(prev => { const next = { ...prev }; delete next[item.style_number]; return next; }); } }} className="input-field h-9 w-full border-indigo-500/30 bg-dark-bg2 text-xs text-dark-text focus:border-indigo-400" title="Optional row override">
                                    <option value="">Use top value{bulkSelectedValue ? `: ${bulkSelectedValue}` : ""}</option>
                                    {singleEditMode !== "status" && <option value="__custom__">+ Custom add</option>}
                                    {bulkRowValues[item.style_number] && bulkRowValues[item.style_number] !== "__custom__" && !singlePushOptions.includes(bulkRowValues[item.style_number]) && <option value={bulkRowValues[item.style_number]}>Custom: {bulkRowValues[item.style_number]}</option>}
                                    {singlePushOptions.map(option => <option key={option} value={option}>{option}</option>)}
                                  </select>
                                </div>
                                {bulkRowValues[item.style_number] === "__custom__" && singleEditMode !== "status" && (
                                  <div className="mt-1 flex items-center gap-1.5">
                                    <input value={bulkRowCustomDrafts[item.style_number] || ""} readOnly={!canEditCurrentSingleMode} onChange={e => setBulkRowCustomDrafts(prev => ({ ...prev, [item.style_number]: e.target.value }))} onKeyDown={e => { if (e.key === "Enter") { const value = (bulkRowCustomDrafts[item.style_number] || "").trim(); if (value) setBulkRowValues(prev => ({ ...prev, [item.style_number]: value })); } }} placeholder="Custom Google Label" className="input-field h-8 min-w-0 flex-1 text-xs" />
                                    <button type="button" onClick={() => { const value = (bulkRowCustomDrafts[item.style_number] || "").trim(); if (value) setBulkRowValues(prev => ({ ...prev, [item.style_number]: value })); }} disabled={!(bulkRowCustomDrafts[item.style_number] || "").trim() || !canEditCurrentSingleMode} title="Use custom value for this style" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"><Plus size={14} /></button>
                                  </div>
                                )}
                              </>
                            )}
                            {singleEditMode === "tags" ? (
                              <div className="mt-2">
                                <div className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-dark-text3">Current Tags</div>
                                <div className="flex max-w-full flex-nowrap gap-1 overflow-x-auto overflow-y-hidden pb-1 pr-1 scrollbar-thin scrollbar-thumb-indigo-500/30 scrollbar-track-transparent">
                                  {parseTagList(item.current_target_tags).length ? parseTagList(item.current_target_tags).map(tag => <span key={tag} className="shrink-0 rounded-md border border-indigo-500/25 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold leading-5 text-indigo-100">{tag}</span>) : <span className="shrink-0 rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] italic leading-5 text-dark-text3">No tags</span>}
                                </div>
                              </div>
                            ) : (
                              <div className="mt-2 truncate text-[10px] font-medium text-dark-text2" title={singleCurrentValue(item)}>Current: {singleCurrentValue(item)}</div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </>
        );
      })()}
      {showBulkPushModal && (() => {
        const canEditCurrentBulkMode =
          bulkPushMode === "tags" ? auth.canSubEditPushEditTags("products") :
            bulkPushMode === "googleLabel" ? auth.canSubEditPushEditGoogleLabel("products") :
              bulkPushMode === "status" ? auth.canSubEditPushEditStatus("products") :
                bulkPushMode === "price" ? auth.canSubEditPushEditPrice("products") :
                  bulkPushMode === "publishChannels" ? auth.canSubEditPushEditPublishChannels("products") :
                    bulkPushMode === "notes" ? auth.canSubEditPushEditNotes("products") :
                      bulkPushMode === "work" || bulkPushMode === "access" || bulkPushMode === "analytics" ? true : false;
        const bulkAnalyticsProduct = selectedBulkProducts.find(product => String(product.style_number) === bulkAnalyticsStyle) || selectedBulkProducts[0] || null;

        return (
          <>
            <div className="tdo-dialog-scrim fixed inset-0 z-50 bg-black/60" onClick={() => !bulkPushing && setShowBulkPushModal(false)} />
            <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-3" onClick={() => !bulkPushing && setShowBulkPushModal(false)}>
              <div className="flex h-[calc(100vh-1rem)] max-h-[calc(100vh-1rem)] w-full max-w-none flex-col overflow-y-auto rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" style={{ width: "calc(100vw - 1rem)" }} onClick={e => e.stopPropagation()}>
                <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                  <div className="shrink-0">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Bulk Push</div>
                    <div className="mt-1 text-sm font-bold text-dark-text">{selectedBulkProducts.length} selected style{selectedBulkProducts.length === 1 ? "" : "s"}</div>
                  </div>
                  {auth.canEdit("products") && currentBulkAccessKey && (
                    <div className="ml-auto hidden w-fit max-w-[760px] rounded-md border border-dark-border bg-dark-bg px-1.5 py-1 lg:block">
                      <div className="flex min-w-0 items-center justify-end gap-1.5">
                        <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-dark-text3">
                          <Users size={12} className="text-indigo-300" />
                          <span className="hidden xl:inline">{currentBulkAccessLabel} Access</span><span className="xl:hidden">Access</span>
                        </div>
                        <div className="relative w-[170px] shrink-0">
                          <button
                            type="button"
                            onClick={() => setBulkAccessDropdownOpen(open => !open)}
                            className="input-field flex h-7 w-full items-center justify-between gap-1.5 px-2 text-left text-[10px]"
                          >
                            <span className="truncate">
                              {selectedBulkAccessIds.length === 0
                                ? "Select users"
                                : selectedBulkAccessIds.length === 1
                                  ? bulkAccessUsers.find(u => Number(u.user_id) === selectedBulkAccessIds[0])?.name || "1 user selected"
                                  : `${selectedBulkAccessIds.length} users selected`}
                            </span>
                            <ChevronDown size={13} className={`shrink-0 text-dark-text3 transition-transform ${bulkAccessDropdownOpen ? "rotate-180" : ""}`} />
                          </button>
                          {bulkAccessDropdownOpen && (
                            <div className="absolute left-0 top-full z-50 mt-1 w-80 rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/50">
                              <div className="mb-1 flex items-center justify-between gap-2 border-b border-dark-border/70 pb-1.5 text-[10px]">
                                <button
                                  type="button"
                                  onClick={() => setBulkAccessSelectedUsers(Object.fromEntries(bulkAccessUsers.map(u => [u.user_id, true])) as Record<number, boolean>)}
                                  className="font-semibold text-indigo-300 hover:text-indigo-200"
                                >
                                  Select all
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setBulkAccessSelectedUsers({})}
                                  className="font-semibold text-red-300 hover:text-red-200"
                                >
                                  Clear
                                </button>
                              </div>
                              <div className="custom-scrollbar max-h-56 space-y-1 overflow-y-auto pr-1">
                                {<PageLoadingBoundary loading={Boolean(bulkAccessLoading)} compact skeleton={<PageSkeleton name="users" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-center gap-2"><SkBlock width={18} height={18} /><SkBlock width="65%" height={10} /></div>)}</div></PageSkeleton>}>{(bulkAccessLoading) ? null : (bulkAccessUsers.length === 0 ? (
                                  <div className="px-2 py-3 text-center text-[11px] text-dark-text3">No Products access users</div>
                                ) : bulkAccessUsers.map(user => {
                                  const checked = Boolean(bulkAccessSelectedUsers[user.user_id]);
                                  const rule = getBulkAccessUserRule(user.user_id);
                                  return (
                                    <button
                                      key={user.user_id}
                                      type="button"
                                      onClick={() => setBulkAccessSelectedUsers(prev => ({ ...prev, [user.user_id]: !prev[user.user_id] }))}
                                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors ${checked ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"}`}
                                    >
                                      <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border shadow-inner ${checked ? "border-indigo-300 bg-indigo-500 text-white shadow-indigo-900/40" : "border-slate-400/80 bg-slate-700/70 text-transparent"}`}>
                                        {checked && <Check size={11} />}
                                      </span>
                                      <span className="min-w-0 flex-1">
                                        <span className="block truncate font-semibold">{user.name}</span>
                                        <span className="block truncate text-[10px] text-dark-text3">{user.email}</span>
                                      </span>
                                      <span className="flex shrink-0 items-center gap-1" onClick={e => e.stopPropagation()}>
                                        <button type="button" disabled={bulkAccessSaving} onClick={() => saveBulkAccessUserRule(user.user_id, "can_view", !rule.can_view)} className={`flex h-6 w-6 items-center justify-center rounded border transition-colors disabled:opacity-50 ${rule.can_view ? "border-indigo-500/50 bg-indigo-500/25 text-indigo-100" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title={`${user.name} view`}><Eye size={12} /></button>
                                        <button type="button" disabled={bulkAccessSaving} onClick={() => saveBulkAccessUserRule(user.user_id, "can_edit", !rule.can_edit)} className={`flex h-6 w-6 items-center justify-center rounded border transition-colors disabled:opacity-50 ${rule.can_edit ? "border-emerald-500/50 bg-emerald-500/25 text-emerald-100" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title={`${user.name} edit`}><Edit2 size={12} /></button>
                                      </span>
                                    </button>
                                  );
                                }))}</PageLoadingBoundary>}
                              </div>
                            </div>
                          )}
                        </div>
                        {(() => {
                          const rule = getSelectedBulkAccessRule();
                          return (
                            <>
                              <button
                                type="button"
                                disabled={selectedBulkAccessIds.length === 0}
                                onClick={() => setSelectedBulkTabAccess("can_view", !rule.can_view)}
                                className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${rule.can_view ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}
                                title={`${currentBulkAccessLabel} view access`}
                              >
                                <Eye size={12} />
                              </button>
                              <button
                                type="button"
                                disabled={selectedBulkAccessIds.length === 0}
                                onClick={() => setSelectedBulkTabAccess("can_edit", !rule.can_edit)}
                                className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${rule.can_edit ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}
                                title={`${currentBulkAccessLabel} edit access`}
                              >
                                <Edit2 size={12} />
                              </button>
                            </>
                          );
                        })()}
                        <button aria-busy={Boolean(bulkAccessSaving)}
                          type="button"
                          disabled={selectedBulkAccessIds.length === 0 || bulkAccessSaving}
                          onClick={saveSelectedBulkTabAccess}
                          className="ml-0 flex h-7 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-1.5 text-[10px] font-bold text-indigo-200 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {bulkAccessSaved ? <Check size={12} className="text-emerald-300" /> : <Shield size={12} />}
                          {bulkAccessSaving ? "Saving" : bulkAccessSaved ? "Saved" : "Save"}
                        </button>
                      </div>
                      {bulkAccessError && <div className="mt-1 text-[10px] font-semibold text-red-300">{bulkAccessError}</div>}
                    </div>
                  )}
                  <button onClick={() => setShowBulkPushModal(false)} disabled={bulkPushing} className="shrink-0 rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-40">
                    <X size={16} />
                  </button>
                </div>

                <div className="shrink-0 flex flex-wrap items-center gap-3 border-b border-dark-border px-5 py-3">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <div className="flex min-w-0 flex-wrap gap-1 rounded-lg border border-dark-border bg-dark-bg px-1 py-1">
                      {([
                        ["tags", "All Tags", auth.canSubEditPushViewTags("products")],
                        ["googleLabel", "Google Label", auth.canSubEditPushViewGoogleLabel("products")],
                        ["status", "Status", auth.canSubEditPushViewStatus("products")],
                        ["price", "Price", auth.canSubEditPushViewPrice("products")],
                        ["publishChannels", "Publish Channels", auth.canSubEditPushViewPublishChannels("products")],
                        ["work", "Work", true],
                        ["notes", "Notes", auth.canSubEditPushViewNotes("products")],
                        ["access", "Access", true],
                        ["analytics", "Analytics", auth.canSubEditDetails("products")],
                        ["taskTracker", "Task Tracker", true],
                      ] as [BulkPushMode, string, boolean][])
                        .filter(([, , hasView]) => hasView)
                        .map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => {
                              setBulkPushMode(mode);
                              setBulkPushValue("");
                              setBulkCustomOpen(false);
                              setBulkCustomDraft("");
                              setBulkTagPickerOpen(false);
                              setBulkValuePickerOpen(false);
                              setBulkPriceDraft({ retail: "", wholesale: "" });
                              setBulkRowValues({});
                              setBulkRowCustomDrafts({});
                              setBulkRowPriceDrafts({});
                              setBulkSelectedSalesChannels({});
                              setBulkRowTagStoreSelections({});
                              setBulkRowRemoveAllTags({});
                            }}
                            className={`rounded-md px-3 py-2 text-xs font-bold transition-colors ${bulkPushMode === mode ? "bg-indigo-600 !text-white [&_*]:!text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}
                          >
                            {label}
                          </button>
                        ))}
                    </div>
                    {bulkPushMode === "publishChannels" && (
                      <div className="basis-full max-h-[34vh] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-3 text-xs text-dark-text2">
                        <div className="mb-2 text-[10px] font-bold uppercase tracking-wide text-dark-text3">Sales Channels</div>
                        {<PageLoadingBoundary loading={Boolean(bulkSalesChannelsLoading)} compact skeleton={<PageSkeleton name="sales channels" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-center gap-2"><SkBlock width={18} height={18} /><SkBlock width="65%" height={10} /></div>)}</div></PageSkeleton>}>{(bulkSalesChannelsLoading) ? null : (bulkSalesChannelsError ? (
                          <div className="text-red-300">{bulkSalesChannelsError}</div>
                        ) : (
                          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
                            {STORES.map(store => {
                              const channels = bulkSalesChannels[store] || [];
                              const selectableChannels = channels.filter(channel => !channel.id.startsWith("error:"));
                              const selectedCount = getSelectedPublicationIds(store).length;
                              return (
                                <div key={store} className="flex max-h-56 min-h-0 flex-col rounded-md border border-dark-border bg-dark-bg px-2 py-2">
                                  <div className="mb-2 flex items-center justify-between gap-2">
                                    <div className="font-bold text-indigo-300">{store.toUpperCase()}</div>
                                    {selectableChannels.length > 0 && (
                                      <button
                                        type="button"
                                        disabled={!canEditCurrentBulkMode}
                                        onClick={() => toggleAllSalesChannelsForStore(store, selectedCount !== selectableChannels.length)}
                                        className="rounded border border-dark-border px-2 py-0.5 text-[10px] font-semibold text-dark-text3 hover:text-dark-text2 disabled:opacity-40"
                                      >
                                        {selectedCount === selectableChannels.length ? "Clear" : "All"}
                                      </button>
                                    )}
                                  </div>
                                  {channels.length ? (
                                    <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
                                      {channels.map(channel => channel.id.startsWith("error:") ? (
                                        <div key={channel.id} className="text-[11px] leading-4 text-red-300">{channel.name}</div>
                                      ) : (
                                        <label key={channel.id} className={`flex cursor-pointer items-start gap-2 rounded border border-dark-border/60 bg-dark-bg2 px-2 py-1.5 text-[11px] text-dark-text2 hover:border-indigo-500/40 ${!canEditCurrentBulkMode ? "pointer-events-none" : ""}`}>
                                          <input
                                            type="checkbox"
                                            checked={Boolean(bulkSelectedSalesChannels[store]?.[channel.id])}
                                            onChange={() => toggleSalesChannel(store, channel.id)}
                                            className="mt-0.5 rounded bg-dark-bg3 border-dark-border text-indigo-500 focus:ring-0 focus:ring-offset-0"
                                          />
                                          <span className="leading-4">{channel.name}</span>
                                        </label>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="text-[11px] text-dark-text3">No channels loaded</div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ))}</PageLoadingBoundary>}
                      </div>
                    )}
                  </div>
                  {bulkPushMode !== "work" && bulkPushMode !== "access" && bulkPushMode !== "analytics" && bulkPushMode !== "taskTracker" && (
                    <button
                      onClick={bulkPushMode === "notes" ? saveSelectedBulkNotes : pushSelectedBulkToShopify}
                      disabled={selectedBulkProducts.length === 0 || bulkPushing || !canEditCurrentBulkMode || (bulkPushMode === "tags" ? !selectedBulkProducts.some(product => hasBulkValueForProduct(product)) : bulkPushMode !== "notes" && selectedBulkProducts.some(product => !hasBulkValueForProduct(product)))}
                      className="ml-auto min-h-9 shrink-0 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                    >
                      {bulkPushing ? (bulkPushMode === "notes" ? "Saving..." : "Pushing...") : bulkPushMode === "notes" ? "Save Notes" : bulkPushMode === "publishChannels" ? "Push Selected Channels" : "Push to Shopify for All"}
                    </button>
                  )}
                </div>
                {bulkPushMode === "analytics" && (
                  <div className="min-h-[520px] flex-1 overflow-y-auto px-5 py-4">
                    {
                      selectedBulkProducts.length === 0 ? (
                        <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                      ) : selectedBulkProducts.length === 1 ? (
                        <div className="flex min-h-[220px] flex-col gap-3">
                          {bulkAnalyticsProduct && (
                            <ProductDrawer
                              embedded
                              styleNumber={bulkAnalyticsProduct.style_number}
                              products={products}
                              onClose={() => setShowBulkPushModal(false)}
                              onRefresh={() => { loadOverview(); fetchProducts(); }}
                              note={productNotes[bulkAnalyticsProduct.style_number] ?? ""}
                              noteDraft={noteDrafts[bulkAnalyticsProduct.style_number] ?? productNotes[bulkAnalyticsProduct.style_number] ?? ""}
                              canEditNotes={auth.canEdit("products")}
                              savingNote={savingNoteStyle === bulkAnalyticsProduct.style_number}
                              onNoteDraftChange={(note) => setNoteDrafts(prev => ({ ...prev, [bulkAnalyticsProduct.style_number]: note }))}
                              onSaveNote={() => saveProductNote(bulkAnalyticsProduct.style_number)}
                              onSelectWorkOrder={(id) => setSelectedWorkOrderId(id)}
                            />
                          )}
                        </div>
                      ) : (
                        <div className="flex flex-col gap-2.5 w-full py-2">
                          <div className="flex items-center justify-between gap-3 mb-2">
                            <div className="text-[10px] font-bold text-dark-text3 uppercase tracking-wider">
                              Selected Styles Analytics ({selectedBulkProducts.length} selected)
                            </div>
                            <div className="relative w-64">
                              <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-dark-text3">
                                <Search size={12} />
                              </span>
                              <input
                                type="text"
                                placeholder="Search style number..."
                                value={bulkAnalyticsSearch}
                                onChange={(e) => setBulkAnalyticsSearch(e.target.value)}
                                className="input-field pl-8 pr-7 py-1 h-7 text-[10px] w-full rounded-md bg-dark-bg3 border-dark-border"
                              />
                              {bulkAnalyticsSearch && (
                                <button
                                  type="button"
                                  onClick={() => setBulkAnalyticsSearch("")}
                                  className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-dark-text3 hover:text-dark-text"
                                >
                                  <X size={10} />
                                </button>
                              )}
                            </div>
                          </div>
                          {(() => {
                            const filteredProducts = selectedBulkProducts.filter(p =>
                              p.style_number.toLowerCase().includes(bulkAnalyticsSearch.toLowerCase())
                            );
                            if (filteredProducts.length === 0) {
                              return (
                                <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">
                                  No matching styles found.
                                </div>
                              );
                            }
                            return filteredProducts.map((product) => {
                              const isOpen = bulkAnalyticsStyle === String(product.style_number);
                              return (
                                <div key={product.style_number} className="flex flex-col">
                                  <button
                                    type="button"
                                    onClick={() => setBulkAnalyticsStyle(isOpen ? null : String(product.style_number))}
                                    className="flex w-full items-center gap-3 px-4 py-3 text-left transition-all border border-dark-border bg-dark-bg/30 hover:bg-dark-bg3/40 rounded-xl"
                                  >
                                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-dark-border bg-dark-bg3">
                                      {product.first_image_url ? (
                                        <img
                                          src={product.first_image_url}
                                          alt={product.style_number}
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <div className="flex h-full w-full items-center justify-center text-[10px] font-bold text-dark-text3 bg-dark-bg3">
                                          {product.style_number}
                                        </div>
                                      )}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <div className="text-xs font-bold text-dark-text">
                                        Style {product.style_number}
                                      </div>
                                      <div className="truncate text-[10px] text-dark-text3 font-medium mt-0.5">
                                        {product.vendor || "No Vendor Info"}
                                      </div>
                                    </div>
                                    {isOpen ? (
                                      <ChevronDown size={14} className="text-dark-text3" />
                                    ) : (
                                      <ChevronRight size={14} className="text-dark-text3" />
                                    )}
                                  </button>
                                  {isOpen && (
                                    <div className="mt-2.5 p-4 rounded-xl border border-dark-border bg-dark-bg/10">
                                      <ProductDrawer
                                        embedded
                                        styleNumber={product.style_number}
                                        products={products}
                                        onClose={() => setShowBulkPushModal(false)}
                                        onRefresh={() => { loadOverview(); fetchProducts(); }}
                                        note={productNotes[product.style_number] ?? ""}
                                        noteDraft={noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? ""}
                                        canEditNotes={auth.canEdit("products")}
                                        savingNote={savingNoteStyle === product.style_number}
                                        onNoteDraftChange={(note) => setNoteDrafts(prev => ({ ...prev, [product.style_number]: note }))}
                                        onSaveNote={() => saveProductNote(product.style_number)}
                                        onSelectWorkOrder={(id) => setSelectedWorkOrderId(id)}
                                      />
                                    </div>
                                  )}
                                </div>
                              );
                            });
                          })()}
                        </div>
                      )}
                  </div>
                )}

                {bulkPushMode !== "notes" && bulkPushMode !== "publishChannels" && bulkPushMode !== "work" && bulkPushMode !== "access" && bulkPushMode !== "analytics" && (
                  <div className="shrink-0 border-b border-dark-border px-5 py-3">
                    <div className="rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-3">
                      <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">{bulkModeLabel()}</div>
                      {bulkPushMode === "price" ? (
                        <div className="flex max-w-xl flex-wrap items-start gap-4">
                          <PriceInputWithModifiers
                            value={bulkPriceDraft.retail}
                            disabled={!canEditCurrentBulkMode}
                            onChange={val => setBulkPriceDraft(prev => ({ ...prev, retail: val }))}
                            placeholder="Retail price"
                            widthClass="w-[240px]"
                            theme="indigo"
                            pctMod={retailPctMod}
                            setPctMod={setRetailPctMod}
                            addMod={retailAddMod}
                            setAddMod={setRetailAddMod}
                            onApplyPct={() => adjustTopPrice("retail", "pct")}
                            onApplyAdd={() => adjustTopPrice("retail", "add")}
                          />

                          <PriceInputWithModifiers
                            value={bulkPriceDraft.wholesale}
                            disabled={!canEditCurrentBulkMode}
                            onChange={val => setBulkPriceDraft(prev => ({ ...prev, wholesale: val }))}
                            placeholder="Wholesale price"
                            widthClass="w-[250px]"
                            theme="emerald"
                            pctMod={wholesalePctMod}
                            setPctMod={setWholesalePctMod}
                            addMod={wholesaleAddMod}
                            setAddMod={setWholesaleAddMod}
                            onApplyPct={() => adjustTopPrice("wholesale", "pct")}
                            onApplyAdd={() => adjustTopPrice("wholesale", "add")}
                          />
                        </div>
                      ) : bulkPushMode === "tags" ? (
                        <div className="space-y-3">
                          <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-4">
                            <TagPrefixSelectorColumn
                              title="Best Tag"
                              disabled={!canEditCurrentBulkMode}
                              themeColor="indigo"
                              prefix="best"
                              allTags={bulkTagOptions}
                              exactTags={bulkBestTags}
                              selectedTags={bulkSelectedTags}
                              removeTags={bulkSelectedRemoveTags}
                              removableTags={bulkSelectedCurrentTags}
                              onToggleRemoveTag={toggleBulkRemoveTagValue}
                              onToggleTag={toggleBulkTagValue}
                              onToggleAll={selectAll => toggleBulkTagList(bulkBestTags, selectAll)}
                            />
                            <TagPrefixSelectorColumn
                              title="Top Tag"
                              disabled={!canEditCurrentBulkMode}
                              themeColor="emerald"
                              prefix="top"
                              allTags={bulkTagOptions}
                              exactTags={bulkTopTags}
                              selectedTags={bulkSelectedTags}
                              removeTags={bulkSelectedRemoveTags}
                              removableTags={bulkSelectedCurrentTags}
                              onToggleRemoveTag={toggleBulkRemoveTagValue}
                              onToggleTag={toggleBulkTagValue}
                              onToggleAll={selectAll => toggleBulkTagList(bulkTopTags, selectAll)}
                            />
                            <TagPrefixSelectorColumn
                              title="Pin Tag"
                              disabled={!canEditCurrentBulkMode}
                              themeColor="cyan"
                              prefix="pin"
                              allTags={bulkTagOptions}
                              exactTags={bulkPinTags}
                              selectedTags={bulkSelectedTags}
                              removeTags={bulkSelectedRemoveTags}
                              removableTags={bulkSelectedCurrentTags}
                              onToggleRemoveTag={toggleBulkRemoveTagValue}
                              onToggleTag={toggleBulkTagValue}
                              onToggleAll={selectAll => toggleBulkTagList(bulkPinTags, selectAll)}
                            />
                            <TagPrefixSelectorColumn
                              title="No Tag"
                              disabled={!canEditCurrentBulkMode}
                              themeColor="indigo"
                              prefix="no"
                              allTags={bulkTagOptions}
                              exactTags={bulkNoTags}
                              selectedTags={bulkSelectedTags}
                              removeTags={bulkSelectedRemoveTags}
                              removableTags={bulkSelectedCurrentTags}
                              onToggleRemoveTag={toggleBulkRemoveTagValue}
                              onToggleTag={toggleBulkTagValue}
                              onToggleAll={selectAll => toggleBulkTagList(bulkNoTags, selectAll)}
                            />
                            <TagPrefixSelectorColumn
                              title="Other / Custom Tags"
                              disabled={!canEditCurrentBulkMode}
                              themeColor="cyan"
                              prefix={null}
                              allTags={bulkTagOptions}
                              selectedTags={bulkSelectedTags}
                              removeTags={bulkSelectedRemoveTags}
                              removableTags={bulkSelectedCurrentTags}
                              onToggleRemoveTag={toggleBulkRemoveTagValue}
                              onToggleTag={toggleBulkTagValue}
                              onToggleAll={selectAll => toggleAllTagsInCategory(null, selectAll)}
                              customInput={
                                <div className="flex items-center gap-1.5">
                                  <input
                                    value={bulkCustomDraft}
                                    onChange={e => setBulkCustomDraft(e.target.value)}
                                    onKeyDown={e => { if (e.key === "Enter") applyBulkCustomValue(); }}
                                    placeholder="Add custom tag"
                                    className="input-field h-8 min-w-0 flex-1 text-xs"
                                  />
                                  <button
                                    type="button"
                                    onClick={applyBulkCustomValue}
                                    disabled={!bulkCustomDraft.trim()}
                                    title="Add custom tag"
                                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    <Plus size={14} />
                                  </button>
                                </div>
                              }
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="flex max-w-xl flex-wrap items-center gap-2">
                          <div className="relative w-[360px] max-w-full">
                            <button
                              type="button"
                              onClick={() => setBulkValuePickerOpen(open => !open)}
                              className="input-field flex h-9 w-full items-center justify-between text-left text-xs"
                              title={bulkPushMode === "status" ? "Select status to push" : "Select google_shopping_label_0 to push"}
                            >
                              <span className="truncate">{bulkPushValue || bulkValuePlaceholder()}</span>
                              <ChevronDown size={14} className={`shrink-0 text-dark-text3 transition-transform ${bulkValuePickerOpen ? "rotate-180" : ""}`} />
                            </button>
                            {bulkValuePickerOpen && (
                              <div className="absolute left-0 top-full z-50 mt-1 w-full rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/40">
                                <div className="max-h-56 overflow-y-auto pr-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setBulkPushValue("");
                                      setBulkCustomOpen(false);
                                      setBulkCustomDraft("");
                                      setBulkValuePickerOpen(false);
                                    }}
                                    className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors ${!bulkPushValue && !bulkCustomOpen ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3"}`}
                                  >
                                    <span className="truncate">{bulkValuePlaceholder()}</span>
                                  </button>
                                  {bulkPushMode !== "status" && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setBulkCustomOpen(true);
                                        setBulkPushValue("");
                                        setBulkCustomDraft("");
                                        setBulkValuePickerOpen(false);
                                      }}
                                      className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors ${bulkCustomOpen ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3"}`}
                                    >
                                      <span className="truncate">+ Custom add</span>
                                    </button>
                                  )}
                                  {bulkPushOptions.map(option => (
                                    <button
                                      key={option}
                                      type="button"
                                      onClick={() => {
                                        setBulkCustomOpen(false);
                                        setBulkCustomDraft("");
                                        setBulkPushValue(option);
                                        setBulkValuePickerOpen(false);
                                      }}
                                      className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors ${bulkPushValue === option ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3"}`}
                                    >
                                      <span className="truncate">{option}</span>
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                          {bulkCustomOpen && bulkPushMode !== "status" && (
                            <>
                              <input
                                value={bulkCustomDraft}
                                disabled={!canEditCurrentBulkMode}
                                onChange={e => setBulkCustomDraft(e.target.value)}
                                onKeyDown={e => { if (e.key === "Enter") applyBulkCustomValue(); }}
                                placeholder="Custom Google Label"
                                className="input-field h-9 min-w-[220px] flex-1 text-xs disabled:opacity-40"
                              />
                              <button
                                type="button"
                                onClick={applyBulkCustomValue}
                                disabled={!bulkCustomDraft.trim() || !canEditCurrentBulkMode}
                                title="Use custom value"
                                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <Plus size={15} />
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {bulkPushMode !== "analytics" && (
                  <div className="min-h-[520px] flex-1 overflow-y-auto px-5 py-4">
                    {bulkPushMode === "work" ? (
                      <div className="min-h-[220px] h-[60vh]">
                        <WorkOrderKanban
                          workOrders={selectedBulkWorkOrders}
                          isAdmin={auth.canEdit("products")}
                          onSelectWorkOrder={(id: number) => {
                            setSelectedWorkOrderId(id);
                          }}
                          onStatusChange={(id: number, status: string) => handleBulkWorkOrderStatusChange(id, status)}
                          onPriorityChange={async (id: number, priority: string) => {
                            await api.workOrders.update(id, { priority });
                            loadBulkWorkOrders();
                          }}
                          onUpdated={() => loadBulkWorkOrders()}
                        />
                      </div>
                    ) : bulkPushMode === "access" ? (
                      <div className="p-2">
                        <ProductsAccessTab />
                      </div>
                    ) : bulkPushMode === "taskTracker" ? (
                      <div className="p-2">
                        {selectedBulkProducts.length === 0 ? (
                          <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                        ) : (
                          <BulkStyleTaskTracker
                            selectedProducts={selectedBulkProducts}
                            onSelectWorkOrder={(id: number) => setSelectedWorkOrderId(id)}
                          />
                        )}
                      </div>
                    ) : selectedBulkProducts.length === 0 ? (
                      <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                    ) : (
                      <div className="space-y-2">
                        {selectedBulkProducts.map(product => {
                          const isActive = bulkPushMode === "tags" && bulkSelectedStyle === product.style_number;
                          return (
                            <div
                              key={product.style_number}
                              onClick={() => {
                                if (bulkPushMode === "tags") {
                                  setBulkSelectedStyle(product.style_number);
                                }
                              }}
                              className={`grid grid-cols-[auto_auto_minmax(220px,360px)_minmax(0,1fr)] items-center gap-3 rounded-lg border px-3 py-2 transition-all ${
                                bulkPushMode === "tags" ? "cursor-pointer" : ""
                              } ${
                                isActive
                                  ? "border-indigo-500/80 bg-dark-bg2 shadow-[0_0_0_1px_rgba(129,140,248,0.2)]"
                                  : "border-dark-border bg-dark-bg3 hover:border-indigo-500/35"
                              }`}
                            >
                              <button
                                type="button"
                                disabled={!canEditCurrentBulkMode}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleBulkStyle(product);
                                }}
                                title="Remove from bulk push"
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-red-500/40 bg-red-500/10 text-red-300 transition-colors hover:bg-red-500/20 hover:text-red-200 disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                <X size={14} />
                              </button>
                              {product.first_image_url ? (
                                <img src={product.first_image_url} alt={product.style_number} className="h-12 w-9 shrink-0 rounded object-cover" />
                              ) : (
                                <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dark-border bg-dark-bg2"><Package size={12} className="text-dark-text3" /></div>
                              )}
                              <div className="min-w-0">
                                <div className="flex min-w-0 flex-col gap-2">
                                  <div className="min-w-0">
                                    <div className="truncate text-xs font-bold text-indigo-300">{product.style_number}</div>
                                    <div className="mt-0.5 truncate text-[10px] text-dark-text3">{product.vendor || "-"}</div>
                                  </div>
                                  {bulkPushMode === "tags" && (
                                    <div className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-1.5 py-1" onClick={e => e.stopPropagation()}>
                                      <select
                                        value={bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection}
                                        disabled={!canEditCurrentBulkMode}
                                        onChange={e => setBulkRowTagStoreSelections(prev => ({ ...prev, [product.style_number]: e.target.value as BulkTagStoreSelection }))}
                                        className="input-field h-7 w-[132px] max-w-full border-indigo-500/30 bg-dark-bg text-[11px] text-dark-text"
                                        title="Store to remove tags from for this style"
                                      >
                                        <option value="all">All stores</option>
                                        {availableShopifyStores(product).map(store => <option key={store} value={store}>{STORE_LABELS[store]}</option>)}
                                      </select>
                                      <button
                                        type="button"
                                        disabled={!canEditCurrentBulkMode}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setBulkRowRemoveAllTags(prev => ({ ...prev, [product.style_number]: !prev[product.style_number] }));
                                          setBulkRowValues(prev => {
                                            const next = { ...prev };
                                            delete next[product.style_number];
                                            return next;
                                          });
                                        }}
                                        className={`h-7 whitespace-nowrap rounded-md px-2 text-[11px] font-bold transition-colors ${bulkRowRemoveAllTags[product.style_number] ? "bg-red-600 text-white" : "border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20"}`}
                                        title={bulkRowRemoveAllTags[product.style_number] ? "Click again to cancel remove all for this style" : "Remove every current tag for this style"}
                                      >
                                        {bulkRowRemoveAllTags[product.style_number] ? "Undo remove all" : "Remove all tags"}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="min-w-0 w-full rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-2 shadow-inner shadow-black/20 sm:w-[340px] sm:shrink-0">
                                <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">{bulkModeLabel()}</div>
                                {false && bulkPushMode === "publishChannels" ? (
                                  <div className="space-y-1 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">
                                    <div className="font-semibold">Store links: {availableShopifyStoreLabels(product).join(", ") || "none"}</div>
                                    <div className="text-[10px] leading-4 text-emerald-200/80">{salesChannelSummary(availableShopifyStores(product))}</div>
                                  </div>
                                ) : bulkPushMode === "price" ? (
                                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" onClick={e => e.stopPropagation()}>
                                    <PriceInputWithModifiers
                                      value={bulkRowPriceDrafts[product.style_number]?.retail || ""}
                                      disabled={!canEditCurrentBulkMode}
                                      onChange={val => setBulkRowPriceDrafts(prev => ({
                                        ...prev,
                                        [product.style_number]: { retail: val, wholesale: prev[product.style_number]?.wholesale || "" }
                                      }))}
                                      placeholder={bulkPriceDraft.retail ? `Top retail: ${bulkPriceDraft.retail}` : "Retail override"}
                                      heightClass="h-8"
                                      theme="indigo"
                                      pctMod={retailPctMod}
                                      setPctMod={setRetailPctMod}
                                      addMod={retailAddMod}
                                      setAddMod={setRetailAddMod}
                                      onApplyPct={() => adjustRowPrice(product, "retail", "pct")}
                                      onApplyAdd={() => adjustRowPrice(product, "retail", "add")}
                                    />

                                    <PriceInputWithModifiers
                                      value={bulkRowPriceDrafts[product.style_number]?.wholesale || ""}
                                      disabled={!canEditCurrentBulkMode}
                                      onChange={val => setBulkRowPriceDrafts(prev => ({
                                        ...prev,
                                        [product.style_number]: { retail: prev[product.style_number]?.retail || "", wholesale: val }
                                      }))}
                                      placeholder={bulkPriceDraft.wholesale ? `Top wholesale: ${bulkPriceDraft.wholesale}` : "Wholesale override"}
                                      heightClass="h-8"
                                      theme="emerald"
                                      pctMod={wholesalePctMod}
                                      setPctMod={setWholesalePctMod}
                                      addMod={wholesaleAddMod}
                                      setAddMod={setWholesaleAddMod}
                                      onApplyPct={() => adjustRowPrice(product, "wholesale", "pct")}
                                      onApplyAdd={() => adjustRowPrice(product, "wholesale", "add")}
                                    />
                                  </div>
                                ) : bulkPushMode === "notes" ? (
                                  <textarea
                                    value={noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? ""}
                                    readOnly={!canEditCurrentBulkMode}
                                    onChange={e => setNoteDrafts(prev => ({ ...prev, [product.style_number]: e.target.value }))}
                                    onClick={e => e.stopPropagation()}
                                    placeholder="Add note"
                                    className="input-field min-h-[96px] w-full resize-y text-xs"
                                  />
                                ) : bulkPushMode === "tags" && bulkRowRemoveAllTags[product.style_number] ? (
                                  <div className="max-w-full overflow-hidden rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">
                                    Remove every current tag from {(bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection) === "all" ? "All connected stores" : STORE_LABELS[bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection]}.
                                  </div>
                                ) : (
                                  <>
                                    <div className={!canEditCurrentBulkMode ? "pointer-events-none" : ""} onClick={e => e.stopPropagation()}>
                                      <select
                                        value={bulkRowValues[product.style_number] === "__custom__" ? "__custom__" : (bulkRowValues[product.style_number] || "")}
                                        onChange={e => {
                                          const value = e.target.value;
                                          setBulkRowValues(prev => ({ ...prev, [product.style_number]: value }));
                                          if (value !== "__custom__") {
                                            setBulkRowCustomDrafts(prev => {
                                              const next = { ...prev };
                                              delete next[product.style_number];
                                              return next;
                                            });
                                          }
                                        }}
                                        className="input-field h-9 w-full border-indigo-500/30 bg-dark-bg2 text-xs text-dark-text focus:border-indigo-400"
                                        title="Optional row override"
                                      >
                                        <option value="">Use top value{bulkSelectedValue ? `: ${bulkSelectedValue}` : ""}</option>
                                        {bulkPushMode !== "status" && <option value="__custom__">+ Custom add</option>}
                                        {bulkRowValues[product.style_number] && bulkRowValues[product.style_number] !== "__custom__" && !bulkPushOptions.includes(bulkRowValues[product.style_number]) && (
                                          <option value={bulkRowValues[product.style_number]}>Custom: {bulkRowValues[product.style_number]}</option>
                                        )}
                                        {bulkPushOptions.map(option => <option key={option} value={option}>{option}</option>)}
                                      </select>
                                    </div>
                                    {bulkRowValues[product.style_number] === "__custom__" && bulkPushMode !== "status" && (
                                      <div className="mt-1 flex items-center gap-1.5" onClick={e => e.stopPropagation()}>
                                        <input
                                          value={bulkRowCustomDrafts[product.style_number] || ""}
                                          readOnly={!canEditCurrentBulkMode}
                                          onChange={e => setBulkRowCustomDrafts(prev => ({ ...prev, [product.style_number]: e.target.value }))}
                                          onKeyDown={e => {
                                            if (e.key === "Enter") {
                                              const value = (bulkRowCustomDrafts[product.style_number] || "").trim();
                                              if (value) setBulkRowValues(prev => ({ ...prev, [product.style_number]: value }));
                                            }
                                          }}
                                          placeholder={bulkPushMode === "tags" ? "Custom tag" : "Custom Google Label"}
                                          className="input-field h-8 min-w-0 flex-1 text-xs"
                                        />
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const value = (bulkRowCustomDrafts[product.style_number] || "").trim();
                                            if (value) setBulkRowValues(prev => ({ ...prev, [product.style_number]: value }));
                                          }}
                                          disabled={!(bulkRowCustomDrafts[product.style_number] || "").trim() || !canEditCurrentBulkMode}
                                          title="Use custom value for this style"
                                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                                        >
                                          <Plus size={14} />
                                        </button>
                                      </div>
                                    )}
                                  </>
                                )}
                                {bulkPushMode === "tags" ? (
                                  <div className="mt-2">
                                    <div className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-dark-text3">Current Tags</div>
                                    <div className="flex max-w-full flex-nowrap gap-1 overflow-x-auto overflow-y-hidden pb-1 pr-1 scrollbar-thin scrollbar-thumb-indigo-500/40 scrollbar-track-dark-bg2">
                                      {parseTagList(product.current_target_tags).length ? parseTagList(product.current_target_tags).map(tag => (
                                        <span key={tag} className="inline-flex max-w-full items-center rounded-md border border-indigo-500/25 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold leading-5 text-indigo-800 dark:text-indigo-100">
                                          <span className="truncate">{tag}</span>
                                        </span>
                                      )) : (
                                        <span className="shrink-0 rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] italic leading-5 text-dark-text3">No tags</span>
                                      )}
                                    </div>
                                  </div>
                                ) : (
                                  <div className="mt-2 truncate text-[10px] font-medium text-dark-text2" title={bulkCurrentValue(product)}>
                                    Current: {bulkCurrentValue(product)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        );
      })()}
      {selectedWorkOrderId && (
        <WorkOrderDetail
          workOrderId={selectedWorkOrderId}
          isAdmin={auth.user?.role === "admin"}
          onClose={() => setSelectedWorkOrderId(null)}
          onUpdated={() => {
            loadBulkWorkOrders();
            loadSingleEditWorkOrders();
          }}
        />
      )}
      {showSavedCustomLabelQueue && (
        <>
          <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => !customLabelPushing && setShowSavedCustomLabelQueue(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => !customLabelPushing && setShowSavedCustomLabelQueue(false)}>
            <div className="w-full max-w-2xl rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
              <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Push Google Label</div>
                  <div className="mt-1 text-sm font-bold text-dark-text">{savedCustomLabelItems.length} label update{savedCustomLabelItems.length === 1 ? "" : "s"} ready</div>
                </div>
                <button onClick={() => setShowSavedCustomLabelQueue(false)} disabled={customLabelPushing} className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text disabled:cursor-not-allowed disabled:opacity-40">
                  <X size={16} />
                </button>
              </div>

              <div className="border-b border-dark-border px-5 py-4">
                <div className="grid grid-cols-[120px_1fr] gap-4">
                  <div className="relative flex h-28 w-28 items-center justify-center rounded-full border border-dark-border bg-dark-bg3">
                    <div
                      className="absolute inset-2 rounded-full"
                      style={{
                        background: `conic-gradient(#34d399 0 ${customLabelPushedPct}%, #f87171 ${customLabelPushedPct}% ${customLabelPushedPct + customLabelFailedPct}%, #22d3ee ${customLabelPushedPct + customLabelFailedPct}% ${customLabelPushedPct + customLabelFailedPct + customLabelQueuedPct}%, rgb(var(--bg2)) ${customLabelPushedPct + customLabelFailedPct + customLabelQueuedPct}% 100%)`,
                      }}
                    />
                    <div className="relative flex h-20 w-20 flex-col items-center justify-center rounded-full border border-dark-border bg-dark-bg2">
                      <div className="text-xl font-black text-dark-text">{customLabelProgressTotal === 1 && savedCustomLabelItems.length === 0 && customLabelPushStats.pushed === 0 && customLabelPushStats.failed === 0 ? 0 : customLabelProgressTotal}</div>
                      <div className="text-[9px] font-semibold uppercase text-dark-text3">Total</div>
                    </div>
                  </div>

                  <div className="min-w-0">
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-cyan-500/25 bg-cyan-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-cyan-300">
                          <span className="h-2 w-2 rounded-full bg-cyan-400" /> Queued
                        </div>
                        <div className="mt-1 text-lg font-bold text-cyan-200">{customLabelQueueDisplayCount}</div>
                      </div>
                      <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-emerald-300">
                          <span className="h-2 w-2 rounded-full bg-emerald-400" /> Pushed
                        </div>
                        <div className="mt-1 text-lg font-bold text-emerald-300">{customLabelPushStats.pushed}</div>
                      </div>
                      <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-red-300">
                          <span className="h-2 w-2 rounded-full bg-red-400" /> Failed
                        </div>
                        <div className="mt-1 text-lg font-bold text-red-300">{customLabelPushStats.failed}</div>
                      </div>
                    </div>

                    <div className="mt-3 rounded-lg border border-dark-border bg-dark-bg3 p-3">
                      <div className="mb-2 flex items-center justify-between text-[10px] text-dark-text3">
                        <span>{customLabelPushStats.pushed > 0 || customLabelPushStats.failed > 0 ? "Last push progress" : "Waiting to push"}</span>
                        <span>{Math.round(((customLabelPushStats.pushed + customLabelPushStats.failed) / customLabelProgressTotal) * 100)}% processed</span>
                      </div>
                      <div className="h-2.5 overflow-hidden rounded-full bg-dark-bg2">
                        <div className="flex h-full w-full">
                          <div className="bg-emerald-400 transition-all" style={{ width: `${customLabelPushedPct}%` }} />
                          <div className="bg-red-400 transition-all" style={{ width: `${customLabelFailedPct}%` }} />
                          <div className="bg-cyan-400/80 transition-all" style={{ width: `${customLabelQueuedPct}%` }} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="max-h-[55vh] overflow-y-auto px-5 py-4">
                {savedCustomLabelItems.length === 0 ? (
                  <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">
                    No saved google_shopping_label_0 updates yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {savedCustomLabelItems.map(item => (
                      <div key={item.product.style_number} className="flex items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                        {item.product.first_image_url ? (
                          <img src={item.product.first_image_url} alt={item.product.style_number} className="h-12 w-9 shrink-0 rounded object-cover" />
                        ) : (
                          <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dark-border bg-dark-bg2">
                            <Package size={12} className="text-dark-text3" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-bold text-cyan-300">{item.product.style_number}</div>
                          <div className="mt-0.5 truncate text-[10px] text-dark-text3">{item.product.vendor || "-"}</div>
                        </div>
                        <div className="min-w-[180px] max-w-[260px] rounded-md border border-dark-border bg-dark-bg2 px-2 py-1">
                          <div className="text-[9px] font-semibold uppercase text-dark-text3">google_shopping_label_0</div>
                          <div className="truncate text-xs font-bold text-dark-text" title={item.label}>{item.label}</div>
                        </div>
                        <button
                          onClick={() => removeSavedCustomLabel(item.product.style_number)}
                          disabled={pushingCustomLabelStyle !== null}
                          className="shrink-0 rounded-md border border-red-500/30 bg-red-500/10 p-1.5 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                          title="Remove saved google_shopping_label_0"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-dark-border px-5 py-4">
                <button
                  onClick={() => setShowSavedCustomLabelQueue(false)}
                  disabled={customLabelPushing}
                  className="rounded-md border border-dark-border bg-dark-bg3 px-3 py-2 text-xs font-semibold text-dark-text2 hover:text-dark-text disabled:opacity-40"
                >
                  Close
                </button>
                <button
                  onClick={pushSavedCustomLabelsToShopify}
                  disabled={savedCustomLabelItems.length === 0 || pushingCustomLabelStyle !== null}
                  className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-40"
                >
                  {customLabelPushing ? "Pushing..." : "Push Google Label"}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
      {showSavedTagQueue && (
        <>
          <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => !tagPushing && setShowSavedTagQueue(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => !tagPushing && setShowSavedTagQueue(false)}>
            <div className="w-full max-w-2xl rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
              <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Push Tags to Shopify</div>
                  <div className="mt-1 text-sm font-bold text-dark-text">{savedTagItems.length} edited tag set{savedTagItems.length === 1 ? "" : "s"} ready</div>
                </div>
                <button onClick={() => setShowSavedTagQueue(false)} disabled={tagPushing} className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text disabled:cursor-not-allowed disabled:opacity-40">
                  <X size={16} />
                </button>
              </div>

              <div className="border-b border-dark-border px-5 py-4">
                <div className="grid grid-cols-[120px_1fr] gap-4">
                  <div className="relative flex h-28 w-28 items-center justify-center rounded-full border border-dark-border bg-dark-bg3">
                    <div
                      className="absolute inset-2 rounded-full"
                      style={{
                        background: `conic-gradient(#34d399 0 ${tagPushedPct}%, #f87171 ${tagPushedPct}% ${tagPushedPct + tagFailedPct}%, #818cf8 ${tagPushedPct + tagFailedPct}% ${tagPushedPct + tagFailedPct + tagQueuedPct}%, rgb(var(--bg2)) ${tagPushedPct + tagFailedPct + tagQueuedPct}% 100%)`,
                      }}
                    />
                    <div className="relative flex h-20 w-20 flex-col items-center justify-center rounded-full border border-dark-border bg-dark-bg2">
                      <div className="text-xl font-black text-dark-text">{tagProgressTotal === 1 && savedTagItems.length === 0 && tagPushStats.pushed === 0 && tagPushStats.failed === 0 ? 0 : tagProgressTotal}</div>
                      <div className="text-[9px] font-semibold uppercase text-dark-text3">Total</div>
                    </div>
                  </div>

                  <div className="min-w-0">
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-indigo-300">
                          <span className="h-2 w-2 rounded-full bg-indigo-400" /> Queued
                        </div>
                        <div className="mt-1 text-lg font-bold text-indigo-200">{tagQueueDisplayCount}</div>
                      </div>
                      <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-emerald-300">
                          <span className="h-2 w-2 rounded-full bg-emerald-400" /> Pushed
                        </div>
                        <div className="mt-1 text-lg font-bold text-emerald-300">{tagPushStats.pushed}</div>
                      </div>
                      <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2">
                        <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-red-300">
                          <span className="h-2 w-2 rounded-full bg-red-400" /> Failed
                        </div>
                        <div className="mt-1 text-lg font-bold text-red-300">{tagPushStats.failed}</div>
                      </div>
                    </div>

                    <div className="mt-3 rounded-lg border border-dark-border bg-dark-bg3 p-3">
                      <div className="mb-2 flex items-center justify-between text-[10px] text-dark-text3">
                        <span>{tagPushStats.pushed > 0 || tagPushStats.failed > 0 ? "Last push progress" : "Waiting to push"}</span>
                        <span>{Math.round(((tagPushStats.pushed + tagPushStats.failed) / tagProgressTotal) * 100)}% processed</span>
                      </div>
                      <div className="h-2.5 overflow-hidden rounded-full bg-dark-bg2">
                        <div className="flex h-full w-full">
                          <div className="bg-emerald-400 transition-all" style={{ width: `${tagPushedPct}%` }} />
                          <div className="bg-red-400 transition-all" style={{ width: `${tagFailedPct}%` }} />
                          <div className="bg-indigo-400/80 transition-all" style={{ width: `${tagQueuedPct}%` }} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="max-h-[55vh] overflow-y-auto px-5 py-4">
                {savedTagItems.length === 0 ? (
                  <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">
                    No edited tags yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {savedTagItems.map(item => {
                      const diff = diffTags(item.originalTags, item.currentTags);
                      return (
                        <div key={item.product.style_number} className="flex items-start gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                          {item.product.first_image_url ? (
                            <img src={item.product.first_image_url} alt={item.product.style_number} className="h-12 w-9 shrink-0 rounded object-cover" />
                          ) : (
                            <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dark-border bg-dark-bg2">
                              <Package size={12} className="text-dark-text3" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-bold text-indigo-300">{item.product.style_number}</div>
                            <div className="mt-0.5 truncate text-[10px] text-dark-text3">{item.product.vendor || "-"}</div>
                            <div className="mt-2 space-y-1">
                              {diff.added.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="text-[9px] font-semibold uppercase text-emerald-300">Add</span>
                                  {diff.added.map(tag => (
                                    <span key={`add-${tag}`} className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-200 ring-1 ring-emerald-500/20">{tag}</span>
                                  ))}
                                </div>
                              )}
                              {diff.removed.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="text-[9px] font-semibold uppercase text-red-300">Remove</span>
                                  {diff.removed.map(tag => (
                                    <span key={`remove-${tag}`} className="rounded bg-red-500/10 px-1.5 py-0.5 text-[9px] text-red-200 ring-1 ring-red-500/20">{tag}</span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                          <button
                            onClick={() => removeSavedTag(item.product.style_number)}
                            disabled={pushingTagStyle !== null}
                            className="shrink-0 rounded-md border border-red-500/30 bg-red-500/10 p-1.5 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                            title="Remove saved tag edit"
                          >
                            <X size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-dark-border px-5 py-4">
                <button
                  onClick={() => setShowSavedTagQueue(false)}
                  disabled={tagPushing}
                  className="rounded-md border border-dark-border bg-dark-bg3 px-3 py-2 text-xs font-semibold text-dark-text2 hover:text-dark-text disabled:opacity-40"
                >
                  Close
                </button>
                <button
                  onClick={pushSavedTagsToShopify}
                  disabled={savedTagItems.length === 0 || pushingTagStyle !== null}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  {pushingTagStyle !== null ? "Pushing..." : "Push Tags to Shopify"}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {
        graphStyle && (
          <>
            <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setGraphStyle(null)} />
            <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setGraphStyle(null)}>
              <div className="bg-dark-bg2 border border-dark-border rounded-2xl shadow-2xl w-full max-w-xl p-5" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <div className="text-[10px] text-dark-text3 uppercase tracking-wider">
                      {graphType === "views" ? "Pageviews" : graphType === "sold" ? "Units Sold" : "Returns"}
                    </div>
                    <div className="text-sm font-bold">
                      Style {graphStyle} - {graphType === "views" ? graphViewsWindow : graphType === "sold" ? graphSoldWindow : graphReturnsWindow}
                    </div>
                    {graphType === "views" && !graphLoading && graphData.length > 0 && (
                      <div className="mt-1 text-[10px] font-semibold text-dark-text2">
                        Total pageviews: <span className="text-indigo-200">{graphPageviewTotal.toLocaleString()}</span>
                        <span className="mx-1 text-dark-text3">|</span>
                        {graphDateRange}
                      </div>
                    )}
                    {graphType === "sold" && !graphLoading && graphData.length > 0 && (
                      <div className="mt-1 text-[10px] font-semibold text-dark-text2">
                        Total sold: <span className="text-emerald-200">{graphSoldTotal.toLocaleString()}</span>
                        <span className="mx-1 text-dark-text3">|</span>
                        {graphDateRange}
                      </div>
                    )}
                    {graphType === "returns" && !graphLoading && graphData.length > 0 && (
                      <div className="mt-1 text-[10px] font-semibold text-dark-text2">
                        Total returns: <span className="text-amber-200">{graphReturnsTotal.toLocaleString()}</span>
                        <span className="mx-1 text-dark-text3">|</span>
                        {graphDateRange}
                      </div>
                    )}
                    {graphType === "views" && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(["30d", "60d", "90d", "1yr"] as ViewWindow[]).map(window => (
                          <button
                            key={window}
                            type="button"
                            onClick={() => changeViewsGraphWindow(window)}
                            disabled={graphLoading}
                            className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors ${graphViewsWindow === window
                              ? "border-indigo-400 bg-indigo-500/20 text-indigo-200"
                              : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"}`}
                          >
                            {window}
                          </button>
                        ))}
                      </div>
                    )}
                    {graphType === "sold" && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(["30d", "60d", "90d", "1yr"] as ViewWindow[]).map(window => (
                          <button
                            key={window}
                            type="button"
                            onClick={() => changeSoldGraphWindow(window)}
                            disabled={graphLoading}
                            className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors ${graphSoldWindow === window
                              ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                              : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"}`}
                          >
                            {window}
                          </button>
                        ))}
                      </div>
                    )}
                    {graphType === "returns" && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(["30d", "60d", "90d", "1yr"] as ViewWindow[]).map(window => (
                          <button
                            key={window}
                            type="button"
                            onClick={() => changeReturnsGraphWindow(window)}
                            disabled={graphLoading}
                            className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors ${graphReturnsWindow === window
                              ? "border-amber-400 bg-amber-500/20 text-amber-200"
                              : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"}`}
                          >
                            {window}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <button onClick={() => setGraphStyle(null)} className="text-dark-text3 hover:text-dark-text"><X size={16} /></button>
                </div>
                {<PageLoadingBoundary loading={Boolean(graphLoading)} compact skeleton={<PageSkeleton name="Product chart" variant="detail" className="!min-h-0 !h-auto"><SkChart type="bar" height={220} /></PageSkeleton>}>{(graphLoading) ? null : (graphData.length > 0 ? (
                  <ResponsiveContainer width="100%" height={220}>
                    {graphType === "views" || graphType === "sold" ? (
                      <BarChart data={graphData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                        <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false}
                          tickFormatter={(d: string) => { const dt = new Date(d + "T00:00:00"); return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }} />
                        <YAxis tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={42} />
                        <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 10 }}
                          labelStyle={{ color: "rgb(var(--text2))", fontSize: 10 }} />
                        <Bar
                          dataKey={graphType === "views" ? "pageviews" : "sold"}
                          fill={graphType === "views" ? "#6366f1" : "#10b981"}
                          radius={[4, 4, 0, 0]}
                          minPointSize={3}
                          name={graphType === "views" ? "Pageviews" : "Units Sold"}
                        />
                      </BarChart>
                    ) : (
                      <AreaChart data={graphData}>
                        <defs>
                          <linearGradient id="pvGradPopup" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.35} />
                            <stop offset="100%" stopColor="#f59e0b" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                        <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false}
                          tickFormatter={(d: string) => { const dt = new Date(d + "T00:00:00"); return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }} />
                        <YAxis tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={35} />
                        <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 10 }}
                          labelStyle={{ color: "rgb(var(--text2))", fontSize: 10 }} />
                        <Area type="monotone" dataKey="returns" stroke="#f59e0b" fill="url(#pvGradPopup)" strokeWidth={2} name="Returns" dot={{ r: 2 }} activeDot={{ r: 4 }} />
                      </AreaChart>
                    )}
                  </ResponsiveContainer>
                ) : (
                  <div className="h-[120px] flex items-center justify-center text-dark-text3 text-xs">No data</div>
                ))}</PageLoadingBoundary>}
              </div>
            </div>
          </>
        )
      }
      {
        tab === "connection" && (
          <div className="space-y-4">
            <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
              <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
              <div>
                <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Connection Diagnostics</h4>
                <p className="text-[11px] text-dark-text3 mt-0.5">
                  This page pulls real-time and cached data from the following third-party integrations and platforms.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Local SQLite Database */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                      <Database size={15} className="text-indigo-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">SQLite Database (data.db)</h4>
                      <p className="text-[9px] text-dark-text3">Local SQL database storage</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Connects directly to the local database to query tracked product metadata, return rates, 90-day units sold, and suggested inventory tagging.
                </p>

              </div>

              {/* Shopify REST & GraphQL */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                      <ShoppingBag size={15} className="text-emerald-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Shopify API</h4>
                      <p className="text-[9px] text-dark-text3">Admin REST &amp; GraphQL Engine</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Queries real-time storefront multi-store inventory counts, size variations, variant active pricing, and syncs status across all 4 Shopify domains.
                </p>

              </div>

              {/* Faire API */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                      <Package size={15} className="text-amber-300" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Faire API</h4>
                      <p className="text-[9px] text-dark-text3">Marketplace product data</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Reads Faire marketplace product matches, variant availability, 30-day sold counts, and pushes approved Faire price updates separately from Shopify.
                </p>

              </div>

              {/* Redo API */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-teal-500/10 flex items-center justify-center">
                      <RefreshCw size={15} className="text-teal-300" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Redo API</h4>
                      <p className="text-[9px] text-dark-text3">Returns protection &amp; operations</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-3 leading-relaxed">
                  Pulls Redo return records, return status, refund/exchange context, store-level return metrics, and return workflow data.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[9px]">
                  <div className="rounded-lg border border-dark-border bg-dark-bg/50 px-2 py-1.5">
                    <span className="block uppercase text-dark-text3">Base URL</span>
                    <span className="font-semibold text-dark-text">REDO_BASE_URL</span>
                  </div>
                  <div className="rounded-lg border border-dark-border bg-dark-bg/50 px-2 py-1.5">
                    <span className="block uppercase text-dark-text3">Auth</span>
                    <span className="font-semibold text-dark-text">REDO_API</span>
                  </div>
                  <div className="rounded-lg border border-dark-border bg-dark-bg/50 px-2 py-1.5">
                    <span className="block uppercase text-dark-text3">Store</span>
                    <span className="font-semibold text-dark-text">REDO_STORE_ID</span>
                  </div>
                </div>
              </div>
              {/* Google Analytics 4 */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                      <Search size={15} className="text-indigo-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Google Analytics 4</h4>
                      <p className="text-[9px] text-dark-text3">Product Detail traffic stats</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Pulls organic and paid product pageviews, aggregate click stats, and conversion milestones over 30d, 60d, 90d, and 12m periods.
                </p>

              </div>
            </div>
          </div>
        )
      }

      {
        tab === "ai-audit" && (
          <DeadStockPanel auth={auth} />
        )
      }

      {/* ═══════ Product Drawer ═══════ */}
      {
        pricePlannerProduct && (
          <div className="tdo-dialog-scrim fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-6">
            <div className="w-full max-w-3xl bg-dark-bg2 border border-dark-border rounded-xl shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 border-b border-dark-border bg-dark-bg3">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-dark-text3 font-semibold">Push to Shopify</div>
                  <h3 className="text-sm font-bold text-dark-text">{pricePlannerProduct.style_number}</h3>
                </div>
                <button onClick={() => { setPendingPush(null); setPricePlannerProduct(null); }} className="p-1 rounded hover:bg-dark-bg2 text-dark-text3 hover:text-dark-text">
                  <X size={16} />
                </button>
              </div>

              <div className="p-4 space-y-4">
                {pendingPush && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-amber-300 font-semibold">Confirm Price Push</div>
                        <div className="mt-1 text-xs text-dark-text">
                          Push <span className="font-bold text-amber-200">{pendingPush.label}</span> for{" "}
                          <span className="font-bold">{pricePlannerProduct.style_number}</span>{" "}
                          ({pendingPush.stores.map(store => `${STORE_LABELS[store]} $${pendingPush.prices[store]}`).join(", ")})?
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          onClick={() => setPendingPush(null)}
                          disabled={pushingPriceStore !== null}
                          className="px-3 py-2 rounded-md border border-dark-border bg-dark-bg3 text-[11px] font-semibold text-dark-text2 hover:text-dark-text disabled:opacity-40"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={() => pushPlannedPriceGroup(pendingPush.stores, pendingPush.prices, pendingPush.label)}
                          disabled={pushingPriceStore !== null}
                          className="px-3 py-2 rounded-md bg-emerald-600 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                        >
                          {pushingPriceStore !== null ? "Pushing..." : "Confirm Push"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {plannerMsg && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-[11px] font-semibold ${plannerMsg.startsWith("Success:")
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                      : "border-red-500/30 bg-red-500/10 text-red-300"
                      }`}
                  >
                    {plannerMsg}
                  </div>
                )}

                <section>
                  <div className="text-[10px] uppercase tracking-wider text-dark-text3 font-semibold mb-2">Current Exact Prices</div>
                  <div className="grid grid-cols-5 gap-2">
                    {PUSH_STORES.map(store => (
                      <div key={store} className="rounded-lg bg-dark-bg3 border border-dark-border p-3">
                        <div className="text-[10px] uppercase text-dark-text3 font-semibold">{STORE_LABELS[store]}</div>
                        <div className="mt-2 text-sm font-bold text-dark-text">{money(plannerExactPrices[store])}</div>
                      </div>
                    ))}
                  </div>
                </section>

                <section>
                  <div className="flex items-center justify-between mb-2">
                    <div className="text-[10px] uppercase tracking-wider text-dark-text3 font-semibold">Edited Prices To Push</div>
                    <div className="text-[10px] text-dark-text3">One push updates TDO retail and WDO/KOS/IM wholesale; Faire unchanged</div>
                  </div>
                  <div className="space-y-3">
                    <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.04] overflow-hidden">
                      <div className="flex items-center justify-between gap-3 border-b border-emerald-500/15 px-3 py-2">
                        <div>
                          <div className="text-sm font-bold text-dark-text">Shopify Stores</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {["TDO retail", "WDO wholesale", "KOS wholesale", "IM wholesale"].map(label => (
                              <span key={label} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-0.5 text-[9px] font-semibold text-dark-text3">
                                {label}
                              </span>
                            ))}
                          </div>
                        </div>
                        <button
                          onClick={requestRetailWholesaleConfirmation}
                          disabled={!plannedPrices.tdo || !plannedPrices.wdo || pushingPriceStore !== null}
                          className="shrink-0 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                        >
                          {["tdo", "wdo", "kos", "im"].includes(pushingPriceStore || "") ? "Pushing..." : "Push to Shopify"}
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3">
                        <label className="block">
                          <div className="mb-1 flex items-center justify-between">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Retail</span>
                            <span className="text-[9px] text-dark-text3">TDO</span>
                          </div>
                          <input
                            value={plannedPrices.tdo}
                            onChange={e => setPlannedPrices(prev => ({ ...prev, tdo: e.target.value }))}
                            className="input-field w-full"
                          />
                        </label>
                        <label className="block">
                          <div className="mb-1 flex items-center justify-between">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Wholesale</span>
                            <span className="text-[9px] text-dark-text3">WDO / KOS / IM</span>
                          </div>
                          <input
                            value={plannedPrices.wdo}
                            onChange={e => {
                              const val = e.target.value;
                              const num = Number(val);
                              const faireVal = Number.isFinite(num) && num > 0 ? (num * 1.05).toFixed(2) : "";
                              setPlannedPrices(prev => ({
                                ...prev,
                                wdo: val,
                                kos: val,
                                im: val,
                                faire: faireVal,
                              }));
                            }}
                            className="input-field w-full"
                          />
                        </label>
                      </div>
                    </div>

                    <div className="rounded-lg border border-dark-border bg-dark-bg3 p-3">
                      <div className="mb-2 flex items-center justify-between gap-3">
                        <div>
                          <div className="text-sm font-bold text-dark-text">Faire</div>
                          <div className="text-[9px] text-dark-text3">+5% of wholesale</div>
                        </div>
                        <button
                          onClick={() => requestPushConfirmation("faire")}
                          disabled={!plannedPrices.faire || pushingPriceStore !== null}
                          className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                        >
                          {pushingPriceStore === "faire" ? "Pushing..." : "Push Faire"}
                        </button>
                      </div>
                      <input
                        value={plannedPrices.faire}
                        onChange={e => setPlannedPrices(prev => ({ ...prev, faire: e.target.value }))}
                        className="input-field w-full"
                      />
                    </div>
                  </div>
                </section>
              </div>
            </div>
          </div>
        )
      }

      {
        drawerStyle && (
          <ProductDrawer
            styleNumber={drawerStyle}
            products={products}
            onClose={() => {
              setDrawerStyle(null);
              setSearchParams(prev => {
                const next = new URLSearchParams(prev);
                next.delete("style");
                return next;
              });
            }}
            onRefresh={() => { loadOverview(); fetchProducts(); }}
            note={productNotes[drawerStyle] ?? ""}
            noteDraft={noteDrafts[drawerStyle] ?? productNotes[drawerStyle] ?? ""}
            canEditNotes={auth.canEdit("products")}
            savingNote={savingNoteStyle === drawerStyle}
            onNoteDraftChange={(note) => setNoteDrafts(prev => ({ ...prev, [drawerStyle]: note }))}
            onSaveNote={() => saveProductNote(drawerStyle)}
          />
        )
      }

      {/* Premium Toast Notification */}
      {toast && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-[9999] max-w-sm w-full animate-in slide-in-from-top duration-300">
          <div className="rounded-xl border border-indigo-500/20 bg-dark-bg2/90 backdrop-blur-xl p-4 shadow-2xl shadow-black/40 ring-1 ring-white/10">
            <div className="flex items-start gap-3">
              {toast.type === "success" && (
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
                  <Check className="h-5 w-5" />
                </div>
              )}
              {toast.type === "error" && (
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-500/10 text-red-400">
                  <AlertTriangle className="h-5 w-5" />
                </div>
              )}
              {toast.type === "warning" && (
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
                  <AlertTriangle className="h-5 w-5" />
                </div>
              )}
              {toast.type === "info" && (
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-400">
                  <Info className="h-5 w-5" />
                </div>
              )}
              <div className="flex-1 space-y-1">
                <h4 className="text-xs font-bold uppercase tracking-wider text-dark-text1">
                  {toast.title || (toast.type === "success" ? "Success" : toast.type === "error" ? "Error" : "Notification")}
                </h4>
                <div className="text-[11px] leading-relaxed text-dark-text2 whitespace-pre-line">
                  {toast.message}
                </div>
              </div>
              <button
                onClick={() => setToast(null)}
                className="rounded-lg p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text1 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  ))}
      </PageLoadingBoundary>;
}
