import { hasChoices } from "../components/panelColumns/usePanelColumns";
import { useMasterShared, useMasterLinkedState, useLinkedMasterLook, saveMasterShared, type MasterFilters } from "../lib/masterShared";
import { MasterLookControl, UseMasterLayoutButton } from "../components/MasterTemplateControls";
import { renameHeaderContent } from "../components/table/headerContent";
import { PanelApproval } from "../components/products/PanelApproval";
import { PanelTitle, PanelTitleApprovalContext } from "../components/products/PanelTitle";
import { ProductPopupHeader, ProductTabIcon } from "../components/products/ProductPopupHeader";
import { ProductTabApproval } from "../components/products/ProductTabApproval";
import { OverflowPills } from "../components/ui/OverflowPills";
import {
  ColumnMoveGrip, useColumnMoveSelection,
  FilterToolbar, FiltersColumnsDropdown, PinnedColumnsDropdown, type FiltersColumnsConfig,
  PRODUCT_TABLE_HEADER_PILL as TH_PILL, ProductTablePagination
} from "../components/custom-pages/Filters";
import { downloadCsv } from "../lib/csvExport";
import { createContext, useContext } from "react";
import { moveColumnOrder } from "../lib/columnPrefs";
import { Modal } from "../components/panel/Modal";
import { usePanelColumns } from "../components/panelColumns/usePanelColumns";

import type { PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import ProductSelect from "../components/products/ProductSelect";
import ProductColumnColorEditor from "../components/products/ProductColumnColorEditor";
import { patchColumnColors, type ColumnColors } from "../lib/columnColors";
import { Palette } from "lucide-react";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import ProductRangeFilter, { type ProductRange, type ProductRangeKey, PRODUCT_RANGE_LABELS } from "../components/products/ProductRangeFilter";
import ProductConnections, { type BulkTagReadEvidence } from "../components/products/ProductConnections";
import { getDaysOfInventory } from "./products/inventory";
import { PRODUCT_HEADER_DESCRIPTIONS, syncHeaderDescription } from "./products/headerDescriptions";
import { TableLoadingBoundary } from "../components/ui/TableLoadingBoundary";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { SkBlock, SkTable, SkChart } from "../components/ui/SkeletonPrimitives";
import PageSkeleton, { type SkeletonColumn } from "../components/ui/PageSkeleton";
import { Children, cloneElement, isValidElement, lazy, useState, useEffect, useCallback, useRef, useMemo, useLayoutEffect } from "react";
import type { ReactNode, ReactElement } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { api, request } from "../lib/api";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import type { Product, ProductStats, SkuAnalysis, AnalyticsPoint } from "../types";
import { RefreshCw, Search, AlertTriangle, CheckCircle2, Trophy, X, ExternalLink, Package, Calendar, ShoppingBag, ChevronLeft, ChevronRight, Shield, Database, Check, Pencil, Plus, Minus, ChevronDown, ChevronUp, ArrowDown, ArrowUp, ArrowUpDown, Info, ClipboardList, Download, GripVertical, History, Eye, Edit2, Users, SlidersHorizontal, Pin, Trash2 } from "lucide-react";
import { RESIZE_HANDLES, useResizableDialog } from "../components/customer-master/useResizableDialog";
import { useProductFeedAuditColumns } from "../components/products/productFeedAuditColumns";
import { useStyleHubColumns } from "../components/stylehub/StyleHubColumnManager";
import ProductStyleOverview, { type ProductOverviewMode, type ProductOverviewAccessItem, type ProductOverviewSectionKey } from "../components/products/ProductStyleOverview";
import MasterProductRecordModal, { masterProductRow } from "../components/products/MasterProductRecordModal";
import { ProductTaggingPanel } from "../components/products/ProductTaggingPanel";
import ProductPageSidebar from "../components/products/ProductPageSidebar";
import { ProductHeaderTooltip } from "../components/products/ProductHeaderTooltip";
import { LazyPane } from "../lib/lazyPane";
import { ThemedTooltip } from "../components/ui/ThemedTooltip";

// Products' date dropdown only offers the sales windows data.db stores (plus 12m as the "All" preset).
const PRODUCT_SALES_WINDOWS = [30, 60, 90] as const;

const ProductDrawer = lazy(() => import("../components/ProductDrawer"));
const VariantTrackerTab = lazy(() => import("../components/products/VariantTrackerTab"));
const GoogleLabelRulesTab = lazy(() => import("../components/products/GoogleLabelRulesTab"));
const ProductFeedAuditTab = lazy(() => import("../components/products/ProductFeedAuditTab"));
const ProductSyncTab = lazy(() => import("../components/products/productSync/ProductSyncTab"));
const HealthDashboard = lazy(() => import("../components/ops_health/HealthDashboard"));
const ProductComparisonTab = lazy(() => import("../components/products/ProductComparisonTab"));
const ProductTaggingBoard = lazy(() => import("../components/products/ProductTaggingBoard").then(module => ({ default: module.ProductTaggingBoard })));
const SkuAnalysisPanel = lazy(() => import("../components/SkuAnalysisPanel"));
const DeadStockPanel = lazy(() => import("../components/listing/DeadStockPanel"));
const ProductWorkOrderModal = lazy(() => import("../components/workorders/ProductWorkOrderModal"));
const WorkOrderKanban = lazy(() => import("../components/workorders/WorkOrderKanban"));
const WorkOrderDetail = lazy(() => import("../components/workorders/WorkOrderDetail"));
const WorkOrderPanel = lazy(() => import("../components/workorders/WorkOrderPanel"));
const PricePanelAccess = lazy(() => import("../components/products/PricePanelAccess"));
const ProductsAccessTab = lazy(() => import("../components/admin/ProductsAccessTab"));
const BulkStyleTaskTracker = lazy(() => import("../components/workorders/StyleTaskTracker").then(module => ({ default: module.BulkStyleTaskTracker })));
const ProductMetricChart = lazy(() => import("../components/products/ProductMetricChart"));
import GmcProductDetails from "../components/products/GmcProductDetails";
import { ListingIssues, ListingIssueFilter, LISTING_ISSUE_OPTIONS, useListingChecks, type ListingIssueFilterValue, type ListingIssueCounts } from "../components/products/ListingIssues";
import { CountryBadges } from "../components/products/GmcIssueCard";
import { GMC_COUNTRIES, gmcCountryLabel } from "../components/products/GmcCountrySelect";
import { gmcLabelStatus } from "../components/products/gmcLabelStatus";
import { createGmcSyncPoller, type GmcSyncStatus } from "../components/products/gmcSyncPolling";

import {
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
  PriceInputWithModifiersProps,
  TagPrefixSelectorColumnProps,
  PUSH_RETRY_HINT,
  PUSH_CONTEXT_PATTERN,
  PUSH_FAILURE_PATTERN,
  withPushFailureRetryHint,
  METRIC_WINDOWS,
  TAG_PREFIX_FILTERS,
  PRODUCT_EDIT_TABS,
  DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY,
  PRODUCT_EDIT_TAB_VISIBILITY_KEY,
  PRODUCT_EDIT_TAB_DELETED_KEY,
  PRODUCT_OVERVIEW_SECTIONS,
  DEFAULT_PRODUCT_OVERVIEW_SECTIONS,
  PRODUCT_OVERVIEW_SECTIONS_PREF_KEY,
  PRODUCT_OVERVIEW_SECTIONS_DELETED_KEY,
  GOOGLE_LABEL_KEY_OPTIONS,
  STORES,
  PUSH_STORES,
  STORE_LABELS,
  BULK_STATUS_OPTIONS,
  FALLBACK_BULK_BEST_TAGS,
  FALLBACK_BULK_TOP_TAGS,
  FALLBACK_BULK_PIN_TAGS,
  FALLBACK_BULK_NO_TAGS,
  BULK_CURATED_TAG_PREFIXES,
  shouldHideBulkTagOption,
  BULK_TAG_SHEET_ID,
  BULK_TAG_SHEET_GID,
  BULK_TAG_SHEET_URL,
  DEFAULT_BULK_CURATED_TAGS,
  parseCsvRows,
  cleanSheetTags,
  readSingleColumnRows,
  fetchSheetRangeTags,
  PAGE_SIZE,
  PRODUCT_COLUMNS_PREF_KEY,
  DEFAULT_VENDOR,
  NEW_YORK_VENDOR_FILTER,
  NEW_YORK_VENDOR_NAMES,
  HIDDEN_VENDOR_FILTERS,
  PRODUCT_COLUMNS,
  PRODUCT_COLUMN_SOURCE,
  PRODUCT_COLUMN_SYNC_GROUP,
  FELYA_ONLY_PRODUCT_COLUMN_KEYS,
  DEFAULT_PRODUCT_COLUMN_ORDER,
  EXTRA_GOOGLE_LABEL_COLUMNS,
  GOOGLE_LABEL_TABLE_FIELDS,
  GOOGLE_LABEL_COLUMN_KEYS,
  CUSTOM_LABEL_TAB_COLUMN_ORDER,
  LABEL_STATUS_COLUMN,
  GMC_ERRORS_COLUMN,
  GMC_DESCRIPTION_COLUMN,
  HIDDEN_BY_DEFAULT_COLUMNS,
  DEFAULT_PRODUCT_COLUMNS,
  TAG_FILTER_COLUMN_KEYS,
  ANALYTICS_METRIC_COLUMN_KEYS,
  ANALYTICS_PRESET_COLUMN_KEYS,
  LISTING_PRESET_COLUMN_KEYS,
  EXPORT_COLUMNS,
  DEFAULT_EXPORT_COLUMNS,
  placeTdoStatusAfterStock,
  customLabelDraftId,
  normalizeProductColumnOrder,
  windowDays,
  soldFieldForWindow,
  formatLocalDate,
  normalizeDailyPageviews,
  normalizeDailySold,
  normalizeDailyReturns,
  getWholesalePriceValue,
  formatCostMultiplier,
  adminLinkForProduct,
  parseTagList,
  tagKey,
  sameTags,
  diffTags,
  readableList,
  getStatusInfo,
  getTdoChannelStatusInfo,
  getInventoryIssueInfo,
  getGmcApprovalInfo,
  mergeGmcSummary,
  buildGmcTaskDescription,
  getPriceNote,
  todayForPushHistory,
  minPushHistoryDate,
  productReturnSizeRank,
  daysAgoForProductsISO,
  PriceInputWithModifiers,
  TagPrefixSelectorColumn,
  STICKY_SEAM,
  STICKY_EDGE,
  ColumnOrderedTr,
} from "./products";
const LEADING_PRODUCT_COLUMNS = ["bulkEdit", "image", "style"];
/** Filter-bar controls the Master editor can show or hide for everyone (Customize → Filters). */
const MASTER_BUILT_IN_FILTERS = [
  { key: "search", label: "Search", description: "Search style, vendor and tags" },
  { key: "vendor", label: "Vendor / product set", description: "e.g. Master Products, All Vendors" },
  { key: "approval", label: "Approval", description: "GMC approval status" },
  { key: "bulkPush", label: "Bulk Push button", description: "Push selected styles to the stores" },
  { key: "inventory", label: "Inventory", description: "Less than / more than 10 in stock" },
  { key: "tags", label: "Tags", description: "Filter by product tags" },
];

// Keep native product headers and cells aligned while users resize or reorder columns.
const ProductPinsContext = createContext<{ keys: string[]; widths: Record<string, number> }>({ keys: [], widths: {} });
function AdjustableProductRow({ children, widths, onWidth, onMove, onSwap, renderColorControl, ...props }: any) {
  const extraPins = useContext(ProductPinsContext);
  const resize = useRef<{ key: string; x: number; width: number; nextWidth?: number } | null>(null);
  const pinned = extraPins.keys;
  props.columnOrder = [...new Set([...pinned, ...LEADING_PRODUCT_COLUMNS, ...(props.columnOrder || [])])];
  const canMove = (key: string) => !LEADING_PRODUCT_COLUMNS.includes(key) && !pinned.includes(key);
  const [swapSource, setSwapSource] = useColumnMoveSelection();
  const controls = (key: string, label: string) => <>
    {canMove(key) && <ColumnMoveGrip columnKey={key} label={label} selected={swapSource} onSelect={setSwapSource} onSwap={onSwap}
      onDragStart={event => { event.dataTransfer.setData("application/product-column", key); event.dataTransfer.effectAllowed = "move"; }} />}
    <span role="separator" aria-orientation="vertical" aria-label={`Resize ${label} column`} tabIndex={0} title="Drag to resize; use arrow keys for small adjustments" className="absolute right-0 top-0 z-[80] h-full w-2 cursor-col-resize touch-none border-r-2 border-transparent hover:border-indigo-400 focus:border-indigo-400 focus:outline-none" onClick={event => { event.preventDefault(); event.stopPropagation(); }} onPointerDown={event => { event.preventDefault(); event.stopPropagation(); const cell = event.currentTarget.closest("th"); resize.current = { key, x: event.clientX, width: cell?.getBoundingClientRect().width || 120 }; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={event => { const current = resize.current; if (current?.key === key) {
      current.nextWidth = Math.max(48, Math.min(1000, Math.round(current.width + event.clientX - current.x)));
      const table = event.currentTarget.closest("table");
      table?.querySelectorAll<HTMLElement>("[data-col]").forEach(cell => { if (cell.dataset.col === key) { cell.style.width = `${current.nextWidth}px`; cell.style.minWidth = `${current.nextWidth}px`; cell.style.maxWidth = `${current.nextWidth}px`; } });
    } }} onPointerUp={() => { const current = resize.current; resize.current = null; if (current?.nextWidth) onWidth(key, current.nextWidth); }} onPointerCancel={() => { const current = resize.current; resize.current = null; if (current?.nextWidth) onWidth(key, current.nextWidth); }} onLostPointerCapture={() => { const current = resize.current; resize.current = null; if (current?.nextWidth) onWidth(key, current.nextWidth); }} onKeyDown={event => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); const current = event.currentTarget.closest("th")?.getBoundingClientRect().width || 120; onWidth(key, Math.max(48, Math.min(1000, current + (event.key === "ArrowRight" ? 10 : -10)))); } }} />
  </>;
  const cells = Children.toArray(children).map(node => {
    if (!isValidElement(node)) return node;
    let child = node as ReactElement<any>;
    const key = child.props["data-col"] || child.props.dataCol;
    if (!key) return child;
    const width = widths[key];
    const pinnedIndex = pinned.indexOf(key);
    const left = pinnedIndex >= 0 ? pinned.slice(0, pinnedIndex).reduce((sum, item) => sum + (widths[item] ?? extraPins.widths[item] ?? 180), 0) : undefined;
    if (extraPins.keys.includes(key)) child = cloneElement(child, { className: `${child.props.className || ""} sticky !bg-dark-bg2 ${child.type === "td" ? "z-30" : "!z-[70]"}` });
    const header = child.type !== "td";
    return cloneElement(child, { style: { ...child.props.style, ...(width ? { width, minWidth: width, maxWidth: width } : {}), ...(left !== undefined ? { left, boxShadow: pinnedIndex === pinned.length - 1 ? STICKY_EDGE : STICKY_SEAM } : {}) }, ...(child.type === "th" ? { onDragOver: (event: any) => { if (canMove(key) && event.dataTransfer.types.includes("application/product-column")) event.preventDefault(); }, onDrop: (event: any) => { const source = event.dataTransfer.getData("application/product-column"); if (source && canMove(key)) { event.preventDefault(); event.stopPropagation(); onMove(source, key); } } } : {}) }, ...(header && child.type === "th" && ["bulkEdit", "image"].includes(key) ? [<div className="relative">{child.props.children}{controls(key, key)}</div>] : [child.props.children]));
  });
  return <ColumnOrderedTr {...props} onClickCapture={renderColorControl ? (event: any) => { if (!swapSource || event.target.closest('[role="separator"], [data-column-move-grip], .tc-seg')) return; const target = event.target.closest("th")?.dataset.col; if (!target || !canMove(target)) return; event.preventDefault(); event.stopPropagation(); if (target !== swapSource) onSwap(swapSource, target); setSwapSource(null); } : undefined} columnPresetView="all" renderColorControl={renderColorControl ? (key: string, label: string) => <>{controls(key, label)}{renderColorControl(key, label)}</> : undefined} onDragOver={renderColorControl ? (event: any) => { if (event.dataTransfer.types.includes("application/product-column")) event.preventDefault(); } : undefined} onDrop={renderColorControl ? (event: any) => { const key = event.target.closest("th")?.dataset.col; const source = event.dataTransfer.getData("application/product-column"); if (source && key && canMove(key)) { event.preventDefault(); onMove(source, key); } } : undefined}>{cells}</ColumnOrderedTr>;
}

interface Props {
  masterTemplate?: boolean;
  auth: {
    sections?: SectionAccess | null;
    user?: { id: number; role: string; name: string; email?: string };
    canView: (s: string) => boolean;
    canSubViewProductsIssues: (s: string) => boolean;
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
  }
}

type IssueMetricTone = "reference" | "neutral" | "mismatch" | "missing" | "available" | "unavailable";

type IssueMetricCellModel = {
  text: string;
  tone: IssueMetricTone;
  note: string | null;
  syncNote: string | null;
  /** Hover card: a heading, then a label with one line per finding. Cells without one use the note as a tooltip. */
  card?: HoverCardContent;
  /** Short chips shown in the cell instead of the note (e.g. "Black: 2"); the card carries the full list. */
  pills?: string[];
};

const ISSUE_COMPARE_STORES = [
  { key: "tdo", label: "TDO" },
  { key: "wdo", label: "WDO" },
  { key: "kos", label: "KOS" },
  { key: "im", label: "IM" },
  { key: "faire", label: "Faire" },
  { key: "faire_im", label: "Faire IM" },
] as const;

const isFaireStore = (store: string) => store === "faire" || store === "faire_im";

const FAIRE_MARKUP_MULTIPLIER = 1.15;

function getExpectedFairePrice(wdoBase: number | null): number | null {
  if (wdoBase === null || !Number.isFinite(wdoBase) || wdoBase <= 0) return null;
  return Math.round(wdoBase * FAIRE_MARKUP_MULTIPLIER);
}

function isFairePriceSynced(price: number, wdoBase: number | null): boolean {
  if (wdoBase === null || !Number.isFinite(wdoBase) || wdoBase <= 0) return true;
  const exactTarget = wdoBase * FAIRE_MARKUP_MULTIPLIER;
  const roundedTarget = Math.round(exactTarget);
  return Math.abs(price - roundedTarget) < 0.015 || Math.abs(price - exactTarget) < 0.015;
}

function formatExpectedFairePrice(wholesale: number | null | undefined): string {
  const expected = getExpectedFairePrice(wholesale ?? null);
  return expected !== null ? expected.toFixed(2) : "";
}

const ISSUE_COMPARE_FIELDS = [
  { key: "price", label: "$" },
  { key: "inventory", label: "Stock" },
  { key: "availability", label: "Availability" },
  { key: "listing", label: "Listing issues" },
] as const;

function issueColumnLabel(store: string, field: string): string {
  return field === "price" ? `${store} $` : field === "inventory" ? "Stock" : field === "listing" ? `${store} issues` : "Availability";
}

const ISSUE_COLUMNS = [
  { key: "bulkEdit", label: "Edit" },
  { key: "image", label: "Image" },
  { key: "style", label: "Style #" },
  { key: "vendor", label: "Vendor" },
  ...ISSUE_COMPARE_STORES.flatMap(store => ISSUE_COMPARE_FIELDS.map(field => ({
    key: `${store.key}:${field.key}`, label: `${store.label} ${field.label}`,
  }))),
];

const PRICE_COLUMN_KEYS: ProductColumnKey[] = ["bulkEdit", "image", "style", "retail", "retailMultiplier", "wholesale", "wholesaleMultiplier", "cost"];
const PRICE_COLUMNS = PRICE_COLUMN_KEYS.map(key => ({
  key,
  label: PRODUCT_COLUMNS.find(column => column.key === key)?.label || key,
  pinned: key === "bulkEdit" || key === "image" || key === "style",
}));

const CUSTOM_LABEL_COLUMNS = CUSTOM_LABEL_TAB_COLUMN_ORDER.map(key => ({
  key,
  label: key === LABEL_STATUS_COLUMN ? "Status"
    : key === GMC_ERRORS_COLUMN ? "GMC Error Name"
      : key === GMC_DESCRIPTION_COLUMN ? "Description"
        : PRODUCT_COLUMNS.find(column => column.key === key)?.label || key,
}));

function issueColumnWidth(key: string): number {
  if (key === "bulkEdit") return 80;
  if (key === "image") return 96;
  if (key === "style") return 132;
  if (key === "vendor") return 164;
  if (key === "approval") return 128;
  if (key === "status") return 188;
  if (key.endsWith(":price")) return 100;
  if (key.endsWith(":availability")) return 136;
  if (key.endsWith(":inventory")) return 84;
  if (key.endsWith(":listing")) return 100;
  return 132;
}

function readStorePrice(product: Product, store: string): number | null {
  const raw = Number((product as any)[`${store}_price`]);
  return Number.isFinite(raw) && raw > 0 ? raw : null;
}

function readStoreInventory(product: Product, store: string): number | null {
  const value = (product as any)[`${store}_inventory`];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function storeIsAvailable(product: Product, store: string): boolean {
  const status = String((product as any)[`${store}_status`] || "").trim().toLowerCase();
  if (isFaireStore(store)) return status === "active" || (status.includes("publish") && !status.includes("unpublish"));
  return status === "active";
}

function storeAvailabilityLabel(product: Product, store: string): { text: string; note: string | null } {
  if (storeIsAvailable(product, store)) return { text: "Available", note: null };
  const status = String((product as any)[`${store}_status`] || "").trim().toLowerCase();
  if (status.includes("draft")) return { text: "Draft", note: "Draft: customers can't see or buy it" };
  if (!status || status === "none" || status === "unavailable") return { text: "Not listed", note: "Not listed on this store" };
  return { text: "Unavailable", note: `Status: ${status}` };
}

// Why a store's inventory differs from TDO, told by variant (color) only, never by quantity. A chip reads
// "Black: 12 missing" (TDO has 12 variants of it the store does not list) or "Pink: differs" (same variants, other
// stock). A chip that does not fit is cut off, which opens the hover card with the full list.
function inventoryMismatchReason(product: Product, store: string, storeLabel: string): { note: string; card: HoverCardContent; pills: string[] } {
  const note = "Inventory is mismatched with TDO";
  const gap = product.variant_gaps?.[store];
  const missing = (gap?.missing_variants ?? []).map(m => `${m.color}: ${m.count} missing`);
  const differs = (gap?.qty_diff ?? []).map(d => `${d.color}: differs`);
  const lines = [...missing, ...differs];
  if (!lines.length) return { note, pills: [], card: { heading: "Inventory is mismatched with TDO", sections: [] } };
  const shown = lines.slice(0, 8);
  if (lines.length > shown.length) shown.push(`+${lines.length - shown.length} more`);
  return {
    note,
    // Three chips fit comfortably; ".." means there are more and opens the hover card.
    pills: [...lines.slice(0, 3), ...(lines.length > 3 ? [".."] : [])],
    card: {
      heading: differs.length ? `Inventory is mismatched on ${storeLabel} As per TDO` : `Missing Inventory Items on ${storeLabel} As per TDO`,
      sections: [{ label: "Variants:", lines: shown }],
    },
  };
}

function issueMetricPresentation(tone: IssueMetricTone): { card: string; text: string; icon: "ok" | "alert" } {
  if (tone === "available" || tone === "neutral") {
    return {
      card: "border-emerald-100 bg-emerald-50/80 dark:border-emerald-500/20 dark:bg-emerald-500/10",
      text: "text-emerald-700 dark:text-emerald-300",
      icon: "ok",
    };
  }
  if (tone === "mismatch") {
    return {
      card: "border-amber-100 bg-amber-50/80 dark:border-amber-500/20 dark:bg-amber-500/10",
      text: "text-amber-700 dark:text-amber-300",
      icon: "alert",
    };
  }
  if (tone === "missing" || tone === "unavailable") {
    return {
      card: "border-rose-100 bg-rose-50/80 dark:border-rose-500/20 dark:bg-rose-500/10",
      text: "text-rose-600 dark:text-rose-300",
      icon: "alert",
    };
  }
  return {
    card: "border-slate-200 bg-slate-50/90 dark:border-dark-border dark:bg-dark-bg3",
    text: "text-slate-700 dark:text-dark-text",
    icon: "ok",
  };
}

function issueMetricDetail(metric: IssueMetricCellModel): string {
  if (metric.tone === "available") return "";
  if (metric.note) return metric.note;
  if (metric.syncNote) return metric.syncNote;
  if (metric.tone === "missing") return "Missing from store";
  return "Reference value";
}

type HoverCardContent = { heading: string; sections: { label: string; lines: string[] }[] };

// White hover card with a small arrow, used instead of the browser's black tooltip. It opens only when the cell
// cannot show everything: a [data-clip] child that is cut off, or a [data-more] child (the ".." chip).
// Fixed + portal so the table's scroll area never clips it; it opens upward near the bottom edge of the window.
function HoverCard({ card, className, children }: { card: HoverCardContent | null; className?: string; children: ReactNode }) {
  const [anchor, setAnchor] = useState<{ x: number; top: number; bottom: number } | null>(null);
  const show = (el: HTMLElement) => {
    const cutOff = el.querySelector("[data-more]") !== null
      || Array.from(el.querySelectorAll<HTMLElement>("[data-clip]")).some(n => n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1);
    if (!cutOff) return;
    const r = el.getBoundingClientRect();
    setAnchor({ x: r.left + r.width / 2, top: r.top, bottom: r.bottom });
  };
  const hide = () => setAnchor(null);
  const below = anchor ? anchor.bottom + 200 < window.innerHeight : true;
  const center = anchor ? Math.min(Math.max(anchor.x, 140), window.innerWidth - 140) : 0;
  return (
    <div
      className={className}
      tabIndex={card ? 0 : undefined}
      onMouseEnter={card ? e => show(e.currentTarget) : undefined}
      onMouseLeave={card ? hide : undefined}
      onFocus={card ? e => show(e.currentTarget) : undefined}
      onBlur={card ? hide : undefined}
    >
      {children}
      {card && anchor && createPortal(
        <div
          role="tooltip"
          style={{
            position: "fixed",
            left: center,
            top: below ? anchor.bottom + 10 : anchor.top - 10,
            transform: below ? "translateX(-50%)" : "translate(-50%, -100%)",
          }}
          className="pointer-events-none z-[300] w-max max-w-[260px] rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-left text-slate-800 shadow-lg"
        >
          {/* small arrow pointing at the element this card belongs to */}
          <span
            aria-hidden
            style={{ left: `calc(50% + ${anchor.x - center}px)` }}
            className={`absolute h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-white ${below ? "-top-[6px] border-l border-t border-slate-200" : "-bottom-[6px] border-b border-r border-slate-200"}`}
          />
          <div className="text-[11.5px] font-bold leading-snug text-slate-900">{card.heading}</div>
          {card.sections.map(section => (
            <div key={section.label} className="mt-1.5 flex gap-1.5 text-[11px] leading-snug">
              <span className="shrink-0 font-semibold text-slate-500">{section.label}</span>
              <ul className="space-y-0.5 text-slate-700">{section.lines.map(line => <li key={line}>{line}</li>)}</ul>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

function IssueMetricValue({ metric }: { metric: IssueMetricCellModel }) {
  const tone = issueMetricPresentation(metric.tone);
  const status = metric.tone === "neutral" ? "Synced" : metric.tone === "mismatch" ? "Mismatch" : "";
  const detail = issueMetricDetail(metric);
  // Keep issue explanations on hover while the pill shows only its value and status.
  const card = metric.tone === "neutral" || metric.tone === "available"
    ? null
    : metric.card ?? (detail ? { heading: detail, sections: [] } : null);
  return (
    <HoverCard card={card} className={`mx-auto flex min-h-[40px] w-full max-w-[96px] flex-col items-center justify-center overflow-hidden rounded-md border px-1 py-1 text-center ${tone.card}`}>
      <span data-more={card ? "" : undefined} className={`inline-flex max-w-full items-center gap-1 text-[11px] font-bold ${tone.text}`}>
        {tone.icon === "ok" ? <CheckCircle2 size={13} className="shrink-0" /> : <AlertTriangle size={13} className="shrink-0" />}
        <span data-clip className="truncate">{metric.text}</span>
      </span>
      {status && <span className={`mt-0.5 text-[10.5px] font-medium leading-snug ${tone.text}`}>{status}</span>}
    </HoverCard>
  );
}

// Temporarily hidden in both style modals. Remove a mode here to restore its UI.
const HIDDEN_PRODUCT_MODAL_MODES = new Set<SingleEditMode>(["sheetNote", "analytics", "comparison"]);

export default function ProductsPage({ auth, masterTemplate = false }: Props) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "products");
  const canFeature = useCallback((name: string) => canUseDashboardFeature(
    dashboard, `can_feature_products_${name}`, auth.user?.role, auth.sections?.products, dashboards,
  ), [dashboard, auth.user?.role, auth.sections?.products, dashboards]);
  const isProductsAdmin = auth.user?.role === "admin";
  const isFerzanAdmin = Boolean(
    auth.user?.role === "admin" &&
    (auth.user?.email || "").trim().toLowerCase() === "felyasof@thedressoutlet.com"
  );
  const [requestedTab, setTab] = useState<ProdTab>("all");
  const canViewPrice = canFeature("price") && auth.canSubEditPushViewPrice("products");
  const canEditPrice = canViewPrice && canFeature("edit_price") && auth.canSubEditPushEditPrice("products");
  const isPriceView = requestedTab === "price" && canViewPrice && isDashboardTabOn(dashboards, "products", "price");
  const [priceAccessOpen, setPriceAccessOpen] = useState(false);
  const canViewIssues = auth.canSubViewProductsIssues("products") && isDashboardTabOn(dashboards, "products", "issues");
  const canOpenProductInventory = (canFeature("all") || canViewIssues) && auth.canSubEditInventory("products");
  const canViewProductMode = (mode: SingleEditMode): boolean => {
    if (mode === "price") return isPriceView && canViewPrice;
    if (isPriceView) return false;
    if (HIDDEN_PRODUCT_MODAL_MODES.has(mode) || !canFeature("all")) return false;
    switch (mode) {
      case "overview": return auth.canSubEditDetails("products");
      case "tags": return auth.canSubEditPushViewTags("products") || auth.canSubEditPushViewGoogleLabel("products");
      case "googleLabel": return auth.canSubEditPushViewGoogleLabel("products");
      case "status": return auth.canSubEditPushViewStatus("products");
      case "publishChannels": return auth.canSubEditPushViewPublishChannels("products");
      case "notes": return auth.canSubEditPushViewNotes("products") || auth.canSubEditNotes("products");
      case "analytics": return auth.canSubEditDetails("products") || auth.canSubEditGraphs("products");
      case "internalTags": return canFeature("internal_tags");
      case "sheetNote": return canFeature("sheet_note");
      case "return": return canFeature("return_details");
      case "variantTracker": return canFeature("variant_tracker");
      case "taskTracker": return canFeature("task_tracker");
      case "comparison": return canFeature("comparison");
      case "work": return canFeature("work");
      case "access": return isProductsAdmin;
    }
  };
  const canViewSheetNote = canViewProductMode("sheetNote");
  const availableTabs = (["all", "price", "issues", "productSync", "imageHealth", "customLabel", /* "productFeedAudit", */ "connectionSheet", "connection"] as ProdTab[]).filter(key => {
    if (key === "price") return canViewPrice && isDashboardTabOn(dashboards, "products", "price");
    if (key === "customLabel") {
      return isDashboardTabOn(dashboards, "products", "custom_label") &&
        canFeature("all") && auth.canSubEditPushViewGoogleLabel("products");
    }
    // Product Sync reports on the Sync board, so it follows Sync access plus its own on/off switch.
    if (key === "productSync") return canViewIssues && isDashboardTabOn(dashboards, "products", "product_sync");
    // Image Health reads the Image Taste bot's sheet; anyone on Products sees it, with its own on/off switch.
    if (key === "imageHealth") return isDashboardTabOn(dashboards, "products", "image_health");
    const catalogKey = key === "connectionSheet" ? "connection_sheet" : key === "productFeedAudit" ? "product_feed_audit" : key;
    return isDashboardTabOn(dashboards, "products", catalogKey) &&
      (key === "issues" ? canViewIssues : canFeature(catalogKey));
  });
  const canEditProductNotes = canFeature("all") && auth.canEdit("products") && (
    auth.canSubEditNotes("products") || auth.canSubEditPushEditNotes("products")
  );
  // -- Shared state -----------------------
  const [stats, setStats] = useState<ProductStats | null>(null);
  const [topPerformers, setTopPerformers] = useState<Product[]>([]);
  const [highReturns, setHighReturns] = useState<Product[]>([]);
  const [skuData, setSkuData] = useState<SkuAnalysis | null>(null);
  const [vendors, setVendors] = useState<{ vendor: string; count: number }[]>([]);
  const tab = availableTabs.includes(requestedTab) ? requestedTab : availableTabs[0];
  const inPanel = useWorkspaceSubtabs(availableTabs.map(key => ({ key, label: ({ all: "All", price: "Price", issues: "Sync", productSync: "Product Sync", imageHealth: "Image Health", customLabel: "Google Custom Labels", connectionSheet: "Connection Sheet", connection: "Connection" } as Record<string, string>)[key] ?? key })), tab, key => setTab(key as never));
  // Tabs that render the shared products table (same fetch, filters and row cells).
  const isProductTableTab = tab === "all" || tab === "price" || tab === "issues" || tab === "customLabel";
  const isPagedProductTab = tab === "all" || tab === "price" || tab === "customLabel";
  // Custom Label has two views: the label table, and the Google Label Rules editor.
  const [customLabelView, setCustomLabelView] = useState<"labels" | "rules">("labels");
  const showGoogleLabelRules = tab === "customLabel" && customLabelView === "rules";
  const productReadScope = `${tab || ""}:${canFeature("all")}:${canViewPrice}:${canViewIssues}`;
  const productReadScopeRef = useRef(productReadScope);
  productReadScopeRef.current = productReadScope;
  const [requestedConnectionSheetMode, setConnectionSheetMode] = useState<"all" | "issues">("all");
  const connectionSheetMode = canViewIssues ? requestedConnectionSheetMode : "all";
  useEffect(() => {
    if (!canViewIssues) {
      if (requestedTab === "issues") setTab("all");
      setConnectionSheetMode("all");
    }
  }, [canViewIssues, requestedTab]);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [singleEditStyle, setSingleEditStyle] = useState<string | null>(null);
  const autoAdvancePageRef = useRef<"first" | "last" | null>(null);
  const [singleEditMode, setSingleEditMode] = useState<SingleEditMode>("overview");
  const [singleTabsMenuOpen, setSingleTabsMenuOpen] = useState(false);
  const [bulkTabsMenuOpen, setBulkTabsMenuOpen] = useState(false);
  const [editTabVisibility, setEditTabVisibility] = useState<Record<ProductEditTabMode, boolean>>(() => {
    if (typeof window === "undefined") return DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY;
    try {
      const saved = window.localStorage.getItem(PRODUCT_EDIT_TAB_VISIBILITY_KEY);
      return saved ? { ...DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY, ...JSON.parse(saved) } : DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY;
    } catch {
      return DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY;
    }
  });
  const [deletedEditTabs, setDeletedEditTabs] = useState<ProductEditTabMode[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const saved = JSON.parse(window.localStorage.getItem(PRODUCT_EDIT_TAB_DELETED_KEY) || "[]");
      const allowed = new Set(PRODUCT_EDIT_TABS.map(tab => tab.mode));
      return Array.isArray(saved) ? saved.filter((mode): mode is ProductEditTabMode => allowed.has(mode)) : [];
    } catch {
      return [];
    }
  }); const [searchParams, setSearchParams] = useSearchParams();
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" | "info" | "warning"; title?: string } | null>(null);
  const [gmcApprovalProduct, setGmcApprovalProduct] = useState<Product | null>(null);
  const [gmcLoading, setGmcLoading] = useState(false);
  const [gmcError, setGmcError] = useState<string | null>(null);
  const [gmcSyncStatus, setGmcSyncStatus] = useState<GmcSyncStatus | null>(null);
  const [assignTaskProduct, setAssignTaskProduct] = useState<Product | null>(null);
  const [assignTaskSource, setAssignTaskSource] = useState<"gmc" | "product">("gmc");
  const overviewPrefsSaveTimer = useRef<number | null>(null);
  const [overviewPrefsLoaded, setOverviewPrefsLoaded] = useState(false);
  const [overviewSectionVisibility, setOverviewSectionVisibility] = useState<Record<ProductOverviewSectionKey, boolean>>(DEFAULT_PRODUCT_OVERVIEW_SECTIONS);
  const [deletedOverviewSections, setDeletedOverviewSections] = useState<ProductOverviewSectionKey[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const saved = JSON.parse(window.localStorage.getItem(PRODUCT_OVERVIEW_SECTIONS_DELETED_KEY) || "[]");
      const allowed = new Set(PRODUCT_OVERVIEW_SECTIONS.map(section => section.key));
      return Array.isArray(saved) ? saved.filter((key): key is ProductOverviewSectionKey => allowed.has(key)) : [];
    } catch {
      return [];
    }
  });
  const [singleOverviewColumnsOpen, setSingleOverviewColumnsOpen] = useState(false);
  const [bulkOverviewColumnsOpen, setBulkOverviewColumnsOpen] = useState(false);
  const resolvedOverviewSectionVisibility = useMemo(
    () => {
      const next = { ...DEFAULT_PRODUCT_OVERVIEW_SECTIONS, ...(overviewSectionVisibility || {}) };
      deletedOverviewSections.forEach(section => { next[section] = false; });
      return next;
    },
    [overviewSectionVisibility, deletedOverviewSections],
  );
  useEffect(() => {
    let cancelled = false;
    api.getPreference<ProductOverviewSectionsPreference>(PRODUCT_OVERVIEW_SECTIONS_PREF_KEY)
      .then(({ value }) => {
        if (cancelled || !value) return;
        setOverviewSectionVisibility({ ...DEFAULT_PRODUCT_OVERVIEW_SECTIONS, ...value });
      })
      .catch(err => console.warn("Failed to load product overview section preference", err))
      .finally(() => {
        if (!cancelled) setOverviewPrefsLoaded(true);
      });

    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!overviewPrefsLoaded) return;
    if (overviewPrefsSaveTimer.current) window.clearTimeout(overviewPrefsSaveTimer.current);
    overviewPrefsSaveTimer.current = window.setTimeout(() => {
      api.setPreference<ProductOverviewSectionsPreference>(PRODUCT_OVERVIEW_SECTIONS_PREF_KEY, overviewSectionVisibility)
        .catch(err => console.warn("Failed to save product overview section preference", err));
    }, 350);

    return () => {
      if (overviewPrefsSaveTimer.current) window.clearTimeout(overviewPrefsSaveTimer.current);
    };
  }, [overviewSectionVisibility, overviewPrefsLoaded]);

  const setOverviewSectionVisible = (section: ProductOverviewSectionKey, visible: boolean) => {
    setOverviewSectionVisibility({ ...resolvedOverviewSectionVisibility, [section]: visible });
  };

  const deleteOverviewSection = (section: ProductOverviewSectionKey) => {
    setDeletedOverviewSections(prev => prev.includes(section) ? prev : [...prev, section]);
    setOverviewSectionVisibility(prev => ({ ...DEFAULT_PRODUCT_OVERVIEW_SECTIONS, ...prev, [section]: false }));
  };
  const restoreOverviewSection = (section: ProductOverviewSectionKey) => {
    setDeletedOverviewSections(prev => prev.filter(item => item !== section));
    setOverviewSectionVisibility(prev => ({ ...DEFAULT_PRODUCT_OVERVIEW_SECTIONS, ...prev, [section]: true }));
  };
  const resetOverviewSections = () => {
    setOverviewSectionVisibility(DEFAULT_PRODUCT_OVERVIEW_SECTIONS);
    setDeletedOverviewSections([]);
  };
  const resolvedEditTabVisibility = useMemo(
    () => ({ ...DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY, ...(editTabVisibility || {}) }),
    [editTabVisibility],
  );
  const isEditTabVisible = (mode: ProductEditTabMode) => canViewProductMode(mode) && (isPriceView || (!deletedEditTabs.includes(mode) && resolvedEditTabVisibility[mode] !== false));
  const firstVisibleEditTab = (except?: ProductEditTabMode): ProductEditTabMode =>
    PRODUCT_EDIT_TABS.find(tab => tab.mode !== except && isEditTabVisible(tab.mode))?.mode || "overview";
  const setEditTabVisible = (mode: ProductEditTabMode, visible: boolean) => {
    setEditTabVisibility(prev => ({ ...DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY, ...prev, [mode]: visible }));
    if (!visible && singleEditMode === mode) setSingleEditMode(firstVisibleEditTab(mode));
    if (!visible && bulkPushMode === mode) setBulkPushMode(firstVisibleEditTab(mode) as BulkPushMode);
  };
  const deleteEditTab = (mode: ProductEditTabMode) => {
    if (!isProductsAdmin) {
      triggerToast("Only admins can delete product edit tabs", "error", "Admin access required");
      return;
    }
    const nextDeleted = deletedEditTabs.includes(mode) ? deletedEditTabs : [...deletedEditTabs, mode];
    setDeletedEditTabs(nextDeleted);
    setEditTabVisibility(prev => ({ ...DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY, ...prev, [mode]: false }));
    const fallback = PRODUCT_EDIT_TABS.find(tab => tab.mode !== mode && canViewProductMode(tab.mode) && !nextDeleted.includes(tab.mode) && resolvedEditTabVisibility[tab.mode] !== false)?.mode || "overview";
    if (singleEditMode === mode) setSingleEditMode(fallback);
    if (bulkPushMode === mode) setBulkPushMode(fallback as BulkPushMode);
  };
  const restoreEditTab = (mode: ProductEditTabMode) => {
    setDeletedEditTabs(prev => prev.filter(item => item !== mode));
    setEditTabVisibility(prev => ({ ...DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY, ...prev, [mode]: true }));
  };
  const resetEditTabs = () => {
    setEditTabVisibility(DEFAULT_PRODUCT_EDIT_TAB_VISIBILITY);
    setDeletedEditTabs([]);
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(PRODUCT_EDIT_TAB_VISIBILITY_KEY, JSON.stringify(editTabVisibility));
  }, [editTabVisibility]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(PRODUCT_EDIT_TAB_DELETED_KEY, JSON.stringify(deletedEditTabs));
  }, [deletedEditTabs]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(PRODUCT_OVERVIEW_SECTIONS_DELETED_KEY, JSON.stringify(deletedOverviewSections));
  }, [deletedOverviewSections]);

  const EditTabsButton = ({ open, onToggle }: { open: boolean; onToggle: () => void }) => (
    <div data-products-dropdown="tabs" className="relative">
      <button type="button" onClick={onToggle} title="Show or hide edit tabs" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-2.5 text-[11px] font-bold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:bg-dark-bg3 hover:text-dark-text">
        <SlidersHorizontal size={13} />
        Tabs
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-56 rounded-lg border border-dark-border bg-dark-bg2 p-3 shadow-2xl shadow-black/40">
          <div className="mb-2 flex items-center justify-between gap-3">
            <div className="text-[10px] font-black uppercase tracking-wider text-dark-text3">Show/Hide Tabs</div>
            <button type="button" onClick={resetEditTabs} className="text-[10px] font-bold text-indigo-300 hover:text-indigo-200">Reset</button>
          </div>
          <div className="max-h-64 space-y-3 overflow-y-auto pr-1 custom-scrollbar">
            <div className="space-y-1.5">
              {PRODUCT_EDIT_TABS.filter(tab => !HIDDEN_PRODUCT_MODAL_MODES.has(tab.mode) && !deletedEditTabs.includes(tab.mode)).map(tab => {
                const visible = resolvedEditTabVisibility[tab.mode] !== false;
                return (
                  <div key={tab.mode} className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-[11px] font-semibold text-dark-text2 hover:bg-dark-bg3">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input type="checkbox" checked={visible} onChange={event => setEditTabVisible(tab.mode, event.target.checked)} className="rounded border-dark-border bg-dark-bg3 text-indigo-500 focus:ring-0 focus:ring-offset-0" />
                      <span className="truncate">{tab.label}</span>
                    </label>
                    {isProductsAdmin && (
                      <button type="button" onClick={() => deleteEditTab(tab.mode)} className="shrink-0 rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[10px] font-bold text-red-300 transition-colors hover:bg-red-500/20">
                        Delete
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {deletedEditTabs.some(mode => !HIDDEN_PRODUCT_MODAL_MODES.has(mode)) && (
              <div className="border-t border-dark-border pt-2">
                <div className="mb-1.5 text-[9px] font-black uppercase tracking-wider text-dark-text3">Deleted Tabs</div>
                <div className="space-y-1.5">
                  {PRODUCT_EDIT_TABS.filter(tab => !HIDDEN_PRODUCT_MODAL_MODES.has(tab.mode) && deletedEditTabs.includes(tab.mode)).map(tab => (
                    <div key={tab.mode} className="flex items-center justify-between gap-2 rounded-md bg-dark-bg3/50 px-1.5 py-1 text-[11px] font-semibold text-dark-text2">
                      <span className="min-w-0 truncate">{tab.label}</span>
                      <button type="button" onClick={() => restoreEditTab(tab.mode)} className="shrink-0 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300 transition-colors hover:bg-emerald-500/20">
                        Restore
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  const OverviewColumnsButton = ({ open, onToggle }: { open: boolean; onToggle: () => void }) => (
    <div data-products-dropdown="columns" className="relative">
      <button
        type="button"
        onClick={onToggle}
        title="Show or hide overview sections"
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-2.5 text-[11px] font-bold text-dark-text2 transition-colors hover:border-indigo-500/40 hover:bg-dark-bg3 hover:text-dark-text"
      >
        <SlidersHorizontal size={13} />
        Columns
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-60 rounded-lg border border-dark-border bg-dark-bg2 p-3 shadow-2xl shadow-black/40">
          <div className="mb-2 flex items-center justify-between gap-3">
            <div className="text-[10px] font-black uppercase tracking-wider text-dark-text3">Show/Hide Sections</div>
            <button
              type="button"
              onClick={resetOverviewSections}
              className="text-[10px] font-bold text-indigo-300 hover:text-indigo-200"
            >
              Reset
            </button>
          </div>
          <div className="max-h-72 space-y-3 overflow-y-auto pr-1 custom-scrollbar">
            <div className="space-y-1.5">
              {PRODUCT_OVERVIEW_SECTIONS.filter(section => !deletedOverviewSections.includes(section.key)).map(section => {
                const visible = overviewSectionVisibility[section.key] !== false;
                return (
                  <div key={section.key} className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-[11px] font-semibold text-dark-text2 hover:bg-dark-bg3">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={visible}
                        onChange={event => setOverviewSectionVisible(section.key, event.target.checked)}
                        className="h-3.5 w-3.5 rounded border-dark-border bg-dark-bg text-indigo-600 focus:ring-0 focus:ring-offset-0"
                      />
                      <span className="truncate">{section.label}</span>
                    </label>
                    <button type="button" onClick={() => deleteOverviewSection(section.key)} className="shrink-0 rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[10px] font-bold text-red-300 transition-colors hover:bg-red-500/20">
                      Delete
                    </button>
                  </div>
                );
              })}
            </div>
            {deletedOverviewSections.length > 0 && (
              <div className="border-t border-dark-border pt-2">
                <div className="mb-1.5 text-[9px] font-black uppercase tracking-wider text-dark-text3">Deleted Sections</div>
                <div className="space-y-1.5">
                  {PRODUCT_OVERVIEW_SECTIONS.filter(section => deletedOverviewSections.includes(section.key)).map(section => (
                    <div key={section.key} className="flex items-center justify-between gap-2 rounded-md bg-dark-bg3/50 px-1.5 py-1 text-[11px] font-semibold text-dark-text2">
                      <span className="min-w-0 truncate">{section.label}</span>
                      <button type="button" onClick={() => restoreOverviewSection(section.key)} className="shrink-0 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300 transition-colors hover:bg-emerald-500/20">
                        Restore
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  const openAssignTaskForProduct = (product: Product, source: "gmc" | "product" = "product") => {
    if (!canFeature("work_actions")) return;
    setAssignTaskSource(source);
    setAssignTaskProduct(product);
  };

  // -- Internal tags state & hooks -----------------------
  const [internalTags, setInternalTags] = useState<string[]>([]);
  const [allInternalTags, setAllInternalTags] = useState<string[]>([]);
  const [loadingInternalTags, setLoadingInternalTags] = useState(false);
  const [newInternalTagDraft, setNewInternalTagDraft] = useState("");
  const [suggestionIndex, setSuggestionIndex] = useState(-1);
  const [internalTagInputFocused, setInternalTagInputFocused] = useState(false);

  const internalTagSuggestions = useMemo(() => {
    const val = newInternalTagDraft.trim().toLowerCase();
    const availableTags = allInternalTags.filter(
      tag => !internalTags.some(selectedTag => tagKey(selectedTag) === tagKey(tag))
    );
    if (!val) return availableTags.slice(0, 10);
    return availableTags.filter(
      tag => tag.toLowerCase().includes(val) && !internalTags.some(selectedTag => tagKey(selectedTag) === tagKey(tag))
    );
  }, [newInternalTagDraft, allInternalTags, internalTags]);

  const mostUsedInternalTags = useMemo(() => allInternalTags.slice(0, 10), [allInternalTags]);
  const otherInternalTags = useMemo(() => {
    const mostUsedKeys = new Set(mostUsedInternalTags.map(tagKey));
    return internalTags.filter(tag => !mostUsedKeys.has(tagKey(tag)));
  }, [internalTags, mostUsedInternalTags]);

  useEffect(() => {
    setSuggestionIndex(-1);
  }, [newInternalTagDraft]);

  const fetchAllInternalTags = useCallback(async () => {
    if (!canFeature("internal_tags")) return;
    try {
      const res = await api.getAllInternalTags();
      setAllInternalTags(res || []);
    } catch (err) {
      console.warn("Failed to load unique internal tags:", err);
    }
  }, [canFeature]);

  const internalTagsAllowed = canFeature("internal_tags");
  useEffect(() => {
    if (!internalTagsAllowed) return;
    void fetchAllInternalTags();
  }, [internalTagsAllowed]);

  useEffect(() => {
    if (singleEditStyle && canFeature("internal_tags")) {
      const productTags = products.find(product => product.style_number === singleEditStyle)?.internal_tags || [];
      setInternalTags(productTags);
      setLoadingInternalTags(true);
      Promise.all([
        api.getInternalTags(singleEditStyle),
        api.getAllInternalTags()
      ])
        .then(([tags, allTags]) => {
          setInternalTags(tags || []);
          setAllInternalTags(allTags || []);
        })
        .catch(err => console.error("Failed to load internal tags:", err))
        .finally(() => setLoadingInternalTags(false));
    } else {
      setInternalTags([]);
      setNewInternalTagDraft("");
    }
  }, [singleEditStyle, canFeature]);

  const updateProductInternalTags = useCallback((styleNumber: string, updater: (tags: string[]) => string[]) => {
    setProducts(prev => prev.map(product => {
      if (product.style_number !== styleNumber) return product;
      return { ...product, internal_tags: updater(product.internal_tags || []) };
    }));
  }, []);

  const handleAddInternalTag = async (customVal?: string) => {
    if (!canFeature("edit_internal_tags")) return;
    const val = (customVal !== undefined ? customVal : newInternalTagDraft).trim();
    if (!val || !singleEditStyle) return;
    const valKey = tagKey(val);

    if (customVal === undefined) {
      setNewInternalTagDraft("");
    }

    setInternalTags(prev => prev.some(tag => tagKey(tag) === valKey) ? prev : [...prev, val]);
    updateProductInternalTags(singleEditStyle, prev => prev.some(tag => tagKey(tag) === valKey) ? prev : [...prev, val]);
    setAllInternalTags(prev => prev.some(tag => tagKey(tag) === valKey) ? prev : [...prev, val].sort((a, b) => a.localeCompare(b)));

    try {
      const res = await api.addInternalTag(singleEditStyle, val);
      if (!res.success) {
        setInternalTags(prev => prev.filter(t => tagKey(t) !== valKey));
        updateProductInternalTags(singleEditStyle, prev => prev.filter(t => tagKey(t) !== valKey));
        triggerToast("Failed to add internal tag", "error");
      } else {
        void fetchProducts({ preserveScroll: true });
        fetchAllInternalTags();
      }
    } catch (err) {
      setInternalTags(prev => prev.filter(t => tagKey(t) !== valKey));
      updateProductInternalTags(singleEditStyle, prev => prev.filter(t => tagKey(t) !== valKey));
      console.error("Failed to add internal tag:", err);
      triggerToast("Error adding tag", "error");
    }
  };

  const handleDeleteInternalTag = async (tag: string) => {
    if (!canFeature("edit_internal_tags")) return;
    if (!singleEditStyle) return;
    const tagKeyValue = tagKey(tag);

    setInternalTags(prev => prev.filter(t => tagKey(t) !== tagKeyValue));
    updateProductInternalTags(singleEditStyle, prev => prev.filter(t => tagKey(t) !== tagKeyValue));

    try {
      const res = await api.deleteInternalTag(singleEditStyle, tag);
      if (!res.success) {
        setInternalTags(prev => prev.some(t => tagKey(t) === tagKeyValue) ? prev : [...prev, tag]);
        updateProductInternalTags(singleEditStyle, prev => prev.some(t => tagKey(t) === tagKeyValue) ? prev : [...prev, tag]);
        triggerToast("Failed to delete internal tag", "error");
      } else {
        void fetchProducts({ preserveScroll: true });
        fetchAllInternalTags();
      }
    } catch (err) {
      setInternalTags(prev => prev.some(t => tagKey(t) === tagKeyValue) ? prev : [...prev, tag]);
      updateProductInternalTags(singleEditStyle, prev => prev.some(t => tagKey(t) === tagKeyValue) ? prev : [...prev, tag]);
      console.error("Failed to delete internal tag:", err);
      triggerToast("Error deleting tag", "error");
    }
  };

  const handleToggleInternalTag = async (tag: string) => {
    if (internalTags.some(selectedTag => tagKey(selectedTag) === tagKey(tag))) {
      await handleDeleteInternalTag(tag);
    } else {
      await handleAddInternalTag(tag);
    }
  };

  const buildProductTaskDescription = (product: Product): string => {
    const lines = [
      `Create a product task for style ${product.style_number}.`,
      product.vendor ? `Vendor: ${product.vendor}` : "",
      product.tdo_price != null ? `Retail price: ${product.tdo_price}` : "",
      product.current_target_tags ? `Current tags: ${product.current_target_tags}` : "",
    ].filter(Boolean);
    return lines.join("\n");
  };

  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerToast = (message: string, type: "success" | "error" | "info" | "warning" = "success", title?: string) => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    const nextMessage = withPushFailureRetryHint(message, type, title);
    setToast({ message: nextMessage, type, title });
    const isDetailed = nextMessage.includes("\n") || type === "error" || type === "warning";
    const duration = isDetailed ? 20000 : 7000;
    toastTimeoutRef.current = setTimeout(() => {
      setToast(current => current?.message === nextMessage ? null : current);
    }, duration);
  };

  /* Whether the default vendor has been decided. Declared here because the
     deep link below settles it early — see the note there. */
  const hasSetDefaultVendor = useRef(false);

  const [lastLoaded, setLastLoaded] = useState<Date | null>(null);

  // -- All-tab specific state -------------
  const [productColumnColors, setProductColumnColors] = useState<Record<string, ColumnColors>>({});
  const [colorEditor, setColorEditor] = useState<{ column: string; label: string; values: string[] } | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [productNotes, setProductNotes] = useState<Record<string, string>>({});
  const [editingNoteStyle, setEditingNoteStyle] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingNoteStyle, setSavingNoteStyle] = useState<string | null>(null);
  const [sheetNote, setSheetNote] = useState<SheetNotePayload | null>(null);
  const [sheetNoteLoading, setSheetNoteLoading] = useState(false);
  const [sheetNoteError, setSheetNoteError] = useState("");
  const [sheetNoteSaving, setSheetNoteSaving] = useState<string | null>(null);
  const [sheetNoteAutoSync, setSheetNoteAutoSync] = useState(true);
  const [sheetNoteColumnModalOpen, setSheetNoteColumnModalOpen] = useState(false);
  const [sheetNoteColumnDraft, setSheetNoteColumnDraft] = useState("");
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const masterShared = useMasterShared();
  // Master Template > Customize > Pop-up tabs, for the tabs this page's own pop-up shares with the Master's.
  const linkedLook = useLinkedMasterLook();
  const masterPopupTab = (mode: string) => {
    const id = ({ tags: "shopify-tagging", access: "products-access", analytics: "connected-analytics", work: "reachouts" } as Record<string, string>)[mode];
    const index = id ? (linkedLook?.popupTabs?.findIndex(item => item.id === id) ?? -1) : -1;
    return index < 0 ? null : { index, hidden: linkedLook!.popupTabs![index].hidden, inOverview: linkedLook!.popupTabs![index].place === "overview" };
  };
  const [allPageSize, setAllPageSize] = useMasterLinkedState<number>("products.allPageSize", 50, { master: masterTemplate });
  const pageSize = isPagedProductTab ? allPageSize : PAGE_SIZE;
  const [searchInput, setSearchInput] = useUserPreferenceState(masterTemplate ? "master-template-1.searchInput" : "products.searchInput", "");
  const [search, setSearch] = useUserPreferenceState(masterTemplate ? "master-template-1.search" : "products.search", "");
  const [vendorFilter, setVendorFilter] = useUserPreferenceState(masterTemplate ? "master-template-1.vendor" : "products.vendor", masterTemplate ? DEFAULT_VENDOR : "all");
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false);
  const [pinnedVendors, setPinnedVendors] = useUserPreferenceState<string[]>("products.pinnedVendors", []);

  useEffect(() => {
    if (!auth?.user) return;
    let cancelled = false;
    api.getPreference<string[]>("products.pinnedVendors")
      .then(res => {
        if (!cancelled && Array.isArray(res.value)) {
          setPinnedVendors(res.value);
        }
      })
      .catch(() => { });
    return () => { cancelled = true; };
  }, [auth?.user, setPinnedVendors]);

  const [approvalFilter, setApprovalFilter] = useUserPreferenceState<ApprovalFilter>("products.approval", "all");
  const [gmcCountry, setGmcCountry] = useUserPreferenceState<string>("products.gmcCountry", "US");
  const [inventoryFilter, setInventoryFilter] = useUserPreferenceState<InventoryFilter>("products.inventory", "all");
  const [numericRanges, setNumericRanges] = useState<Partial<Record<ProductRangeKey, ProductRange>>>({});
  const [rangeEditor, setRangeEditor] = useState<{ column: ProductRangeKey; anchor: { left: number; bottom: number } } | null>(null);
  const closeRangeEditor = useCallback(() => setRangeEditor(null), []);
  const [channelStatusFilter, setChannelStatusFilter] = useUserPreferenceState<ChannelStatusFilter>("products.channelStatus", "all");
  const [listingIssueFilter, setListingIssueFilter] = useUserPreferenceState<ListingIssueFilterValue>("products.listingIssue", "all");
  useEffect(() => {
    if (!LISTING_ISSUE_OPTIONS.some(option => option.value === listingIssueFilter)) setListingIssueFilter("all");
  }, [listingIssueFilter, setListingIssueFilter]);
  const [listingIssueCounts, setListingIssueCounts] = useState<ListingIssueCounts>();
  const [listingIssueCountsLoading, setListingIssueCountsLoading] = useState(false);
  const [listingIssueCountsError, setListingIssueCountsError] = useState<string | null>(null);
  const [dateFrom, setDateFrom] = useUserPreferenceState("products.dateFrom", "");
  const [dateTo, setDateTo] = useUserPreferenceState("products.dateTo", "");
  const [datePreset, setDatePreset] = useUserPreferenceState<null | "24h" | "7d" | "30d" | "60d" | "90d" | "mtd" | "ytd" | "custom">("products.datePreset", null);
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
  const [deletedTagOptions, setDeletedTagOptions] = useState<string[]>([]);
  const [includeTags, setIncludeTags] = useUserPreferenceState<string[]>("products.tags", []);
  const [tagPrefixFilter, setTagPrefixFilter] = useUserPreferenceState<TagPrefixFilter | null>("products.tagPrefix", null);

  useEffect(() => {
    if (includeTags.some(shouldHideBulkTagOption)) {
      setIncludeTags(prev => prev.filter(tag => !shouldHideBulkTagOption(tag)));
    }
  }, [includeTags, setIncludeTags]);
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [tagAddOpen, setTagAddOpen] = useState(false);
  const [tagFilterDraft, setTagFilterDraft] = useState("");
  const [tagMenuSearch, setTagMenuSearch] = useState("");
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [columnStyles, setColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("products.columnStyles", {});
  const updateColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  const [columnTagPresetOpen, setColumnTagPresetOpen] = useState(false);
  const [columnPresetView, setColumnPresetView] = useState<ColumnPresetView>("all");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportVendor, setExportVendor] = useState("all");
  const visibleVendors = useMemo(() => {
    const filtered = vendors.filter(v => !HIDDEN_VENDOR_FILTERS.has(v.vendor.trim().toLowerCase()));
    const newYorkCount = vendors.reduce((total, v) => (
      NEW_YORK_VENDOR_NAMES.has(v.vendor.trim().toLowerCase()) ? total + Number(v.count || 0) : total
    ), 0);
    const options = newYorkCount > 0
      ? [{ vendor: NEW_YORK_VENDOR_FILTER, count: newYorkCount, label: "New York Vendor" }, ...filtered]
      : filtered;
    const pinned = new Set(pinnedVendors);
    return [...options].sort((a, b) => {
      const ap = pinned.has(a.vendor) ? 0 : 1;
      const bp = pinned.has(b.vendor) ? 0 : 1;
      if (ap !== bp) return ap - bp;
      return String("label" in a ? a.label : a.vendor).localeCompare(String("label" in b ? b.label : b.vendor));
    });
  }, [vendors, pinnedVendors]);

  const selectedVendorLabel = useMemo(() => {
    if (vendorFilter === "all") return "All Vendors";
    const selected = visibleVendors.find(v => v.vendor === vendorFilter);
    return selected ? `${String("label" in selected ? selected.label : selected.vendor)} (${selected.count})` : vendorFilter;
  }, [vendorFilter, visibleVendors]);
  // The selected vendor leads the menu, so it is visible without scrolling the list.
  const selectedVendorOption = useMemo(
    () => (vendorFilter === "all" ? null : visibleVendors.find(v => v.vendor === vendorFilter) ?? null),
    [visibleVendors, vendorFilter],
  );
  const pinnedVendorOptions = useMemo(
    () => visibleVendors.filter(v => pinnedVendors.includes(v.vendor) && v.vendor !== selectedVendorOption?.vendor),
    [visibleVendors, pinnedVendors, selectedVendorOption],
  );
  const unpinnedVendorOptions = useMemo(
    () => visibleVendors.filter(v => !pinnedVendors.includes(v.vendor) && v.vendor !== selectedVendorOption?.vendor),
    [visibleVendors, pinnedVendors, selectedVendorOption],
  );

  const togglePinnedVendor = useCallback((vendor: string) => {
    setPinnedVendors(prev => {
      const next = prev.includes(vendor) ? prev.filter(v => v !== vendor) : [...prev, vendor];
      api.setPreference("products.pinnedVendors", next).catch(() => { });
      return next;
    });
  }, [setPinnedVendors]);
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
  const [deletedColumns, setDeletedColumns] = useState<ProductColumnKey[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("products.deletedColumns") || "[]");
      const allowed = new Set(DEFAULT_PRODUCT_COLUMN_ORDER);
      return Array.isArray(saved) ? saved.filter((key): key is ProductColumnKey => allowed.has(key)) : [];
    } catch {
      return [];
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
  const [draggedColumn, setDraggedColumn] = useState<string | null>(null);
  const [columnPrefsLoaded, setColumnPrefsLoaded] = useState(false);
  const prevVisibleColumnsRef = useRef<Record<ProductColumnKey, boolean> | null>(null);
  const prevColumnOrderRef = useRef<ProductColumnKey[] | null>(null);
  const columnPrefsSaveTimer = useRef<number | null>(null);
  const productTableRef = useRef<HTMLTableElement | null>(null);
  const productTableScrollRef = useRef<HTMLDivElement | null>(null);
  const productTableScrollPosRef = useRef({ top: 0, left: 0 });
  const [metricWindow, setMetricWindow] = useUserPreferenceState<MetricWindow>("products.metricWindow", "30d");
  // The calendar's 30d/60d/90d preset is the only window control on screen, so it also drives the
  // Sold / Retail Sold / Views / Returns window. Without this, each user's metricWindow stayed at
  // whatever they last picked before the old window buttons were removed, and two people on "90d"
  // saw different Sold numbers. Presets with no matching window (24h, 7d, MTD, YTD, custom) keep the last one.
  // These presets do not filter the list by created date, so clear any range saved by the old behaviour.
  useEffect(() => {
    // The Products dropdown only offers 30d/60d/90d/12m (the windows data.db stores). A preset saved
    // before that (24h, 7d, MTD, YTD) has no option any more, so fall back to 12m.
    if (datePreset === "24h" || datePreset === "7d" || datePreset === "mtd" || datePreset === "ytd") {
      clearDateFilter();
      return;
    }
    // "All" (no preset — also the default and what "Clear all" resets to) shows the longest window
    // the sales sync stores: 12 months.
    if (datePreset === null) {
      if (metricWindow !== "12m") setMetricWindow("12m");
    } else if (datePreset === "30d" || datePreset === "60d" || datePreset === "90d") {
      if (metricWindow !== datePreset) setMetricWindow(datePreset);
      if (dateFrom) setDateFrom("");
      if (dateTo) setDateTo("");
    }
  }, [datePreset, metricWindow, setMetricWindow, dateFrom, dateTo, setDateFrom, setDateTo]);
  const productFeedAuditColumns = useProductFeedAuditColumns();

  const [enlargedImg, setEnlargedImg] = useState<string | null>(null);
  const [hoverPreview, setHoverPreview] = useState<{ url: string; style: string; left: number; top: number } | null>(null);

  function captureProductTableScroll() {
    const scroller = productTableScrollRef.current;
    if (!scroller) return productTableScrollPosRef.current;
    const position = { top: scroller.scrollTop, left: scroller.scrollLeft };
    productTableScrollPosRef.current = position;
    return position;
  }

  function restoreProductTableScroll(position = productTableScrollPosRef.current) {
    const apply = () => {
      const scroller = productTableScrollRef.current;
      if (!scroller) return;
      scroller.scrollTop = position.top;
      scroller.scrollLeft = position.left;
    };
    requestAnimationFrame(() => {
      apply();
      requestAnimationFrame(apply);
    });
  }

  useEffect(() => {
    if (!hoverPreview) return;
    const closePreview = () => setHoverPreview(null);
    window.addEventListener("scroll", closePreview, true);
    window.addEventListener("blur", closePreview);
    return () => {
      window.removeEventListener("scroll", closePreview, true);
      window.removeEventListener("blur", closePreview);
    };
  }, [hoverPreview]);
  const [inventoryKpiProduct, setInventoryKpiProduct] = useState<Product | null>(null);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsLoaded, setProductsLoaded] = useState(false);
  const listingChecks = useListingChecks(products.map(product => product.style_number), tab === "issues" && canViewIssues && productsLoaded && !productsLoading, `${auth.user?.id}:${productReadScope}`);
  const [liveInventoryLoading, setLiveInventoryLoading] = useState(false);
  const [liveGoogleLabelLoading, setLiveGoogleLabelLoading] = useState(false);
  const [showPushHistory, setShowPushHistory] = useState(false);
  const [pushHistoryLoading, setPushHistoryLoading] = useState(false);
  const [pushHistory, setPushHistory] = useState<ShopifyPushHistoryResponse | null>(null);
  const [pushHistoryError, setPushHistoryError] = useState("");
  const [pushHistoryFilter, setPushHistoryFilter] = useState<"all" | "done" | "failed" | "pending">("all");
  const [pushHistoryDate, setPushHistoryDate] = useState<string>(() => todayForPushHistory());
  const [pushHistoryAccountFilter, setPushHistoryAccountFilter] = useState("all");
  const [pushHistoryAccounts, setPushHistoryAccounts] = useState<string[]>([]);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [singleReturnLoading, setSingleReturnLoading] = useState(false);
  const [singleReturnError, setSingleReturnError] = useState("");
  const [singleReturnGroup, setSingleReturnGroup] = useState<ProductReturnGroup | null>(null);
  const [singleReturnSort, setSingleReturnSort] = useState<{ key: "date" | "size" | "qty"; dir: "asc" | "desc" } | null>(null);
  const [bulkReturnLoading, setBulkReturnLoading] = useState(false);
  const [bulkReturnError, setBulkReturnError] = useState("");
  const [bulkReturnGroups, setBulkReturnGroups] = useState<Record<string, ProductReturnGroup>>({});
  const [bulkReturnSort, setBulkReturnSort] = useState<{ key: "date" | "size" | "qty"; dir: "asc" | "desc" } | null>(null);
  const [sortKey, setSortKey] = useUserPreferenceState("products.sortKey", "date_created");
  const [sortDir, setSortDir] = useUserPreferenceState<"asc" | "desc">("products.sortDir", "desc");
  const [pricePlannerProduct, setPricePlannerProduct] = useState<Product | null>(null);
  const [plannedPrices, setPlannedPrices] = useState<Record<PushStore, string>>({
    tdo: "",
    wdo: "",
    kos: "",
    im: "",
    faire: "",
    faire_im: "",
  });
  const [plannerExactPrices, setPlannerExactPrices] = useState<Record<PushStore, number | null>>({
    tdo: null,
    wdo: null,
    kos: null,
    im: null,
    faire: null,
    faire_im: null,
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
  const [pushQueueTab, setPushQueueTab] = useState<"all" | "queued" | "pushed" | "failed">("all");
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
  const [clearSelectedGoogleLabelKey, setClearSelectedGoogleLabelKey] = useState<GoogleLabelKey | null>(null);
  const [clearingSelectedGoogleLabels, setClearingSelectedGoogleLabels] = useState(false);
  const [selectedBulkStyles, setSelectedBulkStyles] = useState<Record<string, boolean>>({});
  const [selectedBulkProductMap, setSelectedBulkProductMap] = useState<Record<string, Product>>({});
  const [bulkSelectionMenuOpen, setBulkSelectionMenuOpen] = useState(false);
  const [bulkSelectionMenuPosition, setBulkSelectionMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const [selectingAllFilteredProducts, setSelectingAllFilteredProducts] = useState(false);
  const [showBulkPushModal, setShowBulkPushModal] = useState(false);
  const [bulkPushMode, setBulkPushMode] = useState<BulkPushMode>("overview");
  const [bulkTagPushTarget, setBulkTagPushTarget] = useState<BulkTagPushTarget>("tags");
  const singleTagTargetDraftsRef = useRef<Record<string, Partial<Record<BulkTagPushTarget, string>>>>({});
  const [bulkGoogleLabelKey, setBulkGoogleLabelKey] = useState<GoogleLabelKey>("custom_label_0");
  const [customLabelPushStores, setCustomLabelPushStores] = useState<Record<string, boolean>>({});
  const [bulkTagStoreSelection, setBulkTagStoreSelection] = useState<BulkTagStoreSelection>("all");
  const [bulkRowTagStoreSelections, setBulkRowTagStoreSelections] = useState<Record<string, BulkTagStoreSelection>>({});
  const [bulkRowRemoveAllTags, setBulkRowRemoveAllTags] = useState<Record<string, boolean>>({});
  const [bulkRowRemoveTagValues, setBulkRowRemoveTagValues] = useState<Record<string, string>>({});
  const [bulkRemoveTagValue, setBulkRemoveTagValue] = useState("");
  const [bulkInternalTagDraft, setBulkInternalTagDraft] = useState("");
  const [bulkInternalTagSuggestionIndex, setBulkInternalTagSuggestionIndex] = useState(-1);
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
  const [bulkVariantTrackerSearch, setBulkVariantTrackerSearch] = useState("");
  const [bulkOverviewSearch, setBulkOverviewSearch] = useState("");
  const [bulkOverviewOpenStyle, setBulkOverviewOpenStyle] = useState<string | null>(null);
  const [bulkSelectedStyle, setBulkSelectedStyle] = useState<string>("");
  const lastBulkSelectedStyleRef = useRef<string>("");

  useEffect(() => {
    if (showBulkPushModal) {
      fetchAllInternalTags();
    }
  }, [showBulkPushModal, fetchAllInternalTags]);
  const [showBulkWorkPanel, setShowBulkWorkPanel] = useState<boolean>(false);
  const [showSingleWorkPanel, setShowSingleWorkPanel] = useState<boolean>(false);
  const [bulkCuratedTags, setBulkCuratedTags] = useState<BulkCuratedTags>(DEFAULT_BULK_CURATED_TAGS);
  const [bulkTagReadEvidence, setBulkTagReadEvidence] = useState<BulkTagReadEvidence | null>(null);
  const [bulkTagSourceRefresh, setBulkTagSourceRefresh] = useState(0);


  useEffect(() => {
    let cancelled = false;
    const loadCuratedTags = async () => {
      setBulkTagReadEvidence(null);
      try {
        const results = await Promise.allSettled([
          fetchSheetRangeTags("A1:A23"),
          fetchSheetRangeTags("C1:C17"),
          fetchSheetRangeTags("E1:E17"),
          fetchSheetRangeTags("F1:F17"),
          fetchSheetRangeTags("K2:K16", false),
        ]);
        const [top, best, pin, no, collection] = results.map(result => result.status === "fulfilled" ? result.value : []);
        const next: BulkCuratedTags = { top, best, pin, no, collection };
        if (!cancelled) {
          setBulkTagReadEvidence({ checkedAt: new Date().toISOString(), groups: results.map((result, index) => ({
            range: ["A1:A23", "C1:C17", "E1:E17", "F1:F17", "K2:K16"][index],
            received: result.status === "fulfilled",
            count: result.status === "fulfilled" ? result.value.length : 0,
            fallback: index < 4 && (result.status === "rejected" || !result.value.length),
          })) });
          setBulkCuratedTags({
            best: next.best.length ? next.best : FALLBACK_BULK_BEST_TAGS,
            top: next.top.length ? next.top : FALLBACK_BULK_TOP_TAGS,
            pin: next.pin.length ? next.pin : FALLBACK_BULK_PIN_TAGS,
            no: next.no.length ? next.no : FALLBACK_BULK_NO_TAGS,
            collection: next.collection,
          });
        }
      } catch (error) {
        console.error("Failed to load curated bulk tags from Google Sheet", error);
      }
    };
    void loadCuratedTags();
    return () => { cancelled = true; };
  }, [bulkTagSourceRefresh]);

  const [masterProductLabels, setMasterProductLabels] = useState<string[]>([]);
  const [masterProductLabelDraft, setMasterProductLabelDraft] = useState("");

  useEffect(() => {
    let cancelled = false;
    api.getMasterProductLabels()
      .then(labels => { if (!cancelled) setMasterProductLabels(Array.isArray(labels) ? labels : []); })
      .catch(error => console.error("Failed to load Master Product Name labels", error));
    return () => { cancelled = true; };
  }, []);

  async function addMasterProductLabel() {
    const label = masterProductLabelDraft.trim();
    if (!label) return;
    const key = tagKey(label);
    setMasterProductLabelDraft("");
    if (masterProductLabels.some(item => tagKey(item) === key)) return;
    setMasterProductLabels(prev => [...prev, label].sort((a, b) => a.localeCompare(b)));
    try {
      await api.addMasterProductLabel(label);
    } catch (e) {
      console.error("Failed to add Master Product Name label", e);
      setMasterProductLabels(prev => prev.filter(item => tagKey(item) !== key));
      triggerToast(e instanceof Error && e.message ? e.message : "Failed to add Master Product Name label", "error", "Failed to add Master Product Name label");
    }
  }

  async function removeMasterProductLabel(label: string) {
    if (!isProductsAdmin) {
      triggerToast("Only admins can delete Master Product Name labels", "error", "Admin access required");
      return;
    }
    const key = tagKey(label);
    setMasterProductLabels(prev => prev.filter(item => tagKey(item) !== key));
    if (tagKey(bulkPushValue) === key) setBulkPushValue("");
    try {
      await api.deleteMasterProductLabel(label);
    } catch (e) {
      console.error("Failed to delete Master Product Name label", e);
      setMasterProductLabels(prev => prev.some(item => tagKey(item) === key) ? prev : [...prev, label].sort((a, b) => a.localeCompare(b)));
      triggerToast(e instanceof Error && e.message ? e.message : "Failed to delete Master Product Name label", "error", "Failed to delete Master Product Name label");
    }
  }

  const hasAnyBulkPushViewPermission = () => {
    return PRODUCT_EDIT_TABS.some(item => isEditTabVisible(item.mode));
  };

  const bulkAccessTabLabels: Record<string, string> = {
    details: "Overview",
    tags: "All Tags",
    googleLabel: "Google Label",
    status: "Status",
    price: "Price",
    publishChannels: "Publish Channels",
    work: "Work",
    notes: "Notes",
    sheetNote: "Sheet Note",
  };

  const productOverviewAccessItems = (): ProductOverviewAccessItem[] => [
    {
      key: "details",
      label: "Product Details",
      canView: auth.canSubEditDetails("products"),
      canEdit: auth.canEdit("products"),
    },
    {
      key: "tags",
      label: "All Tags",
      canView: auth.canSubEditPushViewTags("products"),
      canEdit: auth.canSubEditPushEditTags("products"),
    },
    {
      key: "googleLabel",
      label: "Google Label",
      canView: auth.canSubEditPushViewGoogleLabel("products"),
      canEdit: auth.canSubEditPushEditGoogleLabel("products"),
    },
    {
      key: "status",
      label: "Status",
      canView: auth.canSubEditPushViewStatus("products"),
      canEdit: auth.canSubEditPushEditStatus("products"),
    },
    {
      key: "publishChannels",
      label: "Publish Channels",
      canView: auth.canSubEditPushViewPublishChannels("products"),
      canEdit: auth.canSubEditPushEditPublishChannels("products"),
    },
    {
      key: "notes",
      label: "Notes",
      canView: auth.canSubEditPushViewNotes("products") || auth.canSubEditNotes("products"),
      canEdit: canEditProductNotes,
    },
    {
      key: "work",
      label: "Work",
      canView: canFeature("work"),
      canEdit: canFeature("work_actions"),
    },
    {
      key: "analytics",
      label: "Analytics",
      canView: auth.canSubEditDetails("products") || auth.canSubEditGraphs("products"),
      canEdit: auth.canSubEditGraphs("products"),
    },
    {
      key: "access",
      label: "Access Management",
      canView: auth.canEdit("products"),
      canEdit: auth.user?.role === "admin",
    },
  ];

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
    if (!isProductsAdmin) return;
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
  }, [isProductsAdmin]);

  useEffect(() => {
    if (showBulkPushModal || singleEditStyle) loadBulkAccessUsers();
  }, [showBulkPushModal, singleEditStyle, loadBulkAccessUsers]);

  useEffect(() => {
    if (singleEditStyle) {
      setShowSingleWorkPanel(false);
    }
  }, [singleEditStyle]);

  const selectedBulkAccessIds = Object.entries(bulkAccessSelectedUsers)
    .filter(([, selected]) => selected)
    .map(([id]) => Number(id));

  const activeBulkAccessMode = singleEditStyle ? singleEditMode : bulkPushMode;
  const currentBulkAccessKey =
    activeBulkAccessMode === "overview"
      ? "details"
      : activeBulkAccessMode === "access" || activeBulkAccessMode === "analytics" || activeBulkAccessMode === "variantTracker" || activeBulkAccessMode === "taskTracker"
        ? ""
        : activeBulkAccessMode;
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
    const firstMode = PRODUCT_EDIT_TABS.find(item => isEditTabVisible(item.mode))?.mode;
    if (!firstMode) return;

    setBulkPushMode(firstMode);
    setBulkTagPushTarget(firstMode === "tags" && !auth.canSubEditPushViewTags("products") && auth.canSubEditPushViewGoogleLabel("products") ? "googleLabel" : "tags");
    setShowBulkPushModal(true);
  };
  const [bulkPushValue, setBulkPushValue] = useState("");
  const [bulkPriceDraft, setBulkPriceDraft] = useState({ retail: "", wholesale: "", cost: "" });
  const [retailPctMod, setRetailPctMod] = useState("10");
  const [retailAddMod, setRetailAddMod] = useState("10");
  const [wholesalePctMod, setWholesalePctMod] = useState("10");
  const [wholesaleAddMod, setWholesaleAddMod] = useState("10");
  const [costPctMod, setCostPctMod] = useState("10");
  const [costAddMod, setCostAddMod] = useState("10");
  const [bulkCustomOpen, setBulkCustomOpen] = useState(false);
  const [bulkCustomDraft, setBulkCustomDraft] = useState("");
  const [bulkInternalTagAction, setBulkInternalTagAction] = useState<"add" | "remove">("add");

  const [bulkTagPickerOpen, setBulkTagPickerOpen] = useState(false);
  const [bulkValuePickerOpen, setBulkValuePickerOpen] = useState(false);
  const [bulkRowValues, setBulkRowValues] = useState<Record<string, string>>({});
  const [bulkRowPriceDrafts, setBulkRowPriceDrafts] = useState<Record<string, { retail?: string; wholesale?: string; cost?: string }>>({});
  const [productCosts, setProductCosts] = useState<Record<string, number | null>>({});
  const [costDrafts, setCostDrafts] = useState<Record<string, string>>({});
  const [savingCostStyle, setSavingCostStyle] = useState<string | null>(null);
  const [savedCostStyles, setSavedCostStyles] = useState<Record<string, boolean>>({});
  const pendingCostSavesRef = useRef<Record<string, number | null>>({});
  const costAutosaveTimerRef = useRef<number | null>(null);
  const costAutosaveRunningRef = useRef(false);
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
    if (productTableScrollRef.current && (productTableScrollPosRef.current.top > 0 || productTableScrollPosRef.current.left > 0)) {
      restoreProductTableScroll();
    }
    const focused = focusedProductEditRef.current;
    if (!focused) return;
    const input = productEditInputRefs.current[focused.key];
    if (!input) return;
    if (document.activeElement !== input) input.focus({ preventScroll: true });
    try {
      const len = input.value.length;
      const start = Math.min(focused.start ?? len, len);
      const end = Math.min(focused.end ?? start, len);
      input.setSelectionRange(start, end);
    } catch {
      // Some input types do not support selection ranges.
    }
  }, [rowPriceDrafts, rowCustomLabelDrafts, savedPriceQueue, savedCustomLabelQueue]);


  const savedColumnsJson = useRef<string | null>(null);
  useEffect(() => {
    if (!masterShared.loaded) return;
    let cancelled = false;
    api.getPreference<ProductColumnsPreference>(PRODUCT_COLUMNS_PREF_KEY)
      .then(({ value: personal }) => {
        // A newer Master Template layout replaces a personal one made on an older Master version.
        const masterEntry = masterShared.values["products.columns"];
        const value = masterEntry && personal?.masterVersion !== masterEntry.updated_at ? masterEntry.value as ProductColumnsPreference : personal;
        if (cancelled || !value) return;
        if (value.columnColors) setProductColumnColors(value.columnColors);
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
        if (Array.isArray(value.deletedColumns)) {
          const allowed = new Set(DEFAULT_PRODUCT_COLUMN_ORDER);
          setDeletedColumns(value.deletedColumns.filter((key): key is ProductColumnKey => allowed.has(key)));
        }
      })
      .catch(err => console.warn("Failed to load product column preference", err))
      .finally(() => {
        if (!cancelled) setColumnPrefsLoaded(true);
      });

    return () => { cancelled = true; };
    // Load once, after the Master settings are known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [masterShared.loaded]);

  useEffect(() => {
    // Local storage is an offline cache; the account preference is saved below.
    // A full browser quota must not stop the Products page from rendering.
    try {
      localStorage.setItem("products.visibleColumns", JSON.stringify(visibleColumns));
      localStorage.setItem("products.columnOrder", JSON.stringify(columnOrder));
      localStorage.setItem("products.deletedColumns", JSON.stringify(deletedColumns));
    } catch (error) {
      console.warn("Unable to cache product column preferences locally", error);
    }

    if (!columnPrefsLoaded) return;
    if (columnPrefsSaveTimer.current) window.clearTimeout(columnPrefsSaveTimer.current);
    const layout = { visibleColumns, columnOrder, deletedColumns, columnColors: productColumnColors };
    const json = JSON.stringify(layout);
    // The first pass only records what was loaded; saving it again would publish a new Master version for nothing.
    if (savedColumnsJson.current === null || savedColumnsJson.current === json) { savedColumnsJson.current = json; return; }
    columnPrefsSaveTimer.current = window.setTimeout(() => {
      savedColumnsJson.current = json;
      // Master editors on the Master Template screen change the layout for everyone; anyone else keeps a personal copy.
      const save = masterTemplate && masterShared.canEdit
        ? saveMasterShared("products.columns", layout)
        : api.setPreference<ProductColumnsPreference>(PRODUCT_COLUMNS_PREF_KEY, { ...layout, masterVersion: masterShared.values["products.columns"]?.updated_at ?? null });
      save.catch(err => console.warn("Failed to save product column preference", err));
    }, 350);

    return () => {
      if (columnPrefsSaveTimer.current) window.clearTimeout(columnPrefsSaveTimer.current);
    };
  }, [visibleColumns, columnOrder, deletedColumns, columnPrefsLoaded, productColumnColors]);
  const isColumnVisible = (key: ProductColumnKey) => key === "style" || (!FELYA_ONLY_PRODUCT_COLUMN_KEYS.has(key) || isFerzanAdmin) && !deletedColumns.includes(key) && visibleColumns[key] !== false;
  const [addedTabColumns, setAddedTabColumns] = useUserPreferenceState<Record<string, string[]>>("products.addedTabColumns", {});
  const [existingColumnTarget, setExistingColumnTarget] = useState<string>(tab);
  const [pendingExistingColumn, setPendingExistingColumn] = useState<{ tab: string; key: string } | null>(null);
  const sourceAllColumns = usePanelColumns("products", auth.user?.id, isProductTableTab && canFeature("all"));
  // Master custom filters: the client picks pill columns (Design → Filters); each person picks a value.
  const pickFilterColumns = (ids: string[] = []) => ids.map(id => sourceAllColumns.state.columns.find(column => column.id === id)).filter((column): column is NonNullable<typeof column> => Boolean(column && hasChoices(column.type)));
  const masterFilterConfig = masterShared.values["master.filters"]?.value as MasterFilters | undefined;
  // Dropdowns sit in the filter row; pills are one-click buttons above it.
  const masterFilterColumns = useMemo(() => pickFilterColumns(masterFilterConfig?.products), [masterFilterConfig, sourceAllColumns.state.columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const masterPillColumns = useMemo(() => pickFilterColumns(masterFilterConfig?.pills), [masterFilterConfig, sourceAllColumns.state.columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const hiddenBuiltInFilters = (masterShared.values["master.filters"]?.value as MasterFilters | undefined)?.hidden || [];
  const showFilter = (key: string) => !hiddenBuiltInFilters.includes(key);
  const [customFilterPicks, setCustomFilterPicks] = useUserPreferenceState<Record<string, string>>(masterTemplate ? "master-template-1.customFilters" : "products.customFilters", {});
  const customFilterStyles = useMemo(() => {
    const picks = [...new Map([...masterFilterColumns, ...masterPillColumns].map(column => [column.id, customFilterPicks[column.id]] as const)).entries()].filter(([, value]) => value);
    if (!picks.length) return null;
    return Object.entries(sourceAllColumns.state.values).filter(([, values]) => picks.every(([id, value]) => values?.[id] === value)).map(([style]) => style);
  }, [masterFilterColumns, masterPillColumns, customFilterPicks, sourceAllColumns.state.values]);
  const sourcePriceColumns = usePanelColumns("products.price", auth.user?.id, isProductTableTab && canViewPrice);
  const sourceIssueColumns = usePanelColumns("products.sync", auth.user?.id, isProductTableTab && canViewIssues);
  const sourceLabelColumns = usePanelColumns("products.custom_label", auth.user?.id, isProductTableTab && auth.canSubEditPushViewGoogleLabel("products"));
  const customSources = [
    { tab: "all", label: "All", store: sourceAllColumns },
    { tab: "price", label: "Price", store: sourcePriceColumns },
    { tab: "issues", label: "Issues", store: sourceIssueColumns },
    { tab: "customLabel", label: "Custom Labels", store: sourceLabelColumns },
  ];
  const columnCatalog = [
    ...PRODUCT_COLUMNS.filter(column => (canFeature("all") || PRICE_COLUMN_KEYS.includes(column.key) || ["vendor", "approval", "image", "style", "bulkEdit"].includes(column.key) || GOOGLE_LABEL_COLUMN_KEYS.has(column.key)) && (!FELYA_ONLY_PRODUCT_COLUMN_KEYS.has(column.key) || isFerzanAdmin) && (!PRICE_COLUMN_KEYS.includes(column.key) || ["bulkEdit", "image", "style"].includes(column.key) || canViewPrice) && (!GOOGLE_LABEL_COLUMN_KEYS.has(column.key) && column.key !== "approval" || auth.canSubEditPushViewGoogleLabel("products"))).map(column => ({ key: column.key as string, label: column.key === "status" ? "Product Status" : column.label })),
    ...(canViewIssues ? ISSUE_COLUMNS.filter(column => column.key.includes(":")) : []),
    ...(auth.canSubEditPushViewGoogleLabel("products") ? CUSTOM_LABEL_COLUMNS.filter(column => !PRODUCT_COLUMNS.some(item => item.key === column.key)).map(column => ({ ...column, label: column.key === LABEL_STATUS_COLUMN ? "Google Label Status" : column.label })) : []),
    ...customSources.filter(source => (source.tab === "all" ? canFeature("all") : source.tab === "price" ? canViewPrice : source.tab === "issues" ? canViewIssues : auth.canSubEditPushViewGoogleLabel("products"))).flatMap(source => source.store.state.columns.map(column => ({ key: `linked:${source.tab}:${column.id}`, label: `${column.label} (${source.label})` }))),
  ];
  const addedColumns = (addedTabColumns[tab] || []).filter(key => columnCatalog.some(column => column.key === key));
  const addedDefinitions = columnCatalog.filter(column => addedColumns.includes(column.key));
  const withAddedColumns = <T extends { key: string; label: string }>(columns: T[], targetTab = tab) => [...columns, ...columnCatalog.filter(column => (addedTabColumns[targetTab] || []).includes(column.key) && !columns.some(item => item.key === column.key))].map(column => ({ ...column, locked: column.key === "style" }));
  const linkedColumnValue = (key: string, product: Product): ReactNode => {
    const [, sourceTab, id] = key.split(":");
    return customSources.find(source => source.tab === sourceTab)?.store.state.values[product.style_number]?.[id] ?? "-";
  };
  const ISSUE_BASE_COLUMN_KEYS = new Set<ProductColumnKey>(["bulkEdit", "image", "style", "vendor"]);
  // Approval belongs to the Google Custom Labels workspace.
  const issueColumns = useStyleHubColumns(withAddedColumns(ISSUE_COLUMNS, "issues"), "products.sync.columns");
  const customLabelColumns = useStyleHubColumns(withAddedColumns(CUSTOM_LABEL_COLUMNS, "customLabel"), "products.customLabel.columns");
  const priceColumns = useStyleHubColumns(withAddedColumns(PRICE_COLUMNS.filter(column => !FELYA_ONLY_PRODUCT_COLUMN_KEYS.has(column.key) || isFerzanAdmin), "price"), "products.price.columns");
  useEffect(() => {
    if (!pendingExistingColumn) return;
    const targetManager = pendingExistingColumn.tab === "price" ? priceColumns : pendingExistingColumn.tab === "issues" ? issueColumns : pendingExistingColumn.tab === "customLabel" ? customLabelColumns : null;
    if (targetManager && !targetManager.isVisible(pendingExistingColumn.key)) targetManager.toggle(pendingExistingColumn.key);
    setPendingExistingColumn(null);
  }, [pendingExistingColumn, addedTabColumns]);
  const tabColumns = tab === "issues" ? issueColumns : tab === "customLabel" ? customLabelColumns : null;
  const ISSUE_COLUMN_ORDER = issueColumns.visibleColumns.map(column => column.key);
  const customLabelColumnOrder = customLabelColumns.visibleColumns.map(column => column.key);
  const priceColumnOrder = priceColumns.visibleColumns.map(column => column.key);
  const [productWidths, setProductWidths] = useMasterLinkedState<Record<string, Record<string, number>>>("products.columnWidths", {}, { master: masterTemplate });
  const [productPins, setProductPins] = useMasterLinkedState<string[]>("products.additionalPinnedColumns", [], { master: masterTemplate });
  const [measuredPinWidths, setMeasuredPinWidths] = useState<Record<string, number>>({});
  const [tabProductPins, setTabProductPins] = useUserPreferenceState<Partial<Record<ProdTab, string[]>>>("products.tabPinnedColumns", {});
  const activeProductWidths = productWidths[tab] || {};
  const setProductWidth = (key: string, width: number) => setProductWidths(previous => ({ ...previous, [tab]: { ...previous[tab], [key]: width } }));
  const tableColumnOrder = tab === "issues" ? ISSUE_COLUMN_ORDER : tab === "customLabel" ? customLabelColumnOrder : tab === "price" ? priceColumnOrder : [...columnOrder, ...addedColumns.filter(key => !columnOrder.includes(key as ProductColumnKey))];
  const tableColumnPresetView = tab === "issues" || tab === "customLabel" || tab === "price" || addedColumns.length > 0 ? "all" : columnPresetView;
  const tagFilterActive = tab !== "issues" && (includeTags.length > 0 || Boolean(tagPrefixFilter));
  const isTableColumnVisible = (key: ProductColumnKey) => {
    if (FELYA_ONLY_PRODUCT_COLUMN_KEYS.has(key) && !isFerzanAdmin) return false;
    if (key === "style") return true;
    if (addedColumns.includes(key)) return tab === "price" ? priceColumns.isVisible(key) : tabColumns ? tabColumns.isVisible(key) : visibleColumns[key] !== false;
    if (tab === "price") return PRICE_COLUMN_KEYS.includes(key) && priceColumns.isVisible(key);
    if (tab === "issues") return ISSUE_BASE_COLUMN_KEYS.has(key) && issueColumns.isVisible(key);
    if (tab === "customLabel") return CUSTOM_LABEL_TAB_COLUMN_ORDER.includes(key) && customLabelColumns.isVisible(key);
    if (key === "tags" || key === "approval" || GOOGLE_LABEL_COLUMN_KEYS.has(key)) return false;
    if (columnPresetView === "tag") return TAG_FILTER_COLUMN_KEYS.has(key);
    return isColumnVisible(key);
  };
  const visibleColumnCount = PRODUCT_COLUMNS.filter(col => isColumnVisible(col.key)).length;
  const isSpecialColumnVisible = (key: string) => tab === "issues" && ISSUE_COLUMNS.some(column => column.key === key) ? issueColumns.isVisible(key) : tab === "customLabel" && CUSTOM_LABEL_COLUMNS.some(column => column.key === key) ? customLabelColumns.isVisible(key) : addedColumns.includes(key) && (tab === "price" ? priceColumns.isVisible(key) : tabColumns ? tabColumns.isVisible(key) : visibleColumns[key as ProductColumnKey] !== false);
  const tableVisibleColumnCount = tab === "issues" ? ISSUE_COLUMN_ORDER.length : tab === "customLabel" ? customLabelColumnOrder.length : PRODUCT_COLUMNS.filter(col => isTableColumnVisible(col.key)).length + addedDefinitions.filter(column => !PRODUCT_COLUMNS.some(item => item.key === column.key) && (tab === "price" ? priceColumns.isVisible(column.key) : tabColumns ? tabColumns.isVisible(column.key) : visibleColumns[column.key as ProductColumnKey] !== false)).length;
  const customLabelSkeletonColumns = customLabelColumns.visibleColumns.map(column => ({
    ...column,
    kind: column.key === "image" ? "image" as const : column.key === "style" ? "sku" as const : "text" as const,
  }));
  const issueTableMinWidth = ISSUE_COLUMN_ORDER.reduce((sum, key) => sum + issueColumnWidth(key), 0);
  const issueSkeletonColumns = ISSUE_COLUMN_ORDER.filter(key => key !== "bulkEdit").map(key => {
    const [store, field] = key.split(":");
    if (field) {
      const storeLabel = ISSUE_COMPARE_STORES.find(item => item.key === store)?.label || store.toUpperCase();
      return { key, label: issueColumnLabel(storeLabel, field), kind: "text" as const, width: issueColumnWidth(key) };
    }
    return {
      key,
      label: key === "style" ? "Style #" : key === "image" ? "" : key === "vendor" ? "Vendor" : key === "approval" ? "Approval" : "Status",
      kind: (key === "image" ? "image" : key === "style" ? "sku" : key === "status" || key === "approval" ? "dropdown" : "text") as "image" | "sku" | "dropdown" | "text",
      width: issueColumnWidth(key),
    };
  });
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
      setDeletedColumns([]);
      prevVisibleColumnsRef.current = null;
      prevColumnOrderRef.current = null;
    } else {
      setVisibleColumns(DEFAULT_PRODUCT_COLUMNS);
      setColumnOrder(DEFAULT_PRODUCT_COLUMN_ORDER);
      setDeletedColumns([]);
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
  const deleteColumn = (key: ProductColumnKey) => {
    if (!isProductsAdmin) {
      triggerToast("Only admins can delete dashboard columns", "error", "Admin access required");
      return;
    }
    setDeletedColumns(prev => prev.includes(key) ? prev : [...prev, key]);
    setVisibleColumns(prev => ({ ...prev, [key]: false }));
  };
  const restoreColumn = (key: ProductColumnKey) => {
    setDeletedColumns(prev => prev.filter(item => item !== key));
    setVisibleColumns(prev => ({ ...prev, [key]: true }));
  };
  const applyAnalyticsColumns = () => applyColumnPreset(ANALYTICS_PRESET_COLUMN_KEYS, "analytics");
  const applyListingColumns = () => applyColumnPreset(LISTING_PRESET_COLUMN_KEYS, "listing");
  const columnMenuKeys = (columnPresetView === "analytics"
    ? ANALYTICS_PRESET_COLUMN_KEYS
    : columnPresetView === "listing"
      ? LISTING_PRESET_COLUMN_KEYS
      : columnPresetView === "tag"
        ? Array.from(TAG_FILTER_COLUMN_KEYS)
        : columnOrder.filter(key => !GOOGLE_LABEL_COLUMN_KEYS.has(key)));
  const moveColumn = (from: ProductColumnKey, to: ProductColumnKey) => {
    if (from === to) return;
    setColumnOrder(prev => {
      const order = [...prev, ...addedColumns.filter(key => !prev.includes(key as ProductColumnKey)) as ProductColumnKey[]];
      return moveColumnOrder(order, from, to, ["bulkEdit", "image", "style"]) as ProductColumnKey[];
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
  useEffect(() => {
    if (!graphStyle || graphType !== "sold" || graphLoading || graphData.length === 0) return;
    const field = soldFieldForWindow(graphSoldWindow);
    setProducts(current => current.map(product => {
      if (String(product.style_number) !== String(graphStyle)) return product;
      if (Number((product as any)[field] ?? NaN) === graphSoldTotal) return product;
      return { ...product, [field]: graphSoldTotal } as Product;
    }));
  }, [graphStyle, graphType, graphLoading, graphData, graphSoldTotal, graphSoldWindow]);
  const graphReturnsTotal = useMemo(() => graphExpectedReturnsTotal ?? graphData.reduce((sum, row) => sum + Number(row?.returns || 0), 0), [graphData, graphExpectedReturnsTotal]);
  const graphDateRange = useMemo(() => {
    if (!graphData.length) return "";
    return `${graphData[0]?.date || ""} -> ${graphData[graphData.length - 1]?.date || ""}`;
  }, [graphData]);

  // Tags dropdown state
  const [openTagsDropdownStyle, setOpenTagsDropdownStyle] = useState<string | null>(null);
  const [tagEditorQuery, setTagEditorQuery] = useState("");
  const [tagStorePrompt, setTagStorePrompt] = useState<{
    title: string;
    stores: { key: string; label: string; styleCount: number; totalStyles: number }[];
    selected: Record<string, boolean>;
  } | null>(null);
  const tagStorePromptResolver = useRef<((stores: string[] | null) => void) | null>(null);

  useEffect(() => {
    if (openTagsDropdownStyle) setTagEditorQuery("");
  }, [openTagsDropdownStyle]);

  // Close tags dropdown when clicking outside
  useEffect(() => {
    if (!openTagsDropdownStyle) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest(".tag-store-prompt")) return;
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
    if (!vendorMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".vendor-filter-menu")) setVendorMenuOpen(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [vendorMenuOpen]);

  useEffect(() => {
    if (!columnMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".column-menu") && !target.closest('[role="dialog"][aria-label="Add column"]')) {
        setColumnMenuOpen(false);
        setColumnTagPresetOpen(false);
        setDraggedColumn(null);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [columnMenuOpen]);

  // Edit-section dropdowns (Access, Tabs, overview Columns): a click anywhere except inside
  // the same dropdown closes it, so opening one never leaves another open behind it.
  const editDropdownOpen = bulkAccessDropdownOpen || singleTabsMenuOpen || bulkTabsMenuOpen || singleOverviewColumnsOpen || bulkOverviewColumnsOpen;
  useEffect(() => {
    if (!editDropdownOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const inside = (e.target as HTMLElement).closest("[data-products-dropdown]")?.getAttribute("data-products-dropdown");
      if (inside !== "access") setBulkAccessDropdownOpen(false);
      if (inside !== "tabs") { setSingleTabsMenuOpen(false); setBulkTabsMenuOpen(false); }
      if (inside !== "columns") { setSingleOverviewColumnsOpen(false); setBulkOverviewColumnsOpen(false); }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [editDropdownOpen]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".export-csv-menu")) setExportMenuOpen(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [exportMenuOpen]);

  // -- Debounce search ------------
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  // -- Load overview data (stats, top, high-returns, vendors) --
  const loadOverview = useCallback(async (doSync = false) => {
    if (doSync && !canFeature("sync_products")) return;
    if (!isProductTableTab) { setOverviewLoading(false); return; }
    const readScope = productReadScopeRef.current;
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
      const [statsRes, top, highRet, vendorsRes] = await Promise.all([
        api.getProductStats() as Promise<ProductStats>,
        api.getTopPerformers(5) as Promise<Product[]>,
        api.getHighReturns() as Promise<Product[]>,
        api.getVendors() as Promise<{ vendor: string; count: number }[]>,
      ]);
      if (readScope !== productReadScopeRef.current) return;
      setStats(statsRes);
      setTopPerformers(top);
      setHighReturns(highRet);
      setVendors(vendorsRes);
      if (!hasSetDefaultVendor.current) {
        hasSetDefaultVendor.current = true;
        const defaultVendor = vendorsRes.find(v => v.vendor.toLowerCase() === DEFAULT_VENDOR.toLowerCase());
        if (defaultVendor) setVendorFilter(defaultVendor.vendor);
      }
      setLastLoaded(new Date());
    } catch (e) {
      // Stats and vendor counts are secondary. A failure here must not cover a
      // loaded product table with "Product data unavailable".
      console.warn("Product overview failed", e);
    } finally {
      setOverviewLoading(false);
      setSyncing(false);
    }
  }, [canFeature, tab]);

  // -- Load paginated products for the "All" and "Sync" tabs --
  const serverSortKey = (() => {
    if (["cost", "retail_multiplier", "wholesale_multiplier"].includes(sortKey) && !isFerzanAdmin) return "date_created";
    if (sortKey === "conversionRate") return `conversion_rate_${metricWindow}`;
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
      gmc_country: tab === "customLabel" ? gmcCountry : "all",
    };
    const isIssuesTab = tab === "issues";
    if (search) params.search = search;
    if (vendorFilter !== "all") params.vendor = vendorFilter;
    if (!isIssuesTab && approvalFilter !== "all") params.approval = approvalFilter;
    if (!isIssuesTab && inventoryFilter !== "all") params.inventory = inventoryFilter;
    // The Sync tab lists every style; "Needs attention" narrows it to rows with a channel or inventory problem.
    if (isIssuesTab && channelStatusFilter !== "all") params.channel_status = channelStatusFilter;
    if (isIssuesTab && listingIssueFilter !== "all") params.listing_issue = listingIssueFilter;
    if (isIssuesTab) params.include_listing_issue_counts = "true";
    if (!isIssuesTab) {
      for (const [column, range] of Object.entries(numericRanges)) {
        if (range.min !== "") params[`${column}_min`] = range.min;
        if (range.max !== "") params[`${column}_max`] = range.max;
      }
      if (dateFrom) params.date_from = dateFrom;
      if (dateTo) params.date_to = dateTo;
      if (tagPrefixFilter) params.tag_prefix = tagPrefixFilter;
      else if (includeTags.length) params.tag = includeTags.join(",");
    }

    // Master custom filters work on the shared "products" columns only.
    if (customFilterStyles && !["issues", "price", "customLabel"].includes(tab)) params.styles = customFilterStyles.join(",");
    if (serverSortKey) params.sort = serverSortKey;
    if (serverSortKey === "days_of_inventory") params.inventory_window = metricWindow;
    if (serverSortDir) params.sort_dir = serverSortDir;
    return params;
  }, [search, vendorFilter, approvalFilter, gmcCountry, inventoryFilter, channelStatusFilter, listingIssueFilter, tab, dateFrom, dateTo, includeTags, tagPrefixFilter, serverSortKey, serverSortDir, numericRanges, metricWindow, customFilterStyles]);
  const loadProductNotes = useCallback(async () => {
    if (!isProductTableTab) return;
    const readScope = productReadScopeRef.current;
    try {
      const res = await api.getAllNotes() as Record<string, { note?: string | null }>;
      if (readScope !== productReadScopeRef.current) return;
      const notes: Record<string, string> = {};
      Object.entries(res || {}).forEach(([style, row]) => {
        notes[String(style)] = String(row?.note || "");
      });
      setProductNotes(notes);
    } catch (e) {
      console.warn("Product notes failed to load", e);
    }
  }, [tab, canFeature]);

  const saveProductNote = useCallback(async (styleNumber: string) => {
    if (!canEditProductNotes) return;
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
  }, [canEditProductNotes, noteDrafts, productNotes]);

  const loadProductCosts = useCallback(async () => {
    if (!isFerzanAdmin) return;
    try {
      const res = await api.getProductCosts();
      setProductCosts(res || {});
    } catch (e) {
      console.warn("Product costs failed to load", e);
    }
  }, [isFerzanAdmin]);

  const flushCostAutosaves = useCallback(async () => {
    if (!isFerzanAdmin || costAutosaveRunningRef.current) return;
    costAutosaveRunningRef.current = true;
    try {
      while (Object.keys(pendingCostSavesRef.current).length > 0) {
        const pending = pendingCostSavesRef.current;
        pendingCostSavesRef.current = {};
        const items = Object.entries(pending).map(([style_number, cost]) => ({ style_number, cost }));
        setSavingCostStyle(items.length === 1 ? items[0].style_number : null);
        if (items.length === 1) await api.updateProductCost(items[0]);
        else await api.updateProductCostsBulk(items);
        setProductCosts(prev => {
          const next = { ...prev };
          items.forEach(item => { next[item.style_number] = item.cost; });
          return next;
        });
        setSavedCostStyles(prev => {
          const next = { ...prev };
          items.forEach(item => {
            if (pendingCostSavesRef.current[item.style_number] !== undefined) return;
            if (item.cost === null) delete next[item.style_number];
            else next[item.style_number] = true;
          });
          return next;
        });
      }
    } catch (e: any) {
      setToast({ type: "error", message: e?.message || "Failed to auto-save cost" });
    } finally {
      costAutosaveRunningRef.current = false;
      setSavingCostStyle(null);
      if (Object.keys(pendingCostSavesRef.current).length > 0) {
        costAutosaveTimerRef.current = window.setTimeout(() => void flushCostAutosaves(), 500);
      }
    }
  }, [isFerzanAdmin]);

  const queueCostAutosave = useCallback((styleNumbers: string[], value: string) => {
    if (!isFerzanAdmin || styleNumbers.length === 0) return;
    const trimmed = value.trim();
    const cost = trimmed === "" ? null : Number(trimmed);
    if (cost !== null && !Number.isFinite(cost)) return;
    styleNumbers.forEach(styleNumber => { pendingCostSavesRef.current[styleNumber] = cost; });
    if (costAutosaveTimerRef.current !== null) window.clearTimeout(costAutosaveTimerRef.current);
    costAutosaveTimerRef.current = window.setTimeout(() => void flushCostAutosaves(), 500);
  }, [flushCostAutosaves, isFerzanAdmin]);

  useEffect(() => () => {
    if (costAutosaveTimerRef.current !== null) window.clearTimeout(costAutosaveTimerRef.current);
  }, []);

  useEffect(() => {
    if (isFerzanAdmin) {
      void loadProductCosts();
    }
  }, [isFerzanAdmin, loadProductCosts]);

  const lastProductQueryRef = useRef("");
  const productFetchGen = useRef(0);
  const fetchProducts = useCallback(async (options?: { preserveScroll?: boolean; force?: boolean }) => {
    if (!isProductTableTab) {
      setProductsLoading(false);
      return;
    }
    const params = buildProductParams(page, pageSize);
    const queryKey = `${tab}:${JSON.stringify(params)}`;
    // Same filters already on screen. Permission and menu refreshes rebuild
    // this callback; they must not blank the table and pull the list again.
    if (!options?.force && !options?.preserveScroll && queryKey === lastProductQueryRef.current) {
      return;
    }
    const gen = ++productFetchGen.current;
    setGmcLoading(false);
    setGmcError(null);
    const previousQueryKey = lastProductQueryRef.current;
    lastProductQueryRef.current = queryKey;
    const readScope = productReadScopeRef.current;
    const scrollSnapshot = options?.preserveScroll ? captureProductTableScroll() : null;
    const blockTable = !options?.preserveScroll && previousQueryKey !== queryKey;
    if (blockTable) setProductsLoading(true);
    try {
      const res = await api.getProducts(params) as any;
      if (gen !== productFetchGen.current || readScope !== productReadScopeRef.current) return;
      const nextProducts = res.products || [];
      setProducts(nextProducts);
      setProductsLoaded(true);
      setError(null);
      setTotal(res.total || nextProducts.length || 0);
      if (tab === "issues") {
        setListingIssueCounts(res.listing_issue_counts);
        setListingIssueCountsError(null);
      }
      const productIds: string[] = Array.from(new Set<string>(
        nextProducts
          .map((product: Product) => (product as any).tdo_product_id)
          .filter((id: unknown) => id != null && String(id).trim())
          .map((id: unknown) => String(id).trim())
      ));
      if (productIds.length) {
        setGmcLoading(true);
        api.getTargetedGmcSummary(productIds, params.gmc_country)
          .then((gmcSummary) => {
            if (gen !== productFetchGen.current || readScope !== productReadScopeRef.current) return;
            setProducts(current =>
              current.map(product => mergeGmcSummary(product, gmcSummary))
            );
            setGmcApprovalProduct(current => current ? mergeGmcSummary(current, gmcSummary) : null);
          })
          .catch((err) => {
            if (gen !== productFetchGen.current || readScope !== productReadScopeRef.current) return;
            setGmcError(err instanceof Error ? err.message : "GMC status could not be loaded.");
          })
          .finally(() => {
            if (gen === productFetchGen.current && readScope === productReadScopeRef.current) setGmcLoading(false);
          });
      }
    } catch (e) {
      if (gen !== productFetchGen.current) return;
      lastProductQueryRef.current = "";
      console.error("Fetch failed", e);
      setError(e instanceof Error ? e.message : "Products failed to load");
      return false;
    } finally {
      if (gen !== productFetchGen.current) return;
      setProductsLoading(false);
      if (scrollSnapshot) restoreProductTableScroll(scrollSnapshot);
    }
    return true;
  }, [buildProductParams, page, pageSize, tab, gmcCountry]);

  const refreshListingIssueCounts = useCallback(async () => {
    if (tab !== "issues") return;
    const generation = productFetchGen.current;
    const readScope = productReadScopeRef.current;
    setListingIssueCountsLoading(true);
    setListingIssueCountsError(null);
    try {
      // Refresh on opening so completed background checks immediately appear
      // in the menu. This shares the catalogue's filters and saved-data cache.
      const response = await api.getProducts(buildProductParams(1, 1)) as { listing_issue_counts?: ListingIssueCounts };
      if (generation === productFetchGen.current && readScope === productReadScopeRef.current) setListingIssueCounts(response.listing_issue_counts);
    } catch (error) {
      if (generation === productFetchGen.current && readScope === productReadScopeRef.current) setListingIssueCountsError(error instanceof Error ? error.message : "Counts unavailable");
    } finally {
      setListingIssueCountsLoading(false);
    }
  }, [tab, buildProductParams]);

  const refreshGmcTableRef = useRef(fetchProducts);
  refreshGmcTableRef.current = fetchProducts;
  const watchGmcSync = isProductTableTab && canFeature("gmc_approval");
  useEffect(() => {
    if (!watchGmcSync) return;
    const poller = createGmcSyncPoller({
      readStatus: () => request<GmcSyncStatus>("/products/gmc-sync-status"),
      onStatus: setGmcSyncStatus,
      onSnapshotChange: async () => {
        const refreshed = await refreshGmcTableRef.current({ preserveScroll: true });
        if (refreshed === false) throw new Error("Saved GMC table refresh failed");
      },
      isVisible: () => document.visibilityState !== "hidden",
    });
    const check = () => { void poller.check(); };
    check();
    const timer = window.setInterval(check, 15000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      poller.stop();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [watchGmcSync]);




  const loadPushHistory = useCallback(async (selectedDate?: string) => {
    if (!canFeature("push_history")) return;
    setPushHistoryLoading(true);
    setPushHistoryError("");
    const targetDate = selectedDate || pushHistoryDate || todayForPushHistory();
    try {
      const res = await api.getShopifyPushHistory({ date: targetDate, limit: 150 }) as ShopifyPushHistoryResponse;
      setPushHistory(res);
    } catch (e: any) {
      setPushHistoryError(e?.message || "Failed to load push history");
    } finally {
      setPushHistoryLoading(false);
    }
  }, [pushHistoryDate, canFeature]);

  const loadSingleReturnData = useCallback(async (styleNumber: string) => {
    if (!canFeature("return_details")) return;
    const endDate = todayForPushHistory();
    const startDate = daysAgoForProductsISO(89);
    setSingleReturnLoading(true);
    setSingleReturnError("");
    try {
      const res = await api.returns.byStyle(startDate, endDate);
      const target = styleNumber.trim().toLowerCase();
      const group = (res.by_style || []).find(row => String(row.style || "").trim().toLowerCase() === target) || null;
      setSingleReturnGroup(group);
    } catch (e: any) {
      setSingleReturnGroup(null);
      setSingleReturnError(e?.message || "Failed to load return data");
    } finally {
      setSingleReturnLoading(false);
    }
  }, [buildProductParams, page, tab]);

  useEffect(() => {
    if (!singleEditStyle || singleEditMode !== "return") return;
    setSingleReturnGroup(null);
    setSingleReturnSort(null);
    loadSingleReturnData(singleEditStyle);
  }, [singleEditStyle, singleEditMode, loadSingleReturnData]);

  const singleReturnDetails = useMemo(() => {
    const details = singleReturnGroup?.details || [];
    if (!singleReturnSort) return details;
    return [...details].sort((a, b) => {
      let primary = 0;
      if (singleReturnSort.key === "size") {
        primary = productReturnSizeRank(a.size) - productReturnSizeRank(b.size);
      } else if (singleReturnSort.key === "qty") {
        primary = Number(a.quantity || 0) - Number(b.quantity || 0);
      } else {
        primary = String(a.date || "").localeCompare(String(b.date || ""));
      }
      const directional = singleReturnSort.dir === "asc" ? primary : -primary;
      if (directional !== 0) return directional;
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
  }, [singleReturnGroup, singleReturnSort]);


  const sortReturnDetails = useCallback((details: ProductReturnDetail[], sort: { key: "date" | "size" | "qty"; dir: "asc" | "desc" } | null) => {
    if (!sort) return details;
    return [...details].sort((a, b) => {
      let primary = 0;
      if (sort.key === "size") {
        primary = productReturnSizeRank(a.size) - productReturnSizeRank(b.size);
      } else if (sort.key === "qty") {
        primary = Number(a.quantity || 0) - Number(b.quantity || 0);
      } else {
        primary = String(a.date || "").localeCompare(String(b.date || ""));
      }
      const directional = sort.dir === "asc" ? primary : -primary;
      if (directional !== 0) return directional;
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
  }, []);
  const loadPushHistoryAccounts = useCallback(async () => {
    try {
      const visibilityRows = await api.getVisibility().catch(() => []) as any[];
      const productAccessNames = visibilityRows
        .filter(row => row?.is_active !== false && row?.sections?.products?.can_view === true)
        .map(row => String(row?.name || row?.username || row?.email || "").trim())
        .filter(Boolean);
      setPushHistoryAccounts(Array.from(new Set(productAccessNames)).sort((a, b) => a.localeCompare(b)));
    } catch {
      setPushHistoryAccounts([]);
    }
  }, []);

  const openPushHistory = useCallback(() => {
    if (!canFeature("push_history")) return;
    setVendorMenuOpen(false);
    setShowPushHistory(true);
    const today = todayForPushHistory();
    setPushHistoryDate(today);
    setPushHistoryFilter("all");
    setPushHistoryAccountFilter("all");
    loadPushHistory(today);
  }, [loadPushHistory, canFeature]);

  useEffect(() => {
    if (showPushHistory) loadPushHistoryAccounts();
  }, [showPushHistory, loadPushHistoryAccounts]);
  const handleSyncPushHistorySheet = useCallback(async () => {
    if (!canFeature("sync_push_history")) return;
    setSyncingSheet(true);
    try {
      const res = await api.syncShopifyPushHistoryToSheet({ date: pushHistoryDate });
      triggerToast(res.message, "success", "Google Sheet Synced");
    } catch (e: any) {
      triggerToast(e?.message || "Google Sheet sync failed", "error", "Sheet Sync Error");
    } finally {
      setSyncingSheet(false);
    }
  }, [pushHistoryDate, canFeature]);

  useEffect(() => {
    if (!showPushHistory) return;
    const interval = setInterval(() => {
      loadPushHistory(pushHistoryDate);
      handleSyncPushHistorySheet();
    }, 2 * 60 * 60 * 1000);
    return () => clearInterval(interval);
  }, [showPushHistory, pushHistoryDate, loadPushHistory, handleSyncPushHistorySheet]);

  const refreshLiveInventory = useCallback(async () => {
    if (!canFeature("live_inventory")) return;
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
  }, [buildProductParams, total, canFeature]);

  const refreshLiveGoogleLabels = useCallback(async () => {
    if (!canFeature("live_labels")) return;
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
      const res = await api.refreshLiveGoogleLabels(payload, "tdo") as { updated?: number; failed?: number; blank?: number; not_listed?: number; failure_counts?: { missing_product_id: number; lookup_failed: number }; products?: Array<Record<string, unknown>> };
      const byStyleVendor = new Map((res.products || []).map(item => [
        `${String(item.style_number || "")}::${String(item.vendor || "")}`,
        item,
      ]));
      setProducts(current => current.map(product => {
        const live = byStyleVendor.get(`${product.style_number}::${product.vendor || ""}`) || byStyleVendor.get(`${product.style_number}::`);
        if (!live || live.error || live.source === "not_listed") return product;
        return { ...product, google_shopping_label_0: String(live.label || ""), custom_google_label: String(live.label || "") } as Product;
      }));
      const failureReasons = [
        res.failure_counts?.missing_product_id ? `${res.failure_counts.missing_product_id} missing TDO product mapping${res.failure_counts.missing_product_id === 1 ? "" : "s"}` : "",
        res.failure_counts?.lookup_failed ? `${res.failure_counts.lookup_failed} Shopify lookup failure${res.failure_counts.lookup_failed === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      const failedText = res.failed ? `, ${res.failed} failed${failureReasons.length ? ` (${failureReasons.join(", ")})` : ""}` : "";
      const blankText = res.blank ? `, ${res.blank} blank/not found` : "";
      const notListedText = res.not_listed ? `, ${res.not_listed} not listed in TDO (skipped)` : "";
      triggerToast(`Live google_shopping_label_0 updated for ${res.updated || 0} row${(res.updated || 0) === 1 ? "" : "s"}${blankText}${notListedText}${failedText}`, res.failed || res.blank ? "warning" : "success", "Google Label");
    } catch (e: any) {
      console.error("Live google label fetch failed", e);
      triggerToast(e?.message || "Live google_shopping_label_0 fetch failed", "error", "Google Label");
    } finally {
      setLiveGoogleLabelLoading(false);
    }
  }, [buildProductParams, total, canFeature]);
  const loadOverviewRef = useRef(loadOverview);
  const loadProductNotesRef = useRef(loadProductNotes);
  loadOverviewRef.current = loadOverview;
  loadProductNotesRef.current = loadProductNotes;
  useEffect(() => {
    if (!isProductTableTab) return;
    void loadOverviewRef.current(false);
  }, [tab]);
  useEffect(() => { fetchProducts(); }, [fetchProducts]);
  useEffect(() => {
    if (!isProductTableTab || !productsLoaded) return;
    void loadProductNotesRef.current();
  }, [tab, productsLoaded]);

  // Refresh tags whenever the All Tags menu opens so counts match the current product filters.
  useEffect(() => {
    if (!tagMenuOpen) return;
    let cancelled = false;
    const refreshFilteredTagCounts = async () => {
      try {
        const tagCountParams = buildProductParams(1, Math.max(total, PAGE_SIZE));
        delete tagCountParams.tag;
        delete tagCountParams.tag_prefix;
        const allTags = await api.getTagCounts(tagCountParams) as { tag: string; count: number }[];
        if (cancelled) return;
        setTags(allTags);
      } catch (err) {
        console.warn("Failed to refresh filtered product tags", err);
      }
    };
    refreshFilteredTagCounts();
    return () => { cancelled = true; };
  }, [tagMenuOpen, total, buildProductParams]);

  // Reset to page 1 when filters or the active tab's page size change.
  useEffect(() => { setPage(1); }, [search, vendorFilter, approvalFilter, gmcCountry, inventoryFilter, channelStatusFilter, listingIssueFilter, dateFrom, dateTo, includeTags, tagPrefixFilter, pageSize]);

  // Load SKU data when tab switches
  useEffect(() => {
    if (tab === "sku" && !skuData) {
      (api.getSkuAnalysis() as Promise<SkuAnalysis>).then(setSkuData).catch(console.error);
    }
  }, [tab, skuData]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const displayedProducts = products;

  const selectedBulkProducts = useMemo(
    () => Object.keys(selectedBulkStyles).map(style => selectedBulkProductMap[style]).filter(Boolean),
    [selectedBulkProductMap, selectedBulkStyles],
  );

  const loadBulkReturnData = useCallback(async () => {
    if (!canFeature("return_details")) return;
    const endDate = todayForPushHistory();
    const startDate = daysAgoForProductsISO(89);
    const selectedStyles = new Set(selectedBulkProducts.map(product => product.style_number.trim().toLowerCase()));
    setBulkReturnLoading(true);
    setBulkReturnError("");
    try {
      const res = await api.returns.byStyle(startDate, endDate);
      const groups: Record<string, ProductReturnGroup> = {};
      for (const group of res.by_style || []) {
        const key = String(group.style || "").trim().toLowerCase();
        if (selectedStyles.has(key)) groups[key] = group;
      }
      setBulkReturnGroups(groups);
    } catch (e: any) {
      setBulkReturnGroups({});
      setBulkReturnError(e?.message || "Failed to load return data");
    } finally {
      setBulkReturnLoading(false);
    }
  }, [selectedBulkProducts, canFeature]);

  useEffect(() => {
    if (!showBulkPushModal || bulkPushMode !== "return") return;
    setBulkReturnSort(null);
    loadBulkReturnData();
  }, [showBulkPushModal, bulkPushMode, loadBulkReturnData]);


  const loadSheetNote = useCallback(async () => {
    if (!canViewSheetNote) return;
    setSheetNoteLoading(true);
    setSheetNoteError("");
    try {
      const data = await api.getSheetNote() as SheetNotePayload;
      setSheetNote(data);
    } catch (e: any) {
      setSheetNoteError(e?.message || "Sheet Note failed to load");
    } finally {
      setSheetNoteLoading(false);
    }
  }, [canViewSheetNote]);

  useEffect(() => {
    const sheetNoteOpen = (showBulkPushModal && bulkPushMode === "sheetNote") || (Boolean(singleEditStyle) && singleEditMode === "sheetNote");
    if (!canViewSheetNote || !sheetNoteOpen) return;
    loadSheetNote();
  }, [canViewSheetNote, showBulkPushModal, bulkPushMode, singleEditStyle, singleEditMode, loadSheetNote]);

  useEffect(() => {
    const sheetNoteOpen = (showBulkPushModal && bulkPushMode === "sheetNote") || (Boolean(singleEditStyle) && singleEditMode === "sheetNote");
    if (!canViewSheetNote || !sheetNoteOpen || !sheetNoteAutoSync) return;
    const id = window.setInterval(() => {
      if (!sheetNoteSaving) loadSheetNote();
    }, 10000);
    return () => window.clearInterval(id);
  }, [canViewSheetNote, showBulkPushModal, bulkPushMode, singleEditStyle, singleEditMode, sheetNoteAutoSync, sheetNoteSaving, loadSheetNote]);

  const setSheetNoteCellLocal = (sheetRow: number, colIndex: number, value: string) => {
    setSheetNote(prev => prev ? {
      ...prev,
      rows: prev.rows.map(row => row.sheet_row === sheetRow ? {
        ...row,
        values: prev.headers.map((_, idx) => idx === colIndex ? value : (row.values[idx] || "")),
      } : row),
    } : prev);
  };

  const saveSheetNoteCell = async (sheetRow: number, colIndex: number, value: string) => {
    if (!canFeature("edit_sheet_note")) return;
    const key = `${sheetRow}:${colIndex}`;
    setSheetNoteSaving(key);
    setSheetNoteError("");
    try {
      await api.updateSheetNoteCell({ sheet_row: sheetRow, col_index: colIndex, value });
    } catch (e: any) {
      setSheetNoteError(e?.message || "Sheet Note cell save failed");
      await loadSheetNote();
    } finally {
      setSheetNoteSaving(null);
    }
  };

  const renameSheetNoteHeader = async (colIndex: number, value: string) => {
    if (!canFeature("edit_sheet_note")) return;
    const next = value.trim() || `Column ${colIndex + 1}`;
    if (sheetNote?.headers[colIndex] === next) return;
    setSheetNoteSaving(`header:${colIndex}`);
    setSheetNoteError("");
    try {
      await api.renameSheetNoteColumn(colIndex, next);
      await loadSheetNote();
    } catch (e: any) {
      setSheetNoteError(e?.message || "Sheet Note column rename failed");
    } finally {
      setSheetNoteSaving(null);
    }
  };

  const addSheetNoteRow = async () => {
    if (!canFeature("edit_sheet_note")) return;
    setSheetNoteSaving("row:add");
    setSheetNoteError("");
    try {
      await api.addSheetNoteRow(sheetNote?.headers.map(() => "") || []);
      await loadSheetNote();
    } catch (e: any) {
      setSheetNoteError(e?.message || "Sheet Note row add failed");
    } finally {
      setSheetNoteSaving(null);
    }
  };

  const deleteSheetNoteRow = async (sheetRow: number) => {
    if (!canFeature("edit_sheet_note")) return;
    setSheetNoteSaving(`row:${sheetRow}`);
    setSheetNoteError("");
    try {
      await api.deleteSheetNoteRow(sheetRow);
      await loadSheetNote();
    } catch (e: any) {
      setSheetNoteError(e?.message || "Sheet Note row delete failed");
    } finally {
      setSheetNoteSaving(null);
    }
  };

  const openSheetNoteColumnModal = () => {
    if (!canFeature("edit_sheet_note")) return;
    setSheetNoteColumnDraft(`Column ${(sheetNote?.headers.length || 0) + 1}`);
    setSheetNoteColumnModalOpen(true);
  };

  const addSheetNoteColumn = async () => {
    if (!canFeature("edit_sheet_note")) return;
    const fallbackName = `Column ${(sheetNote?.headers.length || 0) + 1}`;
    const name = sheetNoteColumnDraft.trim() || fallbackName;
    setSheetNoteSaving("col:add");
    setSheetNoteError("");
    try {
      await api.addSheetNoteColumn(name);
      await loadSheetNote();
      setSheetNoteColumnModalOpen(false);
    } catch (e: any) {
      setSheetNoteError(e?.message || "Sheet Note column add failed");
    } finally {
      setSheetNoteSaving(null);
    }
  };

  const deleteSheetNoteColumn = async (colIndex: number) => {
    if (!canFeature("edit_sheet_note")) return;
    setSheetNoteSaving(`col:${colIndex}`);
    setSheetNoteError("");
    try {
      await api.deleteSheetNoteColumn(colIndex);
      await loadSheetNote();
    } catch (e: any) {
      setSheetNoteError(e?.message || "Sheet Note column delete failed");
    } finally {
      setSheetNoteSaving(null);
    }
  };

  useEffect(() => {
    if (!showBulkPushModal) {
      setBulkAnalyticsStyle(null);
      setBulkSelectedStyle("");
      setHasInitializedBulkAnalytics(false);
      setBulkAnalyticsSearch("");
      setBulkVariantTrackerSearch("");
      setBulkVariantTrackerSearch("");
      setBulkOverviewSearch("");
      setBulkOverviewOpenStyle(null);
      return;
    }
    if (selectedBulkProducts.length === 0) {
      setBulkAnalyticsStyle(null);
      setBulkSelectedStyle("");
      setHasInitializedBulkAnalytics(false);
      setBulkAnalyticsSearch("");
      setBulkOverviewSearch("");
      setBulkOverviewOpenStyle(null);
      return;
    }
    if (!hasInitializedBulkAnalytics && selectedBulkProducts.length > 0) {
      const firstStyle = selectedBulkProducts[0].style_number;
      setBulkAnalyticsStyle(firstStyle);
      setBulkSelectedStyle(firstStyle);
      setBulkOverviewOpenStyle(firstStyle);
      setShowBulkWorkPanel(false);
      setHasInitializedBulkAnalytics(true);
      return;
    }
    const firstStyle = selectedBulkProducts[0]?.style_number || "";
    if (bulkAnalyticsStyle && !selectedBulkProducts.some(product => product.style_number === bulkAnalyticsStyle)) {
      setBulkAnalyticsStyle(firstStyle || null);
    }
    if (bulkSelectedStyle && !selectedBulkProducts.some(product => product.style_number === bulkSelectedStyle)) {
      setBulkSelectedStyle(firstStyle);
    }
    if (!bulkOverviewOpenStyle || !selectedBulkProducts.some(product => product.style_number === bulkOverviewOpenStyle)) {
      setBulkOverviewOpenStyle(firstStyle || null);
    }
  }, [showBulkPushModal, selectedBulkProducts, bulkAnalyticsStyle, bulkSelectedStyle, bulkOverviewOpenStyle, hasInitializedBulkAnalytics]);

  const singleEditProduct = useMemo(
    () => singleEditStyle ? products.find(product => product.style_number === singleEditStyle) || null : null,
    [products, singleEditStyle],
  );

  const bulkSelectedProduct = useMemo(
    () => bulkSelectedStyle ? selectedBulkProducts.find(product => product.style_number === bulkSelectedStyle) || null : null,
    [selectedBulkProducts, bulkSelectedStyle],
  );

  const getBulkStyleTopValue = useCallback((product: Product) => {
    const rowValue = bulkRowValues[product.style_number];
    if (rowValue && rowValue !== "__custom__") return rowValue;
    if (bulkTagPushTarget === "googleLabel") return getRowCustomLabelDraft(product, bulkGoogleLabelKey) || "";
    return joinTagsForBulk(parseTagList(product.current_target_tags));
  }, [bulkRowValues, bulkTagPushTarget, bulkGoogleLabelKey, getRowCustomLabelDraft]);

  useEffect(() => {
    if (singleEditStyle && singleEditProduct) {
      if (singleEditMode === "tags" && bulkTagPushTarget === "tags" && singleEditProduct.current_target_tags != null) {
        const drafts = singleTagTargetDraftsRef.current[singleEditStyle] || {};
        const value = drafts.tags ?? singleEditProduct.current_target_tags;
        singleTagTargetDraftsRef.current[singleEditStyle] = { ...drafts, tags: value };
        setBulkPushValue(value);
      }
      return;
    }
    if (!showBulkPushModal || bulkPushMode !== "tags" || bulkTagPushTarget !== "tags") return;
    const combinedSet = new Set<string>();
    selectedBulkProducts.forEach((product) => {
      if (product.current_target_tags) {
        parseTagList(product.current_target_tags).forEach((t) => combinedSet.add(t));
      }
    });
    setBulkPushValue(joinTagsForBulk(Array.from(combinedSet)));
  }, [singleEditStyle, singleEditProduct, singleEditMode, showBulkPushModal, bulkPushMode, bulkTagPushTarget, selectedBulkProducts]);

  useEffect(() => {
    if (!singleEditStyle || singleEditMode !== "tags") return;
    singleTagTargetDraftsRef.current[singleEditStyle] = {
      ...singleTagTargetDraftsRef.current[singleEditStyle],
      [bulkTagPushTarget]: bulkPushValue,
    };
  }, [singleEditStyle, singleEditMode, bulkTagPushTarget, bulkPushValue]);

  function switchSingleTagPushTarget(target: BulkTagPushTarget) {
    if (!singleEditStyle || (singleEditMode === "tags" && target === bulkTagPushTarget)) return;
    const drafts = singleTagTargetDraftsRef.current[singleEditStyle] || {};
    const nextDrafts = singleEditMode === "tags"
      ? { ...drafts, [bulkTagPushTarget]: bulkPushValue }
      : drafts;
    const fallback = target === "tags"
      ? (singleEditProduct?.current_target_tags || "")
      : (singleEditProduct ? getRowCustomLabelDraft(singleEditProduct, bulkGoogleLabelKey) : "");
    const value = nextDrafts[target] ?? fallback;
    singleTagTargetDraftsRef.current[singleEditStyle] = { ...nextDrafts, [target]: value };
    setBulkTagPushTarget(target);
    setBulkPushValue(value);
  }

  useEffect(() => {
    if (!showBulkPushModal || bulkPushMode !== "tags" || !bulkSelectedProduct) {
      lastBulkSelectedStyleRef.current = "";
      return;
    }
    if (lastBulkSelectedStyleRef.current === bulkSelectedProduct.style_number) return;
    lastBulkSelectedStyleRef.current = bulkSelectedProduct.style_number;
    setBulkPushValue(getBulkStyleTopValue(bulkSelectedProduct));
    setBulkCustomOpen(false);
    setBulkCustomDraft("");
  }, [showBulkPushModal, bulkPushMode, bulkSelectedProduct?.style_number, getBulkStyleTopValue]);

  /* ── The edit panel's own box ──────────────────────────────────────────
     The same eight-handle resize the W List popup has, on a key of its own so
     the two dialogs remember separate sizes — a product editor and a customer
     sheet are not the same shape and should not fight over one saved box.

     `wide: true` because this panel carries a variant table and a tag editor
     side by side; the narrow default is for dialogs that hold a form. */
  const editDialog = useResizableDialog(true, "tdo.products.editDialogSize.v1");

  /* ── Tell Layout a dialog is up ───────────────────────────────────────
     The rails stay REACHABLE beside the panel (see the overlay below), and on
     top of that Layout folds the department rail to its 60px form while a
     dialog is open, so the reader gets the width for the thing they opened
     without losing the way out of it. That is an app-wide convention driven by
     an event, not a prop — Layout does not need to know which pages own
     dialogs — and this panel simply had not been announcing itself.

     The close is paired in the cleanup so an unmount counts too: Layout counts
     nested dialogs and only restores the rail when the last one goes. */
  useEffect(() => {
    if (!singleEditStyle) return;
    /* Page menus are portaled above the sheet. Leaving one open paints it on
       the product popup and steals the first click, which is what made the
       popup look like it had frozen on top of the list. */
    setColumnMenuOpen(false);
    setExportMenuOpen(false);
    setTagMenuOpen(false);
    setVendorMenuOpen(false);
    setBulkSelectionMenuOpen(false);
    setHoverPreview(null);
    setOpenTagsDropdownStyle(null);
    window.dispatchEvent(new CustomEvent("tdo:dialog-open"));
    return () => { window.dispatchEvent(new CustomEvent("tdo:dialog-close")); };
  }, [singleEditStyle]);

  const openSingleEditSection = useCallback((styleNumber: string) => {
    const firstMode = PRODUCT_EDIT_TABS.find(item => isEditTabVisible(item.mode))?.mode;
    if (!firstMode) return;
    delete singleTagTargetDraftsRef.current[styleNumber];
    setSingleEditStyle(styleNumber);
    setSingleEditMode(firstMode);
    setBulkTagPushTarget(auth.canSubEditPushViewTags("products") ? "tags" : "googleLabel");
  }, [auth, canFeature, dashboards, editTabVisibility, deletedEditTabs, isPriceView, canViewPrice]);

  const openProductByStyle = useCallback(async (style: string) => {
    try {
      const res = await api.getProducts({ style, per_page: "20", page: "1" }) as any;
      const rows: Product[] = res?.products || [];
      const match = rows.find(r => String(r.style_number || "").trim().toLowerCase() === style.toLowerCase());
      if (!match) { triggerToast(`${style} is not on the Products dashboard.`, "warning", "Style not found"); return; }
      setProducts(current => current.some(r => r.style_number === match.style_number) ? current : [match, ...current]);
      openSingleEditSection(match.style_number);
    } catch { triggerToast(`Could not open style ${style}.`, "error", "Style not found"); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSingleEditSection]);

  // step -1 = previous style, 1 = next; crosses page boundaries.
  const openNextSingleEditSection = useCallback((styleNumber: string, step: 1 | -1 = 1) => {
    const currentIndex = displayedProducts.findIndex(product => product.style_number === styleNumber);
    const nextProduct = currentIndex >= 0 ? displayedProducts[currentIndex + step] : null;
    if (!nextProduct) {
      if (step > 0 ? page < totalPages : page > 1) {
        autoAdvancePageRef.current = step > 0 ? "first" : "last";
        setProductsLoading(true);
        setPage(currentPage => currentPage + step);
      }
      return false;
    }

    delete singleTagTargetDraftsRef.current[nextProduct.style_number];
    setSingleEditStyle(nextProduct.style_number);
    setBulkPushValue("");
    setBulkRemoveTagValue("");
    setBulkRowRemoveAllTags({});
    setBulkRowRemoveTagValues({});
    setBulkRowValues({});
    setBulkRowCustomDrafts({});
    setBulkRowPriceDrafts({});
    setBulkPriceDraft({ retail: "", wholesale: "", cost: "" });
    setBulkSelectedSalesChannels({});
    setBulkCustomOpen(false);
    setBulkCustomDraft("");
    setBulkTagPickerOpen(false);
    setBulkValuePickerOpen(false);
    return true;
  }, [displayedProducts, page, totalPages]);

  useEffect(() => {
    if (!autoAdvancePageRef.current || productsLoading || displayedProducts.length === 0) return;
    const nextProduct = displayedProducts[autoAdvancePageRef.current === "last" ? displayedProducts.length - 1 : 0];
    autoAdvancePageRef.current = null;
    delete singleTagTargetDraftsRef.current[nextProduct.style_number];
    setSingleEditStyle(nextProduct.style_number);
    setBulkPushValue("");
    setBulkRemoveTagValue("");
    setBulkRowRemoveAllTags({});
    setBulkRowRemoveTagValues({});
    setBulkRowValues({});
    setBulkRowCustomDrafts({});
    setBulkRowPriceDrafts({});
    setBulkPriceDraft({ retail: "", wholesale: "", cost: "" });
    setBulkSelectedSalesChannels({});
    setBulkCustomOpen(false);
    setBulkCustomDraft("");
    setBulkTagPickerOpen(false);
    setBulkValuePickerOpen(false);
  }, [displayedProducts, productsLoading]);

  /* ── Arriving on ?style=NNNN ───────────────────────────────────────────
     A link from the W List must land exactly where clicking a row in this
     table lands: the full edit section, open on that style.

     It FETCHES THE STYLE DIRECTLY rather than steering the page's filters and
     waiting for it to turn up. Waiting was the obvious approach and it was
     wrong: the list is driven by a debounced search, a vendor default applied
     asynchronously after the first overview load, a tab, and a page number —
     four things that settle in an order nobody controls. The symptom was
     precisely what a race produces: the page opened, the search box held the
     style, and no panel ever appeared.

     One request, one answer, no dependence on any of that. The row is seeded
     into `products` because the edit section reads its product from there, and
     the visible filters are still set so the page BEHIND the panel shows the
     style rather than an unrelated list.

     A style the dashboard does not list simply has no row, and the link is not
     offered in the first place — the W List only makes a style clickable when
     the styles index says this page lists it. This is the second half of that
     promise: if it ever does happen, the reader is told, not left staring at an
     unexplained empty page. */
  /* Records a style that has been OPENED, not one that has been attempted.
     That distinction is the whole reason this works in development.

     React's StrictMode mounts an effect, tears it down, and mounts it again.
     Claiming the token on the way IN meant the first run took it, the teardown
     cancelled that run's fetch before it could resolve, and the second run saw
     the token already taken and did nothing at all. The panel never opened and
     `?style=` was never cleared — which is exactly how it presented: the page
     loaded, the search box held the style, and nothing happened.

     Claimed on success instead, a cancelled attempt leaves the token free for
     the run that replaces it. Development pays for one extra lookup; production
     mounts once and pays for none. */
  const deepLinkOpenedRef = useRef<string | null>(null);

  useEffect(() => {
    const styleParam = (searchParams.get("style") || "").trim();
    if (!styleParam || deepLinkOpenedRef.current === styleParam) return;
    if (!dashboard) return;

    /* The same permission the table's own buttons check. A link must not be a
       way around a rule the buttons respect. */
    if (!canFeature("all") || !auth.canSubEditDetails("products")) {
      triggerToast("Insufficient permissions to view product details", "warning", "Access Denied");
      return;
    }

    /* The edit section belongs to the "all" tab, and every in-page caller
       switches to it before opening. */
    setTab("all");
    setSearchInput(styleParam);
    setSearch(styleParam);
    setVendorFilter("all");
    /* Claim the default-vendor decision, or the overview load undoes it a
       moment later and the list behind the panel goes back to one vendor. */
    hasSetDefaultVendor.current = true;
    setPage(1);

    /* True once this run has been replaced — by a teardown, or by the param
       changing under it. A superseded run must not write state, but it also
       must not consume the token. */
    let superseded = false;
    (async () => {
      try {
        /* `style`, not `search`. The lookup asks the API for this exact style
           and gets the same answer whatever the reader was browsing — the
           browse-only vendor rule, which hides two aggregate vendors from an
           unfiltered list, does not apply to it. That rule is why style 1356
           (carried only by Kos Couture) used to come back empty while 1357
           opened fine. */
        const res = await api.getProducts({ style: styleParam, per_page: "20", page: "1" }) as any;
        if (superseded) return;
        const rows: Product[] = res?.products || [];
        /* A style can be carried by several vendors. Any of them is the same
           garment and opens the same panel, so the first is right — but the
           comparison stays explicit so a future change to the endpoint cannot
           quietly open a different style. */
        const match = rows.find(r => String(r.style_number || "").trim().toLowerCase() === styleParam.toLowerCase());
        if (!match) {
          triggerToast(`${styleParam} is not on the Products dashboard.`, "warning", "Style not found");
          return;
        }
        /* Seed it, without disturbing a list that already holds it. */
        setProducts(current =>
          current.some(r => r.style_number === match.style_number) ? current : [match, ...current],
        );
        /* Claimed here, after the panel is actually open. */
        deepLinkOpenedRef.current = styleParam;
        openSingleEditSection(match.style_number);
      } catch (err) {
        if (!superseded) triggerToast(`Could not open ${styleParam}.`, "error", "Style not found");
      } finally {
        /* The style is now the page's state, not an instruction still pending.
           Left in the URL it would reopen the panel on the next refresh, after
           the reader had closed it. */
        if (!superseded) {
          setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            next.delete("style");
            return next;
          }, { replace: true });
        }
      }
    })();

    return () => { superseded = true; };
    /* Keyed on the param alone. Including the setters would re-run this on
       every filter change and fight whatever the reader did next. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, canFeature]);



  const saveSelectedBulkNotes = useCallback(async () => {
    if (!canEditProductNotes || selectedBulkProducts.length === 0) return;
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
  }, [canEditProductNotes, noteDrafts, productNotes, selectedBulkProducts]);
  const allDisplayedBulkSelected = displayedProducts.length > 0 && displayedProducts.every(product => selectedBulkStyles[product.style_number]);
  const bulkTagOptions = useMemo(() => tags.map(t => t.tag).filter(Boolean).filter(t => !shouldHideBulkTagOption(t)), [tags]);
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
  const bulkCollectionTags = useMemo(() => bulkCuratedTags.collection.filter(t => !shouldHideBulkTagOption(t)), [bulkCuratedTags.collection]);
  const bulkPushOptions = bulkPushMode === "tags" ? bulkTagOptions : bulkPushMode === "status" ? [...BULK_STATUS_OPTIONS] : bulkPushMode === "overview" || bulkPushMode === "internalTags" || bulkPushMode === "price" || bulkPushMode === "publishChannels" || bulkPushMode === "return" || bulkPushMode === "work" || bulkPushMode === "notes" || bulkPushMode === "sheetNote" || bulkPushMode === "access" || bulkPushMode === "analytics" || bulkPushMode === "variantTracker" || bulkPushMode === "taskTracker" || bulkPushMode === "comparison" || bulkPushMode === "googleLabel" ? [] : bulkGoogleLabelDbOptions;
  const bulkSelectedValue = bulkPushValue.trim();
  const bulkValueSelectValue = bulkCustomOpen ? "__custom__" : (bulkPushOptions.includes(bulkPushValue) ? bulkPushValue : "");
  const bulkSelectedTags = useMemo(() => parseTagList(bulkPushValue), [bulkPushValue]);
  const bulkSelectedRemoveTags = useMemo(() => {
    const values = [bulkRemoveTagValue];
    if (((showBulkPushModal && bulkPushMode === "tags") || (Boolean(singleEditStyle) && singleEditMode === "tags")) && bulkSelectedStyle) {
      values.push(bulkRowRemoveTagValues[bulkSelectedStyle] || "");
    }
    return parseTagList(values.join(", "));
  }, [bulkPushMode, bulkRemoveTagValue, bulkRowRemoveTagValues, bulkSelectedStyle, showBulkPushModal, singleEditMode, singleEditStyle]);
  const bulkInternalTagSuggestions = useMemo(() => {
    const val = bulkInternalTagDraft.trim().toLowerCase();
    if (!val) return [];
    return allInternalTags.filter(tag => tag.toLowerCase().includes(val));
  }, [bulkInternalTagDraft, allInternalTags]);

  useEffect(() => {
    setBulkInternalTagSuggestionIndex(-1);
  }, [bulkInternalTagDraft]);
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

  function setActiveBulkStyleTagValue(nextValue: string) {
    setBulkPushValue(nextValue);
    if (showBulkPushModal && bulkPushMode === "tags" && bulkTagPushTarget === "tags" && bulkSelectedStyle) {
      setBulkRowValues(prev => ({ ...prev, [bulkSelectedStyle]: nextValue }));
      setBulkRowRemoveAllTags(prev => ({ ...prev, [bulkSelectedStyle]: false }));
    }
  }

  function getActiveBulkStyleTagsForSelection() {
    if (showBulkPushModal && bulkPushMode === "tags" && bulkTagPushTarget === "tags" && bulkSelectedStyle) {
      const activeProd = selectedBulkProducts.find(p => p.style_number === bulkSelectedStyle);
      return bulkRowValues[bulkSelectedStyle] !== undefined
        ? parseTagList(bulkRowValues[bulkSelectedStyle])
        : activeProd
          ? parseTagList(activeProd.current_target_tags)
          : parseTagList(bulkPushValue);
    }
    return parseTagList(bulkPushValue);
  }

  function toggleBulkTagValue(tag: string) {
    const key = tagKey(tag);
    const isGoogleLabelTagTarget =
      bulkTagPushTarget === "googleLabel" &&
      ((showBulkPushModal && bulkPushMode === "tags") || (Boolean(singleEditStyle) && singleEditMode === "tags"));
    if (isGoogleLabelTagTarget) {
      const nextValue = tagKey(bulkPushValue) === key ? "" : tag;
      setBulkPushValue(nextValue);
      if (showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle) {
        setBulkRowValues(prev => ({ ...prev, [bulkSelectedStyle]: nextValue }));
      }
      setBulkCustomOpen(false);
      setBulkCustomDraft("");
      return;
    }
    const current = getActiveBulkStyleTagsForSelection();
    const next = current.some(item => tagKey(item) === key)
      ? current.filter(item => tagKey(item) !== key)
      : [...current, tag];
    const nextValue = joinTagsForBulk(next);
    setActiveBulkStyleTagValue(nextValue);
    setBulkCustomOpen(false);
    setBulkCustomDraft("");
  }

  function toggleBulkRemoveTagValue(tag: string) {
    const key = tagKey(tag);
    const current = parseTagList(bulkRemoveTagValue);
    const next = current.some(item => tagKey(item) === key)
      ? current.filter(item => tagKey(item) !== key)
      : [...current, tag];
    setBulkRemoveTagValue(joinTagsForBulk(next));
  }

  function toggleBulkTagList(values: string[], selectAll: boolean) {
    const isGoogleLabelTagTarget =
      bulkTagPushTarget === "googleLabel" &&
      ((showBulkPushModal && bulkPushMode === "tags") || (Boolean(singleEditStyle) && singleEditMode === "tags"));
    if (isGoogleLabelTagTarget) {
      setBulkPushValue(selectAll ? (values[0] || "") : "");
      setBulkCustomOpen(false);
      setBulkCustomDraft("");
      return;
    }
    const current = getActiveBulkStyleTagsForSelection();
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
    setActiveBulkStyleTagValue(nextValue);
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
  const [workOrdersVersion, setWorkOrdersVersion] = useState(0);
  const workOrderBulkStyles = JSON.stringify(selectedBulkProducts.map(product => product.style_number));
  const workOrderCanView = canFeature("work");
  const workOrderCanEdit = canFeature("work_actions");
  const workOrderCanTrack = canFeature("task_tracker");
  const workOrderSingleOpen = Boolean(singleEditStyle) && canViewProductMode(singleEditMode);
  const workOrderBulkOpen = showBulkPushModal && canViewProductMode(bulkPushMode);
  // A retained callback belongs to one account, grant state, and visible source.
  // A new snapshot also invalidates it after a revoke followed by a regrant.
  const workOrderScope = useMemo(() => ({
    canView: workOrderCanView, canEdit: workOrderCanEdit, canTrack: workOrderCanTrack,
    singleOpen: workOrderSingleOpen, bulkOpen: workOrderBulkOpen,
  }), [auth.user?.id, auth.user?.role, productReadScope, workOrderCanView, workOrderCanEdit,
    workOrderCanTrack, workOrderSingleOpen, workOrderBulkOpen, singleEditStyle, singleEditMode,
    bulkPushMode, workOrderBulkStyles, bulkSelectedStyle, showSingleWorkPanel, showBulkWorkPanel,
    selectedWorkOrderId]);
  const workOrderScopeRef = useRef<typeof workOrderScope | null>(workOrderScope);
  workOrderScopeRef.current = workOrderScope;
  useLayoutEffect(() => {
    workOrderScopeRef.current = workOrderScope;
    return () => { workOrderScopeRef.current = null; };
  }, [workOrderScope]);
  const isCurrentWorkOrderSource = () => workOrderScopeRef.current === workOrderScope;
  const selectProductWorkOrder = (id: number, source: "single" | "bulk") => {
    if (!isCurrentWorkOrderSource() || !(workOrderScope.canView || workOrderScope.canTrack) ||
      !(source === "single" ? workOrderScope.singleOpen : workOrderScope.bulkOpen)) return;
    setSelectedWorkOrderId(id);
  };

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
    if (workOrderScopeRef.current !== workOrderScope || !workOrderScope.canView || !workOrderScope.bulkOpen || (bulkPushMode as any) !== "work") return;
    try {
      const styles = selectedBulkProducts.map(p => p.style_number);
      const res = await api.workOrders.list({});
      if (workOrderScopeRef.current !== workOrderScope) return;
      const filtered = (res || []).filter((w: any) =>
        (w.assigned_styles && w.assigned_styles.some((s: string) => styles.includes(s))) ||
        (w.imported_from && styles.includes(w.imported_from))
      );
      setSelectedBulkWorkOrders(filtered);
    } catch {
      if (workOrderScopeRef.current === workOrderScope) setSelectedBulkWorkOrders([]);
    }
  }, [bulkPushMode, selectedBulkProducts, workOrderScope]);

  useEffect(() => {
    loadBulkWorkOrders();
  }, [loadBulkWorkOrders]);

  const loadSingleEditWorkOrders = useCallback(async () => {
    if (workOrderScopeRef.current !== workOrderScope || !workOrderScope.canView || !workOrderScope.singleOpen || !singleEditStyle || singleEditMode !== "work") return;
    try {
      const res = await api.workOrders.list({});
      if (workOrderScopeRef.current !== workOrderScope) return;
      setSingleEditWorkOrders((res || []).filter((w: any) => workOrderMatchesStyle(w, singleEditStyle)));
    } catch {
      if (workOrderScopeRef.current === workOrderScope) setSingleEditWorkOrders([]);
    }
  }, [singleEditStyle, singleEditMode, workOrderMatchesStyle, workOrderScope]);

  useEffect(() => {
    loadSingleEditWorkOrders();
  }, [loadSingleEditWorkOrders]);

  const handleBulkWorkOrderStatusChange = async (id: number, status: string) => {
    if (!isCurrentWorkOrderSource() || !workOrderScope.canEdit || !workOrderScope.canView || !workOrderScope.bulkOpen || bulkPushMode !== "work") return;
    await api.workOrders.updateStatus(id, { status });
    if (isCurrentWorkOrderSource()) loadBulkWorkOrders();
  };

  const handleSingleEditWorkOrderStatusChange = async (id: number, status: string) => {
    if (!isCurrentWorkOrderSource() || !workOrderScope.canEdit || !workOrderScope.canView || !workOrderScope.singleOpen || singleEditMode !== "work") return;
    await api.workOrders.updateStatus(id, { status });
    if (isCurrentWorkOrderSource()) loadSingleEditWorkOrders();
  };

  const handleBulkWorkOrderPriorityChange = async (id: number, priority: string) => {
    if (!isCurrentWorkOrderSource() || !workOrderScope.canEdit || !workOrderScope.canView || !workOrderScope.bulkOpen || bulkPushMode !== "work") return;
    await api.workOrders.update(id, { priority });
    if (isCurrentWorkOrderSource()) loadBulkWorkOrders();
  };

  const handleSingleEditWorkOrderPriorityChange = async (id: number, priority: string) => {
    if (!isCurrentWorkOrderSource() || !workOrderScope.canEdit || !workOrderScope.canView || !workOrderScope.singleOpen || singleEditMode !== "work") return;
    await api.workOrders.update(id, { priority });
    if (isCurrentWorkOrderSource()) loadSingleEditWorkOrders();
  };

  async function applyBulkCustomValue() {
    const value = bulkCustomDraft.trim();
    if (!value) return;
    const valueKey = tagKey(value);
    const isTagsPushTarget =
      bulkTagPushTarget === "tags" &&
      ((showBulkPushModal && bulkPushMode === "tags") || (Boolean(singleEditStyle) && singleEditMode === "tags"));
    if (isTagsPushTarget) {
      setDeletedTagOptions(prev => prev.filter(item => tagKey(item) !== valueKey));
      setTags(prev => prev.some(item => tagKey(item.tag) === valueKey)
        ? prev
        : [...prev, { tag: value, count: 0 }].sort((a, b) => a.tag.localeCompare(b.tag))
      );
      const current = parseTagList(bulkPushValue);
      const next = current.some(item => tagKey(item) === valueKey) ? current : [...current, value];
      setBulkPushValue(joinTagsForBulk(next));
      setBulkCustomDraft("");
      setBulkCustomOpen(false);
      try {
        await api.addCustomTag(value);
      } catch (e) {
        console.error("Failed to add custom tag", e);
      }
      return;
    }
    if (showBulkPushModal && bulkPushMode === "tags" && bulkSelectedStyle) {
      setBulkRowValues(prev => ({ ...prev, [bulkSelectedStyle]: value }));
    } else {
      setBulkPushValue(value);
      setBulkCustomDraft(value);
    }
  }

  function bulkModeLabel() {
    if (bulkPushMode === "overview") return "Overview";
    if (bulkPushMode === "tags") return bulkTagPushTarget === "googleLabel" ? "Google Label" : "All Tags";
    if (bulkPushMode === "internalTags") return "Internal Tags";
    if (bulkPushMode === "googleLabel") return bulkGoogleLabelKey.replace("custom_label_", "google_shopping_label_");
    if (bulkPushMode === "status") return "Status";
    if (bulkPushMode === "price") return "Price";
    if (bulkPushMode === "publishChannels") return "Publish Channels";
    if (bulkPushMode === "work") return "Work";
    if (bulkPushMode === "notes") return "Notes";
    if (bulkPushMode === "sheetNote") return "Sheet Note";
    if (bulkPushMode === "access") return "Access";
    if (bulkPushMode === "analytics") return "Analytics";
    if (bulkPushMode === "variantTracker") return "Variant Tracker";
    if (bulkPushMode === "taskTracker") return "Task Tracker";
    if (bulkPushMode === "comparison") return "Comparison";
    return "";
  }

  function bulkValuePlaceholder() {
    if (bulkPushMode === "overview") return "No value needed";
    if (bulkPushMode === "tags") return bulkTagPushTarget === "googleLabel" ? "Select tag for Google Label" : "Select tags";
    if (bulkPushMode === "googleLabel") return "Select Google Label";
    if (bulkPushMode === "status") return "Select status";
    if (bulkPushMode === "price") return "Enter price";
    if (bulkPushMode === "publishChannels") return "No value needed";
    if (bulkPushMode === "work" || bulkPushMode === "access" || bulkPushMode === "analytics" || bulkPushMode === "variantTracker" || bulkPushMode === "taskTracker" || bulkPushMode === "comparison" || bulkPushMode === "internalTags") return "No value needed";
    if (bulkPushMode === "notes") return "Write note";
    return "";
  }

  function costValueForStyle(styleNumber: string) {
    return costDrafts[styleNumber] ?? (productCosts[styleNumber] != null ? String(productCosts[styleNumber]) : "");
  }

  function bulkPriceForProduct(product: Product) {
    const row = bulkRowPriceDrafts[product.style_number] || { retail: "", wholesale: "", cost: "" };
    return {
      retail: (row.retail || bulkPriceDraft.retail).trim(),
      wholesale: (row.wholesale || bulkPriceDraft.wholesale).trim(),
      cost: costValueForStyle(product.style_number).trim(),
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

  function formatShopifyPushIssue(error: any, status: string = "failed") {
    const raw = String(error?.message || error || "").replace(/^Shopify push failed:\s*/i, "").trim();
    const isFailed = String(status || "").toLowerCase() === "failed";
    const httpStatus = Number(error?.status);
    if (
      isFailed && (
        [500, 502, 504].includes(httpStatus)
        || /\b(?:500|502|504)\b/.test(raw)
        || /^request failed$/i.test(raw)
      )
    ) {
      return "Network interrupted. Please try again after some time.";
    }
    if (isFailed && (/\b401\b/i.test(raw) || /unauthorized/i.test(raw))) {
      return "Token expired; automatic retry failed. Please reconnect this store token.";
    }
    if (isFailed && (/\b404\b/i.test(raw) || /not found/i.test(raw))) {
      return "Product link not found; automatic retry failed. Please refresh this store product link.";
    }
    return raw || "update failed";
  }

  function formatPushHistoryMessage(item: ShopifyPushHistoryItem) {
    const message = formatShopifyPushIssue(item.result_message || "", item.status);
    return (message || "-").replaceAll("not pushed", "not changed");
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

  useEffect(() => {
    if (bulkSalesChannelsLoading) return;
    const product = singleEditStyle && singleEditMode === "publishChannels"
      ? singleEditProduct
      : showBulkPushModal && bulkPushMode === "publishChannels"
        ? bulkSelectedProduct
        : null;
    if (!product) return;
    let cancelled = false;
    const loadLivePublicationStatus = async () => {
      const next: Record<string, Record<string, boolean>> = {};
      await Promise.all(STORES.map(async store => {
        next[store] = {};
        if (!availableShopifyStores(product).includes(store)) return;
        try {
          const status = await api.getProductPublicationStatus(product.style_number, store) as { published_channels?: { publication_id?: string }[] };
          const publishedIds = new Set((status.published_channels || []).map(channel => String(channel.publication_id || "").trim()).filter(Boolean));
          for (const channel of bulkSalesChannels[store] || []) {
            if (!channel.id.startsWith("error:") && publishedIds.has(channel.id)) next[store][channel.id] = true;
          }
        } catch {
          next[store] = {};
        }
      }));
      if (!cancelled) setBulkSelectedSalesChannels(next);
    };
    loadLivePublicationStatus();
    return () => { cancelled = true; };
  }, [bulkSalesChannels, bulkSalesChannelsLoading, bulkPushMode, bulkSelectedProduct, showBulkPushModal, singleEditMode, singleEditProduct, singleEditStyle]);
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
    if (bulkPushMode === "overview" || bulkPushMode === "return" || bulkPushMode === "work" || bulkPushMode === "access" || bulkPushMode === "analytics" || bulkPushMode === "variantTracker" || bulkPushMode === "taskTracker" || bulkPushMode === "comparison" || bulkPushMode === "internalTags") return true;
    if (bulkPushMode === "notes") return true;
    if (bulkPushMode === "tags") {
      if (bulkTagPushTarget === "googleLabel") return Boolean((bulkRowValues[product.style_number] || bulkSelectedValue).trim() || bulkRemoveTagValue.trim());
      return Boolean(bulkRowRemoveAllTags[product.style_number]) || Boolean(bulkRemoveTagValue.trim()) || Boolean((bulkRowRemoveTagValues[product.style_number] || "").trim()) || Boolean((bulkRowValues[product.style_number] || bulkSelectedValue).trim());
    }
    return Boolean((bulkRowValues[product.style_number] || bulkSelectedValue).trim());
  }

  function bulkCurrentValue(product: Product) {
    if (bulkPushMode === "internalTags") return product.internal_tags?.join(", ") || "-";
    if (bulkPushMode === "tags") return bulkTagPushTarget === "googleLabel" ? (getRowCustomLabelDraft(product, bulkGoogleLabelKey) || "-") : (parseTagList(product.current_target_tags).join(", ") || "-");
    if (bulkPushMode === "status") return bulkStatusSummary(product);
    if (bulkPushMode === "price") return `Retail: ${priceInputValue(product.tdo_price) || "-"} | Wholesale: ${priceInputValue(getWholesalePrice(product)) || "-"}${isFerzanAdmin ? ` | Cost: ${priceInputValue(costValueForStyle(product.style_number)) || "-"}` : ""}`;
    if (bulkPushMode === "publishChannels") return availableShopifyStoreLabels(product).join(", ") || "No Shopify links";
    if (bulkPushMode === "notes") return noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? "";
    return getRowCustomLabelDraft(product, bulkPushMode === "googleLabel" ? bulkGoogleLabelKey : "custom_label_0") || "-";
  }

  function bulkTagPreviewForProduct(product: Product) {
    const currentTags = parseTagList(product.current_target_tags);
    const currentKeys = new Set(currentTags.map(tagKey));
    const rowValue = bulkRowValues[product.style_number];
    const selectedValue = rowValue === "__custom__"
      ? (bulkRowCustomDrafts[product.style_number] || "")
      : (rowValue || bulkSelectedValue);
    const selectedTags = parseTagList(selectedValue);
    const removeTags = parseTagList([bulkRemoveTagValue, bulkRowRemoveTagValues[product.style_number] || ""].join(", "));
    const removeKeys = new Set(removeTags.map(tagKey));
    const removeAll = Boolean(bulkRowRemoveAllTags[product.style_number]);
    return {
      add: removeAll ? [] : selectedTags.filter(tag => !currentKeys.has(tagKey(tag)) && !removeKeys.has(tagKey(tag))),
      remove: removeAll ? currentTags : currentTags.filter(tag => removeKeys.has(tagKey(tag))),
      removeAll,
    };
  }

  function bulkGoogleLabelPreviewForProduct(product: Product) {
    const currentLabel = getCustomLabelValue(product, bulkGoogleLabelKey);
    const rowValue = bulkRowValues[product.style_number];
    const selectedValue = (rowValue === "__custom__"
      ? (bulkRowCustomDrafts[product.style_number] || "")
      : (rowValue || bulkSelectedValue)
    ).trim();
    const removeLabels = parseTagList(bulkRemoveTagValue);
    const removeKeys = new Set(removeLabels.map(tagKey));
    const currentKey = tagKey(currentLabel);
    const selectedKey = tagKey(selectedValue);
    const willRemove = Boolean(currentLabel && removeKeys.has(currentKey));
    const selectedIsRemoveOnly = Boolean(selectedValue && removeKeys.has(selectedKey));
    return {
      add: selectedValue && !selectedIsRemoveOnly && selectedKey !== currentKey ? [selectedValue] : [],
      remove: willRemove ? [currentLabel] : [],
    };
  }

  async function handleTriggerBulkInternalTagAction(action: "add" | "remove", tagOverride?: string) {
    if (!canFeature("edit_internal_tags")) return;
    const tag = (tagOverride ?? bulkInternalTagDraft).trim();
    if (!tag) {
      triggerToast("Please enter or select a tag name to apply", "warning", "Bulk Tag");
      return;
    }
    if (selectedBulkProducts.length === 0) return;
    setBulkPushing(true);
    try {
      const styleNumbers = selectedBulkProducts.map(p => p.style_number);
      const res = await api.bulkInternalTag(styleNumbers, action, tag);
      if (res.success) {
        triggerToast(`Successfully ${action === "add" ? "applied" : "removed"} internal tag #${tag} for ${styleNumbers.length} products`, "success", "Bulk Tag Success");
        setBulkInternalTagDraft("");
        setShowBulkPushModal(false);
        await fetchProducts({ preserveScroll: true });
        await fetchAllInternalTags();
      } else {
        triggerToast(res.message || "Failed to bulk edit tags", "error", "Bulk Tag Error");
      }
    } catch (err: any) {
      triggerToast(err.message || "An error occurred during bulk tagging", "error", "Bulk Tag Error");
    } finally {
      finishBulkPush();
    }
  }

  async function handleSelectBulkInternalTagSuggestion(tag: string) {
    setBulkInternalTagDraft(tag);
    setBulkInternalTagSuggestionIndex(-1);
    await handleTriggerBulkInternalTagAction(bulkInternalTagAction, tag);
  }

  async function handleSingleInternalTagAction(product: Product, action: "add" | "remove", tagOverride?: string) {
    if (!canFeature("edit_internal_tags")) return;
    const tag = (tagOverride ?? bulkInternalTagDraft).trim();
    if (!tag) {
      triggerToast("Please enter or select a tag name to apply", "warning", "Internal Tags");
      return;
    }
    setBulkPushing(true);
    try {
      const res = await api.bulkInternalTag([product.style_number], action, tag);
      if (res.success) {
        triggerToast(`${action === "add" ? "Applied" : "Removed"} internal tag #${tag} for ${product.style_number}`, "success", "Internal Tags");
        setBulkInternalTagDraft("");
        await fetchProducts({ preserveScroll: true });
        await fetchAllInternalTags();
      } else {
        triggerToast(res.message || "Failed to update internal tags", "error", "Internal Tags");
      }
    } catch (err: any) {
      triggerToast(err.message || "Internal tag update failed", "error", "Internal Tags");
    } finally {
      setBulkPushing(false);
    }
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

  async function selectAllFilteredBulkStyles() {
    if (selectingAllFilteredProducts || total === 0) return;
    setBulkSelectionMenuOpen(false);
    setSelectingAllFilteredProducts(true);
    try {
      // Keep this request aligned with the table query so every active filter is respected.
      const result = await api.getProducts(buildProductParams(1, Math.max(total, PAGE_SIZE))) as any;
      const filteredProducts: Product[] = result.products || [];
      if (filteredProducts.length === 0) {
        triggerToast("No products match the current filters", "info", "Bulk Edit");
        return;
      }
      restoreProductTableScroll();
      setSelectedBulkStyles(prev => ({
        ...prev,
        ...Object.fromEntries(filteredProducts.map(product => [product.style_number, true])),
      }));
      setSelectedBulkProductMap(prev => ({
        ...prev,
        ...Object.fromEntries(filteredProducts.map(product => [product.style_number, product])),
      }));
      triggerToast(`${filteredProducts.length} filtered product${filteredProducts.length === 1 ? "" : "s"} selected`, "success", "Bulk Edit");
    } catch (e: any) {
      triggerToast(e?.message || "Could not select all filtered products", "error", "Bulk Edit");
    } finally {
      setSelectingAllFilteredProducts(false);
    }
  }

  function deselectAllBulkStyles(event?: { currentTarget?: HTMLElement }) {
    event?.currentTarget?.blur();
    restoreProductTableScroll();
    setSelectedBulkStyles({});
    setSelectedBulkProductMap({});
    setBulkRowValues({});
    setBulkRowTagStoreSelections({});
    setBulkRowRemoveAllTags({}); setBulkRowRemoveTagValues({}); setBulkRemoveTagValue("");
  }
  function finishBulkPush() {
    // Clear every selected row after an attempted batch, including failures.
    deselectAllBulkStyles();
    setBulkRowCustomDrafts({});
    setBulkRowPriceDrafts({});
    setBulkPushValue("");
    setBulkPriceDraft({ retail: "", wholesale: "", cost: "" });
    setShowBulkPushModal(false);
    setBulkPushing(false);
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
        try {
          const result = await pushStatusToStores(product, targetStatus, group);
          skippedStatusStores += result.skippedStores.length;
          if (result.pushedStores.length > 0) pushedStyles.push(product.style_number);
          if (!result.ok) failures.push(...result.failures);
        } catch (err: any) {
          failures.push(`${product.style_number}: ${err?.message || "Status push failed"}`);
        }
      }
      if (failures.length === 0) {
        triggerToast(`Pushed ${group === "retail" ? "retail" : "wholesale"} active for ${pushedStyles.length} style${pushedStyles.length === 1 ? "" : "s"} (${skippedStatusStores} non-draft stores skipped)`, "success", "Bulk Status Push");
        fetchProducts({ preserveScroll: true });
        setShowBulkPushModal(false);
      } else if (pushedStyles.length === 0) {
        triggerToast("Bulk status push failed:\n" + failures.join("\n"), "error", "Bulk Status Push");
      } else {
        triggerToast("Pushed " + pushedStyles.length + "; " + failures.length + " failed:\n" + failures.join("\n"), "warning", "Bulk Status Push");
        fetchProducts({ preserveScroll: true });
      }
    } finally {
      finishBulkPush();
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

  function updateCosts(styleNumbers: string[], value: string) {
    setSavedCostStyles(prev => {
      const next = { ...prev };
      styleNumbers.forEach(styleNumber => { delete next[styleNumber]; });
      return next;
    });
    setCostDrafts(prev => {
      const next = { ...prev };
      styleNumbers.forEach(styleNumber => { next[styleNumber] = value; });
      return next;
    });
    queueCostAutosave(styleNumbers, value);
  }

  function updateTopCost(value: string) {
    setBulkPriceDraft(prev => ({ ...prev, cost: value }));
    updateCosts(singleEditStyle
      ? [singleEditStyle]
      : showBulkPushModal
        ? selectedBulkProducts.map(product => product.style_number)
        : [], value);
  }

  function updateRowCost(product: Product, value: string) {
    updateCosts([product.style_number], value);
  }

  function adjustTopCost(type: "pct" | "add") {
    const amountStr = type === "pct" ? costPctMod : costAddMod;
    const amount = Number(amountStr) || 0;
    const base = Number(bulkPriceDraft.cost) || 0;
    if (base <= 0 && type === "pct") return;
    updateTopCost(type === "pct"
      ? (base * (1 + amount / 100)).toFixed(2)
      : (base + amount).toFixed(2));
  }

  function adjustRowCost(product: Product, type: "pct" | "add") {
    const amountStr = type === "pct" ? costPctMod : costAddMod;
    const amount = Number(amountStr) || 0;
    const base = Number(costValueForStyle(product.style_number)) || 0;
    if (base <= 0) return;
    updateRowCost(product, type === "pct"
      ? (base * (1 + amount / 100)).toFixed(2)
      : (base + amount).toFixed(2));
  }


  async function pushSelectedBulkToShopify() {
    if (bulkPushMode === "price" && !canEditPrice) return;
    if (selectedBulkProducts.length === 0) return;
    const defaultValue = bulkSelectedValue.trim();
    const valueForProduct = (product: Product) => {
      const rowValue = bulkRowValues[product.style_number];
      if (rowValue === "__custom__") return (bulkRowCustomDrafts[product.style_number] || "").trim();
      return (rowValue || defaultValue).trim();
    };
    const targetBulkProducts = bulkPushMode === "tags" && bulkTagPushTarget === "tags"
      ? selectedBulkProducts.filter(product => hasBulkValueForProduct(product))
      : selectedBulkProducts;
    if (bulkPushMode === "tags" && bulkTagPushTarget === "tags" && targetBulkProducts.length === 0) {
      triggerToast("Select at least one tag action before pushing", "warning", "Bulk Push");
      return;
    }
    const missingValueStyles = bulkPushMode === "tags" && bulkTagPushTarget === "tags" ? [] : selectedBulkProducts.filter(product => !hasBulkValueForProduct(product));
    if (missingValueStyles.length) {
      triggerToast("Select a top value or row value for every selected style", "warning", "Bulk Push");
      return;
    }
    let tagStores: string[] | null = null;
    if (bulkPushMode === "tags" && bulkTagPushTarget === "tags") {
      const preset = bulkTagStoreSelection === "all" ? [] : [bulkTagStoreSelection];
      tagStores = await requestTagStoreSelection(
        targetBulkProducts,
        targetBulkProducts.length === 1
          ? `Push tags for ${targetBulkProducts[0].style_number}`
          : `Push tags for ${targetBulkProducts.length} styles`,
        preset,
      );
      if (!tagStores) return;
    }
    setBulkPushing(true);
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    const pricePushDetails: string[] = [];
    let skippedStatusStores = 0;
    try {
      for (const product of targetBulkProducts) {
        try {
          const selectedValue = valueForProduct(product);
          if (bulkPushMode === "tags") {
            if (bulkTagPushTarget === "googleLabel") {
              const googleLabelRemoveKeys = new Set(parseTagList(bulkRemoveTagValue).map(tagKey));
              const currentLabel = getCustomLabelValue(product, bulkGoogleLabelKey);
              const shouldRemoveCurrentLabel = Boolean(currentLabel && googleLabelRemoveKeys.has(tagKey(currentLabel)));
              const selectedIsRemoveOnly = Boolean(selectedValue && googleLabelRemoveKeys.has(tagKey(selectedValue)));
              const labelToPush = shouldRemoveCurrentLabel ? "" : (selectedIsRemoveOnly ? "" : selectedValue);
              if (!shouldRemoveCurrentLabel && !labelToPush) continue;
              const labelStores = bulkTagStoreSelection === "all" ? undefined : [bulkTagStoreSelection];
              const result = await pushSavedCustomLabelItem({ product, label: labelToPush, key: bulkGoogleLabelKey }, labelStores);
              if (result.ok) pushedStyles.push(product.style_number);
              else failures.push(...result.failures);
            } else {
              const selectedTags = parseTagList(selectedValue);
              const currentTags = parseTagList(product.current_target_tags);
              const removeTags = parseTagList([bulkRemoveTagValue, bulkRowRemoveTagValues[product.style_number] || ""].join(", "));
              const removeKeys = new Set(removeTags.map(tagKey));
              const removeAllForRow = Boolean(bulkRowRemoveAllTags[product.style_number]);
              const nextTags = removeAllForRow
                ? []
                : parseTagList([...currentTags, ...selectedTags].join(", ")).filter(tag => !removeKeys.has(tagKey(tag)));
              const rowStoreSelection = tagStores || bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection;
              const result = await pushTagDiffToStores(product, currentTags, nextTags, false, undefined, rowStoreSelection);
              if (result.ok) pushedStyles.push(product.style_number);
              else failures.push(...result.failures);
            }
          } else if (bulkPushMode === "price") {
            const price = bulkPriceForProduct(product);
            const retail = Number(price.retail);
            const wholesale = Number(price.wholesale);
            const hasRetail = Number.isFinite(retail) && retail > 0;
            const hasWholesale = Number.isFinite(wholesale) && wholesale > 0;
            if (!hasRetail && !hasWholesale) {
              failures.push(`${product.style_number}: enter retail or wholesale`);
              continue;
            }
            const result = await pushSavedPriceItem({
              product,
              retail: hasRetail ? retail.toFixed(2) : "",
              wholesale: hasWholesale ? wholesale.toFixed(2) : "",
              faire: hasWholesale ? formatExpectedFairePrice(wholesale) : "",
              faire_im: hasWholesale ? formatExpectedFairePrice(wholesale) : "",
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
            const result = await pushSavedCustomLabelItem({ product, label: selectedValue, key: bulkGoogleLabelKey });
            if (result.ok) pushedStyles.push(product.style_number);
            else failures.push(...result.failures);
          }
        } catch (err: any) {
          failures.push(`${product.style_number}: ${err?.message || "Push failed"}`);
        }
      }
      if (failures.length === 0) {
        const skippedNote = bulkPushMode === "status" && skippedStatusStores ? ` (${skippedStatusStores} non-draft store statuses skipped)` : "";
        const priceDetailText = bulkPushMode === "price" && pricePushDetails.length ? "\n" + pricePushDetails.join("\n") : "";
        if (bulkPushMode === "price" && pushedStyles.length > 0) fetchProducts({ preserveScroll: true });
        triggerToast("Pushed " + pushedStyles.length + " selected style" + (pushedStyles.length === 1 ? "" : "s") + " to Shopify" + skippedNote + priceDetailText, "success", "Bulk Push Success");
        setShowBulkPushModal(false);
      } else if (pushedStyles.length === 0) {
        triggerToast("Bulk push failed:\n" + failures.join("\n"), "error", "Bulk Push Failed");
      } else {
        const priceDetailText = bulkPushMode === "price" && pricePushDetails.length ? "\n" + pricePushDetails.join("\n") : "";
        triggerToast("Pushed " + pushedStyles.length + "; " + failures.length + " issue" + (failures.length === 1 ? "" : "s") + priceDetailText + "\n" + failures.join("\n"), "warning", "Bulk Push Status");
      }
    } finally {
      finishBulkPush();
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
    if (singleEditMode === "tags") {
      if (bulkTagPushTarget === "googleLabel") return Boolean(singleEditValueForProduct(product) || bulkRemoveTagValue.trim());
      if (bulkRowRemoveAllTags[product.style_number] || bulkRemoveTagValue.trim() || (bulkRowRemoveTagValues[product.style_number] || "").trim()) return true;
    }
    if (singleEditMode === "publishChannels") return hasShopifyStoreLink(product) && selectedSalesChannelCount() > 0;
    if (singleEditMode === "notes") return true;
    if (singleEditMode === "overview" || singleEditMode === "work" || singleEditMode === "access" || singleEditMode === "analytics" || singleEditMode === "taskTracker" || singleEditMode === "internalTags" || singleEditMode === "sheetNote") return true;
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
        fetchProducts({ preserveScroll: true });
      } else {
        triggerToast(result.failures.join("\n") || "No stores pushed", "error", "Edit Section");
      }
    } finally {
      setBulkPushing(false);
    }
  }

  async function pushSingleEditToShopify(product: Product) {
    if (singleEditMode === "price" && !canEditPrice) return;
    if (!hasSingleEditValueForProduct(product)) {
      triggerToast("Select a value for this style", "warning", "Edit Section");
      return;
    }
    const selectedValue = singleEditValueForProduct(product);
    let tagStores: string[] | null = null;
    if (singleEditMode === "tags" && bulkTagPushTarget === "tags") {
      const presetStore = bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection;
      tagStores = await requestTagStoreSelection(
        [product],
        `Push tags for ${product.style_number}`,
        presetStore === "all" ? [] : [presetStore],
      );
      if (!tagStores) return;
    }
    setBulkPushing(true);
    try {
      let failures: string[] = [];
      let pushed = false;
      let detail = "";
      let pushedTagValue: string | null = null;

      if (singleEditMode === "tags") {
        if (bulkTagPushTarget === "googleLabel") {
          const googleLabelRemoveKeys = new Set(parseTagList(bulkRemoveTagValue).map(tagKey));
          const currentLabel = getCustomLabelValue(product, bulkGoogleLabelKey);
          const shouldRemoveCurrentLabel = Boolean(currentLabel && googleLabelRemoveKeys.has(tagKey(currentLabel)));
          const selectedIsRemoveOnly = Boolean(selectedValue && googleLabelRemoveKeys.has(tagKey(selectedValue)));
          const labelToPush = shouldRemoveCurrentLabel ? "" : (selectedIsRemoveOnly ? "" : selectedValue);
          if (!shouldRemoveCurrentLabel && !labelToPush) {
            triggerToast("No Google Label change queued for this style", "info", "Edit Section");
            return;
          }
          const result = await pushSavedCustomLabelItem({ product, label: labelToPush, key: bulkGoogleLabelKey });
          pushed = result.ok;
          failures = result.failures;
        } else {
          const currentTags = parseTagList(product.current_target_tags);
          const selectedTags = parseTagList(selectedValue);
          const removeTags = parseTagList([bulkRemoveTagValue, bulkRowRemoveTagValues[product.style_number] || ""].join(", "));
          const removeKeys = new Set(removeTags.map(tagKey));
          const removeAllForRow = Boolean(bulkRowRemoveAllTags[product.style_number]);
          const rowStoreSelection = tagStores || bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection;
          const nextTags = removeAllForRow
            ? []
            : parseTagList([...currentTags, ...selectedTags].join(", ")).filter(tag => !removeKeys.has(tagKey(tag)));
          pushedTagValue = nextTags.join(", ");
          const result = await pushTagDiffToStores(product, currentTags, nextTags, false, undefined, rowStoreSelection);
          pushed = result.ok;
          failures = result.failures;
        }
      } else if (singleEditMode === "price") {
        const price = bulkPriceForProduct(product);
        const retail = Number(price.retail);
        const wholesale = Number(price.wholesale);
        const hasRetail = Number.isFinite(retail) && retail > 0;
        const hasWholesale = Number.isFinite(wholesale) && wholesale > 0;
        if (!hasRetail && !hasWholesale) {
          failures = [`${product.style_number}: enter retail or wholesale`];
        } else {
          const result = await pushSavedPriceItem({
            product,
            retail: hasRetail ? retail.toFixed(2) : "",
            wholesale: hasWholesale ? wholesale.toFixed(2) : "",
            faire: hasWholesale ? formatExpectedFairePrice(wholesale) : "",
            faire_im: hasWholesale ? formatExpectedFairePrice(wholesale) : "",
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
        const result = await pushSavedCustomLabelItem({ product, label: selectedValue, key: bulkGoogleLabelKey });
        pushed = result.ok;
        failures = result.failures;
      }

      if (pushed && failures.length === 0) {
        triggerToast(`Pushed ${product.style_number} to Shopify${detail ? `\n${detail}` : ""}`, "success", "Edit Section");
        if (singleEditMode === "tags" && bulkTagPushTarget === "tags" && pushedTagValue !== null) {
          setBulkPushValue(pushedTagValue);
          applyLocalTagsToState(product.style_number, pushedTagValue || "");
          setSavedTagQueue(prev => {
            const next = { ...prev };
            delete next[product.style_number];
            return next;
          });
          setBulkRemoveTagValue("");
          setBulkRowRemoveTagValues(prev => {
            const next = { ...prev };
            delete next[product.style_number];
            return next;
          });
          setBulkRowRemoveAllTags(prev => {
            const next = { ...prev };
            delete next[product.style_number];
            return next;
          });
          await commitLocalTagsNow(product.style_number, pushedTagValue);
          await fetchProducts({ preserveScroll: true });
          applyLocalTagsToState(product.style_number, pushedTagValue);
        } else if (singleEditMode === "price") fetchProducts({ preserveScroll: true });
        openNextSingleEditSection(product.style_number);
      } else if (pushed) {
        triggerToast(`Pushed ${product.style_number} with issues${detail ? `\n${detail}` : ""}\n${failures.join("\n")}`, "warning", "Edit Section");
        if (singleEditMode === "tags" && bulkTagPushTarget === "tags") fetchProducts({ preserveScroll: true });
        if (singleEditMode === "price") fetchProducts({ preserveScroll: true });
        openNextSingleEditSection(product.style_number);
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
    const res = await api.getDailySold(style, windowDays(window), false) as any;
    if (res?.error) throw new Error(res.error);
    return normalizeDailySold(res?.daily || [], windowDays(window));
  }

  async function loadLiveReturns(style: string, window: ViewWindow, expectedTotal?: number | null) {
    const res = await api.getDailyReturns(style, windowDays(window)) as any;
    return normalizeDailyReturns(res?.daily || [], windowDays(window), expectedTotal);
  }
  async function openGraph(style: string, type: "views" | "sold" | "returns" = "views", product?: Product) {
    if (!canFeature("all") || !auth.canSubEditGraphs("products")) return;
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
    if (key === "total_inventory") {
      if (sortKey === key) setSortDir(d => d === "desc" ? "asc" : "desc");
      else { setSortKey(key); setSortDir("desc"); }
      setPage(1);
      return;
    }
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
    if (!canFeature("all") || !auth.canSubEditPushEditTags("products")) return;
    const existingTimer = tagLocalSaveTimers.current[styleNumber];
    if (existingTimer) window.clearTimeout(existingTimer);
    tagLocalSaveTimers.current[styleNumber] = window.setTimeout(() => {
      void api.updateLocalTags(styleNumber, tagsString).catch(e => {
        console.warn("Failed to save local tag draft", e);
      });
    }, 700);
  }

  function applyLocalTagsToState(styleNumber: string, tagsString: string) {
    setProducts(prev => prev.map(product => product.style_number === styleNumber ? { ...product, current_target_tags: tagsString } : product));
    setSelectedBulkProductMap(prev => {
      const existing = prev[styleNumber];
      if (!existing) return prev;
      return { ...prev, [styleNumber]: { ...existing, current_target_tags: tagsString } };
    });
  }

  async function commitLocalTagsNow(styleNumber: string, tagsString: string) {
    if (!canFeature("all") || !auth.canSubEditPushEditTags("products")) return;
    const existingTimer = tagLocalSaveTimers.current[styleNumber];
    if (existingTimer) {
      window.clearTimeout(existingTimer);
      delete tagLocalSaveTimers.current[styleNumber];
    }
    applyLocalTagsToState(styleNumber, tagsString);
    try {
      await api.updateLocalTags(styleNumber, tagsString);
    } catch (e) {
      console.warn("Failed to save local tag update", e);
    }
  }
  const handleAddTagToProduct = async (product: any, newTag: string) => {
    if (!canFeature("all") || !auth.canSubEditPushEditTags("products")) return;
    const cleanTag = newTag.trim();
    if (!cleanTag) return;
    const currentTags = parseTagList(product.current_target_tags);
    if (currentTags.some(t => t.toLowerCase() === cleanTag.toLowerCase())) {
      return; // Already exists
    }
    const updatedTagsList = [...currentTags, cleanTag];
    const newTagsString = updatedTagsList.join(", ");
    applyLocalTagsToState(product.style_number, newTagsString);
    queueTagEdit(product, newTagsString);
    saveLocalTagsInBackground(product.style_number, newTagsString);
  };

  const handleRemoveTagFromProduct = async (product: any, tagToRemove: string) => {
    if (!canFeature("all") || !auth.canSubEditPushEditTags("products")) return;
    const currentTags = parseTagList(product.current_target_tags);
    const updatedTagsList = currentTags.filter(t => t.toLowerCase() !== tagToRemove.toLowerCase());
    const newTagsString = updatedTagsList.join(", ");
    applyLocalTagsToState(product.style_number, newTagsString);
    queueTagEdit(product, newTagsString);
    saveLocalTagsInBackground(product.style_number, newTagsString);
  };

  async function logProductSyncEvent(
    product: Product,
    actionType: "Price" | "Tags" | "Google Label",
    syncFields: Partial<Record<ProductSyncField, string | number | string[]>>,
    storeResults: ProductSyncStoreResult[],
  ) {
    if (!storeResults.length) return;
    const synced = storeResults.filter(result => result.status === "synced").length;
    const issues = storeResults.filter(result => result.status !== "synced");
    const primaryAdminLink = product.wdo_admin_link || product.tdo_admin_link || product.im_admin_link || product.kos_admin_link || "";
    try {
      await api.logPushHistoryEntry({
        style_number: product.style_number,
        admin_link: primaryAdminLink,
        action_type: actionType,
        status: issues.length === 0 ? "done" : "failed",
        store: storeResults.map(result => result.store).join(","),
        result_message: `${synced} of ${storeResults.length} stores synced${issues.length ? `; ${issues.length} need attention` : ""}`,
        sync_fields: syncFields,
        store_results: storeResults,
      });
    } catch (error) {
      console.error("Failed to log product sync event", error);
    }
  }

  function closeTagStorePrompt(stores: string[] | null) {
    const resolve = tagStorePromptResolver.current;
    tagStorePromptResolver.current = null;
    setTagStorePrompt(null);
    resolve?.(stores);
  }

  function requestTagStoreSelection(
    targetProducts: Product[],
    title: string,
    initial: readonly string[] = [],
  ): Promise<string[] | null> {
    const stores = STORES.map(store => ({
      key: store,
      label: STORE_LABELS[store],
      styleCount: targetProducts.filter(product => availableShopifyStores(product).includes(store)).length,
      totalStyles: targetProducts.length,
    })).filter(store => store.styleCount > 0);
    if (!stores.length) {
      triggerToast("No connected Shopify store found for this push", "warning", "Select Store");
      return Promise.resolve(null);
    }
    const selected: Record<string, boolean> = {};
    const preset = initial.filter(store => stores.some(item => item.key === store));
    if (preset.length) preset.forEach(store => { selected[store] = true; });
    else if (stores.length === 1) selected[stores[0].key] = true;
    return new Promise(resolve => {
      tagStorePromptResolver.current = resolve;
      setTagStorePrompt({ title, stores, selected });
    });
  }

  async function pushTagDiffToStores(
    product: Product,
    originalTags: string[],
    currentTags: string[],
    allowFullAddWhenUnchanged = false,
    onProgress?: (done: number, total: number, label: string, succeeded?: boolean) => void,
    storeSelection: BulkTagStoreSelection | readonly string[] = "all",
  ): Promise<{ ok: boolean; failures: string[]; pushedStores: string[] }> {
    let { added, removed } = diffTags(originalTags, currentTags);
    if (!added.length && !removed.length && allowFullAddWhenUnchanged) {
      added = currentTags;
    }
    if (!added.length && !removed.length) {
      return { ok: false, failures: [`${product.style_number}: no tag edits to push`], pushedStores: [] };
    }

    const requestedStores = Array.isArray(storeSelection) ? storeSelection : null;
    const expectedStores = STORES.filter(store =>
      requestedStores ? requestedStores.includes(store) : (storeSelection === "all" || storeSelection === store)
    );
    const stores = expectedStores.filter(store =>
      (!!(product as any)[`${store}_product_id`] || !!(product as any)[`${store}_admin_link`])
    );
    const storeResults: ProductSyncStoreResult[] = expectedStores
      .filter(store => !stores.includes(store))
      .map(store => ({ store, status: "missing", fields: ["tags"], message: "Product is not connected to this store" }));
    if (!stores.length) {
      const target = requestedStores
        ? requestedStores.map(store => STORE_LABELS[store] || store).join(", ")
        : storeSelection === "all" ? "Shopify" : STORE_LABELS[storeSelection as string];
      await logProductSyncEvent(product, "Tags", { tags: added }, storeResults);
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
        storeSucceeded = true;
        pushedStores.push(STORE_LABELS[store]);
        storeResults.push({ store, status: "synced", fields: ["tags"] });
      } catch (err: any) {
        const errorMsg = formatShopifyPushIssue(err);
        failures.push(`${product.style_number} ${STORE_LABELS[store]}: ${errorMsg}`);
        storeResults.push({ store, status: "failed", fields: ["tags"], message: errorMsg });
      } finally {
        processedStores += 1;
        onProgress?.(processedStores, stores.length, STORE_LABELS[store], storeSucceeded);
      }
    }
    await logProductSyncEvent(product, "Tags", { tags: added }, storeResults);
    return { ok: failures.length === 0, failures, pushedStores };
  }

  const handlePushTagsToShopify = async (styleNumber: string, customTagsString?: string, originalTagsOverride?: string[]) => {
    const product = products.find(p => p.style_number === styleNumber);
    if (!product) return;
    const queued = savedTagQueue[styleNumber];
    const tagList = customTagsString !== undefined ? parseTagList(customTagsString) : (queued?.currentTags ?? parseTagList(product.current_target_tags));
    const originalTags = originalTagsOverride ?? queued?.originalTags ?? parseTagList(product.current_target_tags);
    if (!tagList.length && !originalTags.length) { triggerToast("Add at least one tag before pushing", "info"); return; }
    const storeSelection = await requestTagStoreSelection([product], `Push tags for ${styleNumber}`);
    if (!storeSelection) return;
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
      }, storeSelection);
      const successes = result.pushedStores;
      const failures = result.failures.map(f => f.replace(`${styleNumber} `, ""));
      if (failures.length === 0) {
        setSavedTagQueue(prev => {
          const next = { ...prev };
          delete next[styleNumber];
          return next;
        });
        const nextTagsString = tagList.join(", ");
        await commitLocalTagsNow(styleNumber, nextTagsString);
        await fetchProducts({ preserveScroll: true });
        applyLocalTagsToState(styleNumber, nextTagsString);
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
    const storeSelection = await requestTagStoreSelection(
      items.map(item => item.product),
      items.length === 1 ? `Push tags for ${items[0].product.style_number}` : `Push tags for ${items.length} styles`,
    );
    if (!storeSelection) return;
    setPushingTagStyle("__bulk__");
    setTagPushStats({ total: items.length, pushed: 0, failed: 0 });
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    let skippedStatusStores = 0;
    try {
      for (const item of items) {
        setPushingTagStyle(item.product.style_number);
        const result = await pushTagDiffToStores(item.product, item.originalTags, item.currentTags, false, undefined, storeSelection);
        if (result.ok) {
          pushedStyles.push(item.product.style_number);
          removeSavedTag(item.product.style_number);
          await commitLocalTagsNow(item.product.style_number, item.currentTags.join(", "));
          setTagPushStats(stats => ({ ...stats, pushed: stats.pushed + 1 }));
        } else {
          failures.push(...result.failures);
          setTagPushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (pushedStyles.length > 0) {
        fetchProducts({ preserveScroll: true });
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

  function getCustomLabelValue(p: Product, key: GoogleLabelKey = "custom_label_0"): string {
    const field = key.replace("custom_label_", "google_shopping_label_");
    return String((p as any)[field] ?? "").trim();
  }

  function getRowCustomLabelDraft(p: Product, key: GoogleLabelKey = "custom_label_0"): string {
    const draftId = customLabelDraftId(p.style_number, key);
    return rowCustomLabelDrafts[draftId] ?? savedCustomLabelQueue[draftId]?.label ?? getCustomLabelValue(p, key);
  }

  function updateRowCustomLabelDraft(p: Product, value: string, key: GoogleLabelKey = "custom_label_0") {
    setRowCustomLabelDrafts(prev => ({ ...prev, [customLabelDraftId(p.style_number, key)]: value }));
  }
  function saveRowCustomLabel(p: Product, key: GoogleLabelKey = "custom_label_0") {
    const field = key.replace("custom_label_", "google_shopping_label_");
    const draftId = customLabelDraftId(p.style_number, key);
    const original = getCustomLabelValue(p, key);
    const nextLabel = getRowCustomLabelDraft(p, key).trim();
    if (nextLabel === original) {
      removeSavedCustomLabel(p.style_number, key);
      setRowCustomLabelDrafts(prev => {
        const next = { ...prev };
        delete next[draftId];
        return next;
      });
      triggerToast(`No ${field} change for ${p.style_number}`, "info", "No Change");
      return;
    }
    setSavedCustomLabelQueue(prev => ({
      ...prev,
      [draftId]: { product: { ...p, [field]: nextLabel } as Product, label: nextLabel, key },
    }));
    triggerToast(nextLabel ? `Saved ${field} edit for ${p.style_number}` : `Cleared ${field} for ${p.style_number}`, "success", nextLabel ? "Label Saved" : "Label Cleared");
  }

  function revertRowCustomLabel(p: Product, key: GoogleLabelKey = "custom_label_0") {
    const field = key.replace("custom_label_", "google_shopping_label_");
    setRowCustomLabelDrafts(prev => {
      const next = { ...prev };
      delete next[customLabelDraftId(p.style_number, key)];
      return next;
    });
    removeSavedCustomLabel(p.style_number, key);
    triggerToast(`Reverted ${p.style_number} ${field} edit`, "info", "Label Reverted");
  }

  function removeSavedCustomLabel(styleNumber: string, key: GoogleLabelKey = "custom_label_0") {
    const draftId = customLabelDraftId(styleNumber, key);
    setSavedCustomLabelQueue(prev => {
      const next = { ...prev };
      delete next[draftId];
      return next;
    });
  }

  async function pushSavedCustomLabelItem(item: SavedCustomLabelItem, storeSelection?: readonly string[]): Promise<{ ok: boolean; failures: string[] }> {
    const p = item.product;
    const label = item.label.trim();
    const labelKey = (item.key || "custom_label_0") as GoogleLabelKey;
    // Keep the cleared field identity in the aggregate Sync Log entry. An empty
    // value alone cannot tell custom_label_0 apart from the other Google labels.
    const previousLabel = getCustomLabelValue(p, labelKey).trim();
    const syncLogLabel = `__google_label_change__:${labelKey}:${JSON.stringify({ from: previousLabel, to: label })}`;
    const expectedStores: PushStore[] = (["tdo", "wdo", "kos", "im"] as PushStore[]).filter(store =>
      !storeSelection || storeSelection.includes(store)
    );
    const stores = expectedStores.filter(store =>
      Boolean((p as any)[`${store}_admin_link`])
    ) as PushStore[];
    const storeResults: ProductSyncStoreResult[] = expectedStores
      .filter(store => !stores.includes(store))
      .map(store => ({ store, status: "missing", fields: ["google_label"], message: "Product is not connected to this store" }));
    if (stores.length === 0) {
      const target = storeSelection?.length
        ? storeSelection.map(store => STORE_LABELS[store] || store).join(", ")
        : "Shopify";
      await logProductSyncEvent(p, "Google Label", { google_label: syncLogLabel }, storeResults);
      return { ok: false, failures: [`${p.style_number}: no ${target} store link found`] };
    }

    const failures: string[] = [];
    for (const store of stores) {
      try {
        await api.pushCustomGoogleLabel({
          style_number: p.style_number,
          admin_link: (p as any)[`${store}_admin_link`] || "",
          label,
          store,
          key: labelKey,
        }) as any;
        storeResults.push({ store, status: "synced", fields: ["google_label"] });
      } catch (err: any) {
        const message = formatShopifyPushIssue(err);
        failures.push(`${STORE_LABELS[store]} (Error: ${message})`);
        storeResults.push({ store, status: "failed", fields: ["google_label"], message });
      }
    }
    await logProductSyncEvent(p, "Google Label", { google_label: syncLogLabel }, storeResults);
    return { ok: failures.length === 0, failures };
  }

  async function pushSavedCustomLabelsToShopify() {
    const items = Object.values(savedCustomLabelQueue);
    if (items.length === 0) return;
    const selectedStores = STORES.filter(store => customLabelPushStores[store]);
    if (!selectedStores.length) {
      triggerToast("Select a store before pushing", "warning", "Select Store");
      return;
    }
    setPushingCustomLabelStyle("__bulk__");
    setCustomLabelPushStats({ total: items.length, pushed: 0, failed: 0 });
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    let skippedStatusStores = 0;
    try {
      for (const item of items) {
        setPushingCustomLabelStyle(item.product.style_number);
        const result = await pushSavedCustomLabelItem(item, selectedStores);
        const labelKey = (item.key || "custom_label_0") as GoogleLabelKey;
        const field = labelKey.replace("custom_label_", "google_shopping_label_");
        if (result.ok) {
          pushedStyles.push(item.product.style_number);
          removeSavedCustomLabel(item.product.style_number, labelKey);
          setRowCustomLabelDrafts(prev => { const next = { ...prev }; delete next[customLabelDraftId(item.product.style_number, labelKey)]; return next; });
          setProducts(prev => prev.map(p => p.style_number === item.product.style_number ? ({ ...p, [field]: item.label, ...(labelKey === "custom_label_0" ? { custom_google_label: item.label } : {}) } as Product) : p));
          setCustomLabelPushStats(stats => ({ ...stats, pushed: stats.pushed + 1 }));
        } else {
          failures.push(...result.failures);
          setCustomLabelPushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (failures.length === 0) {
        triggerToast(`Pushed ${pushedStyles.length} Google Label update${pushedStyles.length === 1 ? "" : "s"}.`, "success", "Google Label Push Success");
      } else if (pushedStyles.length === 0) {
        triggerToast(`Failed to push Google Labels:\n${failures.join("\n")}`, "error", "Google Label Push Failed");
      } else {
        triggerToast(`Pushed ${pushedStyles.length} Google Label update${pushedStyles.length === 1 ? "" : "s"}; ${failures.length} failed:\n${failures.join("\n")}`, "warning", "Google Label Push Status");
      }
    } finally {
      setPushingCustomLabelStyle(null);
    }
  }

  async function clearGoogleLabelFromSelectedStyles(key: GoogleLabelKey) {
    if (selectedBulkProducts.length === 0 || clearingSelectedGoogleLabels) return;

    const labelField = GOOGLE_LABEL_TABLE_FIELDS.find(field => field.key === key);
    if (!labelField) return;

    // Once confirmed, do not keep the page locked while Shopify updates run.
    setClearSelectedGoogleLabelKey(null);
    setClearingSelectedGoogleLabels(true);
    setPushingCustomLabelStyle("__clear_selected_labels__");
    triggerToast(
      `Removing ${labelField.field} from the selected styles in the background.`,
      "info",
      "Google Label Removal"
    );
    const cleared = new Set<string>();
    const failures: string[] = [];

    try {
      for (const product of selectedBulkProducts) {
        if (!getCustomLabelValue(product, key).trim()) continue;

        const result = await pushSavedCustomLabelItem({ product, label: "", key });
        const updateId = customLabelDraftId(product.style_number, key);
        if (result.ok) {
          cleared.add(updateId);
        } else {
          failures.push(`${product.style_number} ${labelField.field}: ${result.failures.join(", ")}`);
        }
      }

      if (cleared.size > 0) {
        setProducts(prev => prev.map(product => {
          const next = { ...product } as Product;
          if (cleared.has(customLabelDraftId(product.style_number, key))) {
            (next as any)[labelField.field] = "";
            if (key === "custom_label_0") (next as any).custom_google_label = "";
          }
          return next;
        }));
        setSavedCustomLabelQueue(prev => {
          const next = { ...prev };
          cleared.forEach(id => delete next[id]);
          return next;
        });
        setRowCustomLabelDrafts(prev => {
          const next = { ...prev };
          cleared.forEach(id => delete next[id]);
          return next;
        });
      }

      if (failures.length === 0) {
        triggerToast(`Removed ${labelField.field} from ${selectedBulkProducts.length} selected style${selectedBulkProducts.length === 1 ? "" : "s"}.`, "success", "Google Label Removed");
      } else if (cleared.size === 0) {
        triggerToast(`Could not remove ${labelField.field}:\n${failures.join("\n")}`, "error", "Google Label Removal Failed");
      } else {
        triggerToast(`Removed ${cleared.size} label${cleared.size === 1 ? "" : "s"}; ${failures.length} update${failures.length === 1 ? "" : "s"} failed.`, "warning", "Google Label Removal Status");
      }
    } finally {
      setPushingCustomLabelStyle(null);
      setClearingSelectedGoogleLabels(false);
      setClearSelectedGoogleLabelKey(null);
    }
  }


  async function pushRowCustomLabelToShopify(p: Product, key: GoogleLabelKey = "custom_label_0") {
    const item = savedCustomLabelQueue[customLabelDraftId(p.style_number, key)];
    const field = key.replace("custom_label_", "google_shopping_label_");
    if (!item) {
      triggerToast(`Save ${p.style_number} ${field} before pushing`, "warning", "Save Required");
      return;
    }
    const draft = getRowCustomLabelDraft(p, key).trim();
    if (draft !== item.label) {
      triggerToast(`Save the latest ${field} edit for ${p.style_number} before pushing`, "warning", "Save Required");
      return;
    }
    setPushingCustomLabelStyle(p.style_number);
    try {
      const result = await pushSavedCustomLabelItem(item);
      if (result.ok) {
        removeSavedCustomLabel(p.style_number, key);
        setRowCustomLabelDrafts(prev => { const next = { ...prev }; delete next[customLabelDraftId(p.style_number, key)]; return next; });
        setProducts(prev => prev.map(product => product.style_number === p.style_number ? ({ ...product, [field]: item.label, ...(key === "custom_label_0" ? { custom_google_label: item.label } : {}) } as Product) : product));
        triggerToast(`Pushed ${field} for ${p.style_number} to Shopify`, "success", "Push Success");
        fetchProducts({ preserveScroll: true });
      } else {
        triggerToast(`Failed to push ${field} for ${p.style_number}:\n${result.failures.join("\n")}`, "error", "Push Failed");
      }
    } finally {
      setPushingCustomLabelStyle(null);
    }
  }
  function applyDatePreset(preset: Exclude<typeof datePreset, null | "custom">) {
    // 30d/60d/90d only choose the Sold / Views / Returns window; they no longer hide products by created date.
    if (preset === "30d" || preset === "60d" || preset === "90d") {
      setDateFrom(""); setDateTo("");
      setDatePreset(preset);
      return;
    }
    const now = new Date();
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    let from = "", to = fmt(now);
    if (preset === "24h") { const d = new Date(now); d.setDate(d.getDate() - 1); from = fmt(d); }
    else if (preset === "7d") { const d = new Date(now); d.setDate(d.getDate() - 6); from = fmt(d); }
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

  function getWholesalePriceDiffStatus(p: Product): {
    status: "synced" | "mismatch" | "none";
    label: string;
    title: string;
    explanation: string;
    action: string;
    storeValues: { label: string; value: number | null }[];
    wdoPrice: number | null;
    kosPrice: number | null;
    imPrice: number | null;
    mismatchStores: string[];
  } {
    const wdoRaw = Number((p as any).wdo_price);
    const kosRaw = Number((p as any).kos_price);
    const imRaw = Number((p as any).im_price);

    const wdo = Number.isFinite(wdoRaw) && wdoRaw > 0 ? wdoRaw : null;
    const kos = Number.isFinite(kosRaw) && kosRaw > 0 ? kosRaw : null;
    const im = Number.isFinite(imRaw) && imRaw > 0 ? imRaw : null;

    const active: { store: string; label: string; price: number }[] = [];
    if (wdo !== null) active.push({ store: "WDO", label: "WDO", price: wdo });
    if (kos !== null) active.push({ store: "KOS", label: "KOS", price: kos });
    if (im !== null) active.push({ store: "IM", label: "IM", price: im });

    const storeValues = [
      { label: "WDO", value: wdo },
      { label: "KOS", value: kos },
      { label: "IM", value: im },
    ];
    const priceGroups = new Map<number, string[]>();
    active.forEach(item => priceGroups.set(item.price, [...(priceGroups.get(item.price) || []), item.label]));
    const priceSummary = Array.from(priceGroups.entries())
      .map(([price, labels]) => `${readableList(labels)} ${labels.length === 1 ? "shows" : "show"} $${price.toFixed(2)}`)
      .join(". ");
    const missingStores = storeValues.filter(store => store.value === null).map(store => store.label);
    const missingSummary = missingStores.length
      ? `${readableList(missingStores)} ${missingStores.length === 1 ? "has" : "have"} no wholesale price.`
      : "";
    const details = { storeValues, wdoPrice: wdo, kosPrice: kos, imPrice: im };

    if (active.length === 0) {
      return {
        ...details,
        status: "none",
        label: "-",
        title: "No wholesale prices are available",
        explanation: "WDO, KOS, and IM have not reported a wholesale price.",
        action: "Add a wholesale price to compare the stores.",
        mismatchStores: [],
      };
    }

    if (active.length === 1) {
      return {
        ...details,
        status: "synced",
        label: "Synced",
        title: "Only one wholesale price is available",
        explanation: `${priceSummary}. ${missingSummary}`,
        action: "Add the missing wholesale prices to complete the comparison.",
        mismatchStores: [],
      };
    }

    const firstPrice = active[0].price;
    const allEqual = active.every(item => Math.abs(item.price - firstPrice) < 0.001);

    if (allEqual) {
      return {
        ...details,
        status: "synced",
        label: "Synced",
        title: "Wholesale prices match",
        explanation: `${priceSummary}.${missingSummary ? ` ${missingSummary}` : ""}`,
        action: missingStores.length ? "Add the missing wholesale prices to complete the comparison." : "No action is needed.",
        mismatchStores: [],
      };
    }

    const priceCounts = new Map<number, number>();
    for (const item of active) {
      priceCounts.set(item.price, (priceCounts.get(item.price) || 0) + 1);
    }

    let majorityPrice: number | null = null;
    let maxCount = 0;
    for (const [price, count] of priceCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        majorityPrice = price;
      }
    }

    const mismatchStores: string[] = [];
    if (maxCount > 1 && majorityPrice !== null) {
      for (const item of active) {
        if (Math.abs(item.price - majorityPrice) >= 0.001) {
          mismatchStores.push(item.label);
        }
      }
    } else {
      for (const item of active) {
        mismatchStores.push(item.label);
      }
    }

    let labelStr = "";
    if (mismatchStores.length === 1) {
      labelStr = `${mismatchStores[0]} Mismatch`;
    } else if (mismatchStores.length > 1 && mismatchStores.length < active.length) {
      labelStr = `${mismatchStores.join("/")} Mismatch`;
    } else {
      labelStr = "Mismatch";
    }

    return {
      ...details,
      status: "mismatch",
      label: labelStr,
      title: "Wholesale prices do not match",
      explanation: `${priceSummary}.${missingSummary ? ` ${missingSummary}` : ""}`,
      action: "Update the wholesale price to correct the store differences.",
      mismatchStores,
    };
  }

  function buildIssueStoreComparison(p: Product): Record<(typeof ISSUE_COMPARE_STORES)[number]["key"], { price: IssueMetricCellModel; inventory: IssueMetricCellModel; availability: IssueMetricCellModel }> {
    const tdoInventory = readStoreInventory(p, "tdo");
    // Wholesale prices are never compared to TDO retail; they only need to agree with each other.
    const wholesalePrices = getWholesalePriceDiffStatus(p);
    const comparison = {} as Record<(typeof ISSUE_COMPARE_STORES)[number]["key"], { price: IssueMetricCellModel; inventory: IssueMetricCellModel; availability: IssueMetricCellModel }>;

    const wholesaleBase = getWholesalePrice(p);
    const wdoBase = readStorePrice(p, "wdo") ?? wholesaleBase;
    const expectedFairePrice = getExpectedFairePrice(wdoBase);
    for (const store of ISSUE_COMPARE_STORES) {
      const reference = store.key === "tdo";
      const faire = isFaireStore(store.key);
      const price = readStorePrice(p, store.key);
      const listing = storeAvailabilityLabel(p, store.key);
      const notListed = listing.text === "Not listed";
      // Faire data arrives from a background sync; a listed style with nothing stored yet is "waiting", not "missing".
      const awaitingFaireSync = faire && !notListed;
      const missingCell = (listedText: string, listedNote: string): IssueMetricCellModel =>
        awaitingFaireSync ? { text: "Not synced", tone: "reference", note: "Waiting for Faire sync", syncNote: null }
          : notListed ? { text: "Not listed", tone: "missing", note: `Not listed on ${store.label}`, syncNote: null }
            : { text: listedText, tone: "missing", note: listedNote, syncNote: null };
      const otherWholesale = wholesalePrices.storeValues
        .filter(v => v.label !== store.label)
        .map(v => v.value)
        .filter((v): v is number => v !== null);
      const otherPrices = [...new Set(otherWholesale.map(v => `$${v.toFixed(2)}`))].join(" / ");
      const priceDiffers = (price: number) => ({
        text: `$${price.toFixed(2)}`,
        tone: "mismatch" as const,
        syncNote: null,
        note: faire
          ? (expectedFairePrice !== null ? `WDO + 15%: $${expectedFairePrice.toFixed(2)}` : "Differs from WDO + 15%")
          : (otherPrices ? `Other wholesale stores: ${otherPrices}` : "Differs from other wholesale stores"),
      });
      const priceCell: IssueMetricCellModel = price === null
        ? missingCell("No price", `Listed on ${store.label}, but no price found`)
        : reference
          ? { text: `$${price.toFixed(2)}`, tone: "neutral", note: null, syncNote: "Synced" }
          : (faire ? !isFairePriceSynced(price, wdoBase) : wholesalePrices.mismatchStores.includes(store.label))
            ? priceDiffers(price)
            : { text: `$${price.toFixed(2)}`, tone: "neutral", note: null, syncNote: "Synced" };

      const inventory = readStoreInventory(p, store.key);
      const inventoryCell: IssueMetricCellModel = inventory === null
        ? missingCell("No stock data", `Listed on ${store.label}, but stock not reported`)
        : reference
          ? { text: inventory.toLocaleString(), tone: "neutral", note: null, syncNote: "Synced" }
          : tdoInventory !== null && inventory === tdoInventory
            ? { text: inventory.toLocaleString(), tone: "neutral", note: null, syncNote: "Synced" }
            : { text: inventory.toLocaleString(), tone: "mismatch", syncNote: null, ...inventoryMismatchReason(p, store.key, store.label) };

      const available = storeIsAvailable(p, store.key);
      const availability = storeAvailabilityLabel(p, store.key);
      comparison[store.key] = {
        price: priceCell,
        inventory: inventoryCell,
        availability: {
          text: availability.text,
          tone: available ? "available" : "unavailable",
          note: availability.note,
          syncNote: null,
        },
      };
    }

    return comparison;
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
    if (!canEditPrice) return false;
    const normalized = normalizeRowPrices(p);
    if (!normalized) return false;
    const faireText = formatExpectedFairePrice(normalized.wholesale);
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
      faire_im_price: faireText ? Number(faireText) : (p as any).faire_im_price,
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
        faire_im: faireText,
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
    const faire = Number(item.faire);
    setProducts(prev => prev.map(product => product.style_number === styleNumber
      ? ({
        ...product,
        tdo_price: Number.isFinite(retail) && retail > 0 ? retail : product.tdo_price,
        wdo_price: Number.isFinite(wholesale) && wholesale > 0 ? wholesale : (product as any).wdo_price,
        kos_price: Number.isFinite(wholesale) && wholesale > 0 ? wholesale : (product as any).kos_price,
        im_price: Number.isFinite(wholesale) && wholesale > 0 ? wholesale : (product as any).im_price,
        faire_price: Number.isFinite(faire) && faire > 0 ? faire : (product as any).faire_price,
        faire_im_price: Number.isFinite(faire) && faire > 0 ? faire : (product as any).faire_im_price,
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

  type PricePushResult = { ok: boolean; failures: string[]; pushedStores: string[]; skippedStores: string[]; storeResults: ProductSyncStoreResult[] };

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
      return { ok: false, failures: [`${p.style_number}: no edited retail or wholesale price to push`], pushedStores: [], skippedStores: [], storeResults: [] };
    }

    const failures: string[] = [];
    const pushedStores: string[] = [];
    const skippedStores: string[] = [];
    const storeResults: ProductSyncStoreResult[] = [];
    const pushJobs = (["tdo", "wdo", "kos", "im"] as PushStore[]).flatMap(store => {
      const isRetailStore = store === "tdo";
      const field: ProductSyncField = isRetailStore ? "retail" : "wholesale";
      const priceAvailable = isRetailStore ? hasRetail : hasWholesale;
      const rawPrice = isRetailStore ? retail : wholesale;
      const attemptedPrice = Number.isFinite(rawPrice) && rawPrice > 0 ? `$${rawPrice.toFixed(2)}` : "";
      const priceSuffix = attemptedPrice ? ` ${attemptedPrice}` : "";
      const adminLink = (p as any)[`${store}_admin_link`] || "";
      if (!priceAvailable) {
        const wasEdited = isRetailStore ? item.retailEdited : item.wholesaleEdited;
        skippedStores.push(
          wasEdited
            ? `${STORE_LABELS[store]}${priceSuffix} ${isRetailStore ? "retail" : "wholesale"} price unavailable`
            : `${STORE_LABELS[store]} not changed`
        );
        return [];
      }
      if (!adminLink) {
        skippedStores.push(`${STORE_LABELS[store]} ${attemptedPrice} not connected`);
        storeResults.push({ store, status: "missing", fields: [field], message: "Product is not connected to this store" });
        return [];
      }

      const newPrice = rawPrice.toFixed(2);
      return [{ store, adminLink, newPrice, field }];
    });

    await Promise.all(pushJobs.map(async ({ store, adminLink, newPrice, field }) => {
      try {
        await api.pushPrice({
          style_number: p.style_number,
          admin_link: adminLink,
          new_price: newPrice,
          store,
        }) as any;
        pushedStores.push(`${STORE_LABELS[store]} $${newPrice}`);
        storeResults.push({ store, status: "synced", fields: [field] });
      } catch (err: any) {
        const message = formatShopifyPushIssue(err);
        failures.push(`${STORE_LABELS[store]} $${newPrice} (Error: ${message})`);
        storeResults.push({ store, status: "failed", fields: [field], message });
      }
    }));

    await logProductSyncEvent(
      p,
      "Price",
      {
        ...(hasRetail ? { retail: retail.toFixed(2) } : {}),
        ...(hasWholesale ? { wholesale: wholesale.toFixed(2) } : {}),
      },
      storeResults,
    );

    return { ok: pushedStores.length > 0 && failures.length === 0, failures, pushedStores, skippedStores, storeResults };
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
      await logProductSyncEvent(p, "Price", { wholesale: item.faire }, [
        { store: "faire", status: "synced", fields: ["wholesale"] },
      ]);
      return { ok: true, failures: [] };
    } catch (err: any) {
      const message = formatShopifyPushIssue(err);
      await logProductSyncEvent(p, "Price", { wholesale: item.faire }, [
        { store: "faire", status: /not found|no .+ variants|missing/i.test(message) ? "missing" : "failed", fields: ["wholesale"], message },
      ]);
      return { ok: false, failures: [`${p.style_number} Faire: ${message}`] };
    }
  }

  async function pushSavedFaireImPriceItem(item: SavedPriceItem): Promise<{ ok: boolean; failures: string[] }> {
    const p = item.product;
    const retail = Number(item.retail);
    const faireImValue = item.faire_im || item.faire;
    const faireIm = Number(faireImValue);
    if (!Number.isFinite(faireIm) || faireIm <= 0) {
      return { ok: false, failures: [`${p.style_number}: invalid Faire IM price`] };
    }

    try {
      await api.pushFaireImPrice({
        style_number: p.style_number,
        new_price: faireImValue,
        retail_price: Number.isFinite(retail) && retail > 0 ? item.retail : undefined,
      }) as any;
      await logProductSyncEvent(p, "Price", { wholesale: faireImValue }, [
        { store: "faire_im", status: "synced", fields: ["wholesale"] },
      ]);
      return { ok: true, failures: [] };
    } catch (err: any) {
      const message = formatShopifyPushIssue(err);
      await logProductSyncEvent(p, "Price", { wholesale: faireImValue }, [
        { store: "faire_im", status: /not found|no .+ variants|missing/i.test(message) ? "missing" : "failed", fields: ["wholesale"], message },
      ]);
      return { ok: false, failures: [`${p.style_number} Faire IM: ${message}`] };
    }
  }
  async function pushSavedPricesToShopify() {
    if (!canEditPrice) return;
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
        try {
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
        } catch (itemErr: any) {
          console.error("Item push error", itemErr);
          failures.push(`${item.product.style_number}: ${formatShopifyPushIssue(itemErr)}`);
          setPricePushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (pushedStyles.length > 0) {
        fetchProducts({ preserveScroll: true });
      }

      const detailText = pushDetails.length ? `\n${pushDetails.join("\n")}` : "";
      if (failures.length === 0) {
        triggerToast(`Pushed ${pushedStyles.length} Shopify price update${pushedStyles.length === 1 ? "" : "s"}. Faire is separate.${detailText}`, "success", "Shopify Push Success");
      } else if (pushedStyles.length === 0) {
        triggerToast(`Failed to push Shopify prices:\n${failures.join("\n")}`, "error", "Shopify Push Failed");
      } else {
        triggerToast(`Pushed ${pushedStyles.length} Shopify update${pushedStyles.length === 1 ? "" : "s"}; ${failures.length} issue${failures.length === 1 ? "" : "s"}.${detailText}\n${failures.join("\n")}`, "warning", "Shopify Push Status");
      }

      setPushingPriceStyle(null);
      setPricePushTarget(null);

      if (pushedStyles.length > 0) {
        fetchProducts({ preserveScroll: true });
      }
    } finally {
      setPushingPriceStyle(null);
      setPricePushTarget(null);
    }
  }
  async function pushSavedPricesToFaire() {
    if (!canEditPrice) return;
    const items = Object.values(savedPriceQueue);
    if (items.length === 0) return;
    setPricePushTarget("faire");
    setPushingPriceStyle("__faire__");
    setPricePushStats({ total: items.length, pushed: 0, failed: 0 });
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    try {
      for (const item of items) {
        setPushingPriceStyle(item.product.style_number);
        const result = await pushSavedFairePriceItem(item);
        if (result.ok) {
          pushedStyles.push(item.product.style_number);
          commitPushedPrice(item);
          setPricePushStats(stats => ({ ...stats, pushed: stats.pushed + 1 }));
        } else {
          failures.push(...result.failures);
          setPricePushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (pushedStyles.length > 0) {
        fetchProducts({ preserveScroll: true });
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

  async function pushSavedPricesToFaireIm() {
    if (!canEditPrice) return;
    const items = Object.values(savedPriceQueue);
    if (items.length === 0) return;
    setPricePushTarget("faire_im");
    setPushingPriceStyle("__faire_im__");
    setPricePushStats({ total: items.length, pushed: 0, failed: 0 });
    const failures: string[] = [];
    const pushedStyles: string[] = [];
    try {
      for (const item of items) {
        setPushingPriceStyle(item.product.style_number);
        const result = await pushSavedFaireImPriceItem(item);
        if (result.ok) {
          pushedStyles.push(item.product.style_number);
          commitPushedPrice(item);
          setPricePushStats(stats => ({ ...stats, pushed: stats.pushed + 1 }));
        } else {
          failures.push(...result.failures);
          setPricePushStats(stats => ({ ...stats, failed: stats.failed + 1 }));
        }
      }

      if (pushedStyles.length > 0) {
        fetchProducts({ preserveScroll: true });
      }

      if (failures.length === 0) {
        triggerToast(`Pushed ${pushedStyles.length} Faire IM price update${pushedStyles.length === 1 ? "" : "s"}`, "success", "Faire IM Push Success");
      } else if (pushedStyles.length === 0) {
        triggerToast(`Failed to push Faire IM prices:\n${failures.join("\n")}`, "error", "Faire IM Push Failed");
      } else {
        triggerToast(`Pushed ${pushedStyles.length} Faire IM update${pushedStyles.length === 1 ? "" : "s"}; ${failures.length} failed:\n${failures.join("\n")}`, "warning", "Faire IM Push Status");
      }
    } finally {
      setPushingPriceStyle(null);
      setPricePushTarget(null);
    }
  }

  async function pushRowPricesToShopify(p: Product) {
    if (!canEditPrice) return;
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
        fetchProducts({ preserveScroll: true });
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
    canViewPrice && setShowSavedPriceQueue(true);
  }

  async function openPricePlanner(p: Product) {
    if (!canEditPrice) return;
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
      faire_im: null,
    });
    setPlannedPrices({
      tdo: tdoSuggested ? tdoSuggested.toFixed(2) : "",
      wdo: wholesale ? wholesale.toFixed(2) : "",
      kos: wholesale ? wholesale.toFixed(2) : "",
      im: wholesale ? wholesale.toFixed(2) : "",
      faire: formatExpectedFairePrice(wholesale),
      faire_im: formatExpectedFairePrice(wholesale),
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
      store === "faire" || store === "faire_im" || Boolean((pricePlannerProduct as any)[`${store}_admin_link`])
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
    if (!canEditPrice) return;
    if (!pricePlannerProduct) return;
    const newPrice = priceOverride || plannedPrices[store];
    if (!newPrice) return;
    setPushingPriceStore(store);
    setPlannerMsg("");
    try {
      const res = store === "faire"
        ? await api.pushFairePrice({ style_number: pricePlannerProduct.style_number, new_price: newPrice }) as any
        : store === "faire_im"
          ? await api.pushFaireImPrice({ style_number: pricePlannerProduct.style_number, new_price: newPrice }) as any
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
      fetchProducts({ preserveScroll: true });
    } catch (e: any) {
      setPlannerMsg(`Failed: ${formatShopifyPushIssue(e) || `${STORE_LABELS[store]} update failed`}`);
    } finally {
      setPushingPriceStore(null);
    }
  }

  const descriptiveHeaders = isProductTableTab || tab === "connectionSheet";
  function headerTooltip(column: string, label: string, children: ReactNode) {
    const savedStyle = columnStyles[`${tab}:${column}`];
    const customName = productColumnColors[column]?.headerLabel;
    const appearance = customName ? { ...savedStyle, label: customName } : savedStyle;
    if (appearance) children = <span className="inline-flex items-center justify-center gap-1 rounded px-1" style={appearance.color ? { backgroundColor: `${appearance.color}25`, color: appearance.color } : undefined}>{appearance.emoji && <span>{appearance.emoji}</span>}{appearance.label && isValidElement<{ children?: ReactNode }>(children) ? renameHeaderContent(children, label, appearance.label) : children}</span>;
    if (!descriptiveHeaders) return children;
    const [storeKey, field] = column.split(":");
    const store = field ? ISSUE_COMPARE_STORES.find(item => item.key === storeKey) : undefined;
    const description = store ? syncHeaderDescription(store.label, field) : PRODUCT_HEADER_DESCRIPTIONS[column as keyof typeof PRODUCT_HEADER_DESCRIPTIONS];
    if (!description) return children;
    return <ProductHeaderTooltip label={store ? `${store.label} ${field === "price" ? "Price" : field === "inventory" ? "Stock" : "Availability"}` : label} description={description}>{children}</ProductHeaderTooltip>;
  }

  function renderProductColorControl(column: string, fallbackLabel: string) {
    const label = PRODUCT_COLUMNS.find(item => item.key === column)?.label || fallbackLabel;
    const openEditor = () => {
        const values = Array.from(productTableRef.current?.querySelectorAll<HTMLTableCellElement>('tbody td[data-col]') || [])
          .filter(cell => cell.dataset.col === column)
          .map(cell => cell.dataset.colorValue || cell.textContent?.trim() || "");
        setColorEditor({ column, label, values });
    };
    return <span role="button" tabIndex={columnPrefsLoaded ? 0 : -1} aria-disabled={!columnPrefsLoaded} aria-label={`Change colors for ${label}`} title={`Change colors for ${label}`} className="tc-seg"
      onPointerDown={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); event.preventDefault(); openEditor(); }}
      onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); openEditor(); } }}><Palette size={10} aria-hidden /></span>;
  }

  function SortTh({ k, label, className, style, dataCol, title, pillClassName, colorControl }: { colorControl?: ReactNode; k: string; label: string; className?: string; style?: any; dataCol?: string; title?: string; pillClassName?: string }) {
    const rangeKey: ProductRangeKey | null = tab === "all" ? ({ total_inventory: "stock", tdo_price: "retail", wholesale_price: "wholesale" } as Record<string, ProductRangeKey>)[k] ?? null : null;
    const range = rangeKey ? numericRanges[rangeKey] : undefined;
    const active = sortKey === k;
    const Icon = !active ? ArrowUpDown : sortDir === "desc" ? ArrowDown : ArrowUp;
    return (
      <th data-col={dataCol} aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"} className={`group/th sticky top-0 bg-dark-bg2 z-10 py-2.5 px-2 text-center font-semibold border-b-2 border-dark-border ${className || ""}`}
        style={style}
        title={descriptiveHeaders ? undefined : title}>
        {/* Same colour sorted or not (the arrow shows the sort); keep the side padding so the grip and arrow are not flush/cut at the edges. */}
        <div className="flex min-w-0 max-w-full items-center justify-center gap-1"><span className={`${TH_PILL} ${pillClassName || ""}`} style={{ paddingBlock: 0, paddingInline: 6, gap: 0 }}>
          {headerTooltip(dataCol || k, label, <button
            type="button"
            onClick={() => toggleSort(k)}
            title={descriptiveHeaders ? undefined : `Sort by ${label.toLowerCase()}`}
            className={`inline-flex min-w-0 max-w-full items-center justify-center gap-1 px-0 py-1 uppercase tracking-wide ${rangeKey ? "rounded-l-md" : "rounded-md"} hover:bg-indigo-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500`}
          >
            {colorControl}
            <span className="min-w-0 truncate">{label}</span>
            <Icon size={10} className="shrink-0" aria-hidden="true" />
          </button>)}
          {rangeKey && <button type="button" aria-label={`Filter ${PRODUCT_RANGE_LABELS[rangeKey]} range${range ? `: ${range.min || "Any"} to ${range.max || "Any"}` : ""}`} aria-haspopup="dialog"
            aria-expanded={rangeEditor?.column === rangeKey}
            title={range ? `${PRODUCT_RANGE_LABELS[rangeKey]}: ${range.min || "Any"} to ${range.max || "Any"}` : `Filter ${PRODUCT_RANGE_LABELS[rangeKey]} range`}
            onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setRangeEditor({ column: rangeKey, anchor: { left: rect.left, bottom: rect.bottom } }); }}
            className={`relative inline-flex self-stretch items-center justify-center rounded-r-md border-l border-indigo-400/25 px-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${range ? "bg-indigo-600 text-white hover:bg-indigo-700" : "hover:bg-indigo-500/20"}`}>
            <SlidersHorizontal size={11} aria-hidden="true" />
          </button>}
        </span></div>
      </th>
    );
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

  const formatHistoryPrice = (value: unknown) => {
    if (value === null || value === undefined || value === "") return "-";
    const num = Number(String(value).replace(/[^0-9.-]/g, ""));
    return Number.isFinite(num) && num > 0 ? "$" + num.toFixed(2) : "-";
  };

  const pushedHistoryPrices = (item: ShopifyPushHistoryItem) => {
    const payload = item.payload || {};
    const store = String(payload.store || payload.target || "").toLowerCase();
    const payloadPrice = formatHistoryPrice(payload.newPrice ?? payload.price ?? payload.wholesale_price);
    const message = String(item.result_message || "");
    const retailMatch = message.match(/\bTDO\s+\$([0-9,.]+(?:\.\d+)?)/i);
    const wholesaleMatch = message.match(/\b(?:WDO|KOS|IM|Faire|Faire IM)\s+\$([0-9,.]+(?:\.\d+)?)/i);

    return {
      retail: store === "tdo" ? payloadPrice : formatHistoryPrice(retailMatch?.[1]),
      wholesale: store && store !== "tdo" ? payloadPrice : formatHistoryPrice(wholesaleMatch?.[1]),
    };
  };

  const pushHistoryStoreLabel = (item: ShopifyPushHistoryItem) => {
    if (item.store) return item.store;
    const payload = item.payload || {};
    const stores = Array.isArray(payload.stores) ? payload.stores : [];
    if (stores.length) {
      return stores.map((store: string) => STORE_LABELS[String(store).trim().toLowerCase()] || String(store).trim()).filter(Boolean).join(", ");
    }
    const store = String(payload.store || payload.target || "").trim().toLowerCase();
    if (store) return STORE_LABELS[store] || store.toUpperCase();
    const pushedPart = String(item.result_message || "").split("Skipped:")[0];
    const labels = Object.values(STORE_LABELS).filter(label => new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(pushedPart));
    return Array.from(new Set(labels)).join(", ") || "-";
  };

  const pushHistoryPushedBy = (item: ShopifyPushHistoryItem) => {
    const payload = item.payload || {};
    return item.pushed_by || payload.pushed_by || payload.pushedBy || "-";
  };
  const isCombinedWholesalePriceHistoryRow = (item: ShopifyPushHistoryItem) => {
    const payload = item.payload || {};
    const store = String(payload.store || payload.target || "").trim();
    if (store) return false;
    const action = pushActionLabel(String(item.action_type || "")).trim().toLowerCase();
    if (action !== "price") return false;
    const message = String(item.result_message || "");
    const wholesaleStoreCount = ["WDO", "KOS", "IM"].filter(label =>
      new RegExp(`\\b${label}\\s+\\$[0-9,.]+`, "i").test(message)
    ).length;
    return wholesaleStoreCount > 1;
  };
  const pushHistoryAccountOptions = useMemo(() => {
    return Array.from(new Set(pushHistoryAccounts)).sort((a, b) => a.localeCompare(b));
  }, [pushHistoryAccounts]);

  const pushHistoryAccountRows = useMemo(() => {
    const rows = (pushHistory?.history || []).filter(item => !isCombinedWholesalePriceHistoryRow(item));
    if (pushHistoryAccountFilter === "all") return rows;
    return rows.filter(item => pushHistoryPushedBy(item).trim().toLowerCase() === pushHistoryAccountFilter.trim().toLowerCase());
  }, [pushHistory, pushHistoryAccountFilter]);

  const pushHistoryFilteredSummary = useMemo(() => {
    const summary = { total: pushHistoryAccountRows.length, done: 0, failed: 0, pending: 0 };
    for (const item of pushHistoryAccountRows) {
      const key = String(item.status || "").toLowerCase();
      if (key === "done" || key === "failed" || key === "pending") summary[key] += 1;
    }
    return summary;
  }, [pushHistoryAccountRows]);


  const isFiltering = tab === "issues"
    ? !!(search || vendorFilter !== "all" || channelStatusFilter !== "all" || listingIssueFilter !== "all")
    : !!(search || vendorFilter !== "all" || approvalFilter !== "all" || inventoryFilter !== "all" || Object.keys(numericRanges).length > 0 || dateFrom || dateTo || includeTags.length || tagPrefixFilter || customFilterStyles);

  async function exportProductsCsv() {
    if (!canFeature("export")) return;
    if (selectedExportColumns.length === 0) return;
    setExportingCsv(true);
    try {
      const params = { ...buildProductParams(page, pageSize), export: "true" };
      const res = await api.getProducts(params) as any;
      const rows: Product[] = res.products || [];
      const vendorSlug = exportVendor === "all" ? "all-vendors" : exportVendor.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
      downloadCsv(`products-${vendorSlug}-${new Date().toISOString().slice(0, 10)}.csv`, selectedExportColumns.map(column => column.label), rows.map(product => selectedExportColumns.map(column => column.getValue(product, metricWindow))));
      triggerToast(`Exported ${rows.length.toLocaleString()} products`, "success", "CSV Export");
      setExportMenuOpen(false);
    } catch (e: any) {
      console.error("CSV export failed", e);
      triggerToast(e?.message || "CSV export failed", "error", "CSV Export");
      throw e;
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
    if (!canFeature("edit_tag_management")) return;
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
    if (!canEditPrice) return;
    if (!pricePlannerProduct) return;
    const product = pricePlannerProduct;
    setPushingPriceStore(stores[0] || null);
    setPlannerMsg("");
    const results: string[] = [];
    const storeResults: ProductSyncStoreResult[] = [];
    const wholesaleStore = stores.find(store => store !== "tdo");
    const syncFields = {
      ...(prices.tdo ? { retail: prices.tdo } : {}),
      ...(wholesaleStore && prices[wholesaleStore] ? { wholesale: prices[wholesaleStore] } : {}),
    };
    let activeStore: PushStore | null = null;
    try {
      for (const store of stores) {
        const newPrice = prices[store];
        if (!newPrice) continue;
        activeStore = store;
        setPushingPriceStore(store);
        const res = store === "faire"
          ? await api.pushFairePrice({ style_number: product.style_number, new_price: newPrice }) as any
          : store === "faire_im"
            ? await api.pushFaireImPrice({ style_number: product.style_number, new_price: newPrice }) as any
            : await api.pushPrice({
              style_number: product.style_number,
              admin_link: (product as any)[`${store}_admin_link`] || "",
              new_price: newPrice,
              store,
            }) as any;
        results.push(`${STORE_LABELS[store]} ${res?.message || "updated"}`);
        storeResults.push({ store, status: "synced", fields: [store === "tdo" ? "retail" : "wholesale"] });
        activeStore = null;
      }
      await logProductSyncEvent(product, "Price", syncFields, storeResults);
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
      fetchProducts({ preserveScroll: true });
    } catch (e: any) {
      const message = formatShopifyPushIssue(e);
      if (activeStore) {
        storeResults.push({
          store: activeStore,
          status: /not found|missing/i.test(message) ? "missing" : "failed",
          fields: [activeStore === "tdo" ? "retail" : "wholesale"],
          message,
        });
      }
      await logProductSyncEvent(product, "Price", syncFields, storeResults);
      setPlannerMsg(`Failed: ${message || `${label} update failed`}`);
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
    if (!canFeature("edit_tag_management")) return;
    if (!isProductsAdmin) {
      triggerToast("Only admins can delete tags from the All Tags list", "error", "Admin access required");
      return;
    }
    const deletedKey = tagKey(tag);
    setDeletedTagOptions(prev => prev.some(item => tagKey(item) === deletedKey) ? prev : [...prev, tag]);
    setTags(prev => prev.filter(t => tagKey(t.tag) !== deletedKey));
    setIncludeTags(prev => prev.filter(t => tagKey(t) !== deletedKey));
    setBulkPushValue(prev => joinTagsForBulk(parseTagList(prev).filter(t => tagKey(t) !== deletedKey)));
    setBulkRemoveTagValue(prev => joinTagsForBulk(parseTagList(prev).filter(t => tagKey(t) !== deletedKey)));
    setBulkRowValues(prev => {
      const next = { ...prev };
      Object.keys(next).forEach(style => {
        next[style] = joinTagsForBulk(parseTagList(next[style]).filter(t => tagKey(t) !== deletedKey));
      });
      return next;
    });
    setBulkRowRemoveTagValues(prev => {
      const next = { ...prev };
      Object.keys(next).forEach(style => {
        next[style] = joinTagsForBulk(parseTagList(next[style]).filter(t => tagKey(t) !== deletedKey));
      });
      return next;
    });
    try {
      await api.deleteCustomTag(tag);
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
      ? PRODUCT_COLUMNS.filter(col => ["bulkEdit", "image", "style", "vendor", "wholesaleDiff", "tdoChannelStatus", "inventoryIssues", "status"].includes(col.key)).map(col => col.key)
      : columnOrder.filter(key => isColumnVisible(key));
    return keys
      .map(key => PRODUCT_COLUMNS.find(col => col.key === key))
      .filter((col): col is { key: ProductColumnKey; label: string } => Boolean(col));
  }, [connectionSheetMode, columnOrder, visibleColumns]);

  // Access changes arrive through the existing live dashboard/auth contexts.
  // Drop an open surface immediately so revoked content cannot stay on screen.
  useEffect(() => {
    if (tab && requestedTab !== tab) setTab(tab);
    if (!canFeature("all") && !canViewPrice && !canViewIssues) {
      if (products.length) setProducts([]);
      setProductsLoaded(false);
      if (stats) setStats(null);
      if (total) setTotal(0);
      setError(null);
    }
    if (singleEditStyle && !canViewProductMode(singleEditMode)) setSingleEditStyle(null);
    if (showBulkPushModal && !canViewProductMode(bulkPushMode)) setShowBulkPushModal(false);
    if (!canFeature("image")) { setEnlargedImg(null); setHoverPreview(null); }
    if (!canFeature("gmc_approval")) setGmcApprovalProduct(null);
    if (!canFeature("push_history")) setShowPushHistory(false);
    if (!canFeature("edit_sheet_note")) setSheetNoteColumnModalOpen(false);
    if (!canFeature("export")) setExportMenuOpen(false);
    if (!canFeature("edit_tag_management")) setTagAddOpen(false);
    if (!canFeature("work")) {
      setShowSingleWorkPanel(false);
      setShowBulkWorkPanel(false);
    }
    if (!canFeature("work") && !canFeature("task_tracker")) setSelectedWorkOrderId(null);
    if (!canFeature("work_actions")) setAssignTaskProduct(null);
    if (!canFeature("all") || !auth.canSubEditGraphs("products")) setGraphStyle(null);
    if (!canOpenProductInventory) setInventoryKpiProduct(null);
    if (!canViewPrice) {
      setShowSavedPriceQueue(false);
      setPricePlannerProduct(null);
      setPendingPush(null);
    }
    if (!canFeature("all") || !auth.canSubEditPushViewTags("products")) {
      setShowSavedTagQueue(false);
      setOpenTagsDropdownStyle(null);
    }
    if (!canFeature("all") || !auth.canSubEditPushViewGoogleLabel("products")) setShowSavedCustomLabelQueue(false);
    if (!auth.canSubEditPushViewTags("products") && auth.canSubEditPushViewGoogleLabel("products")) setBulkTagPushTarget("googleLabel");
    if (!auth.canSubEditPushViewGoogleLabel("products") && auth.canSubEditPushViewTags("products")) setBulkTagPushTarget("tags");
    if (!canFeature("all") || !auth.canSubEditPushEditTags("products")) {
      Object.values(tagLocalSaveTimers.current).forEach(timer => window.clearTimeout(timer));
      tagLocalSaveTimers.current = {};
    }
  }, [auth, canFeature, tab, requestedTab, singleEditStyle, singleEditMode, showBulkPushModal, bulkPushMode]);

  const customColumnPanelKey = tab === "issues" ? "products.sync" : tab === "price" ? "products.price" : tab === "customLabel" ? "products.custom_label" : "products";
  const allowCustomColumns = isProductTableTab && !showGoogleLabelRules && tableColumnPresetView !== "tag";

  const manager = tab === "price" ? priceColumns : tabColumns;
  const menuDefinitions = manager ? manager.orderedColumns : withAddedColumns(columnMenuKeys.filter(key => key !== "approval" && !deletedColumns.includes(key)).map(key => PRODUCT_COLUMNS.find(column => column.key === key)!).filter(column => column && (!FELYA_ONLY_PRODUCT_COLUMN_KEYS.has(column.key) || isFerzanAdmin)));
  const labelForColumn = (column: { key: string; label: string }) => columnStyles[`${tab}:${column.key}`]?.label || column.label;
  const keyForLabel = (label: string) => [...menuDefinitions, ...columnCatalog].find(column => labelForColumn(column) === label)?.key || label;
  /** Same pill-colour editor as the palette icon on a header; opened from Customize → Pills. */
  const openProductColorEditor = (column: string, fallbackLabel: string) => {
    const label = PRODUCT_COLUMNS.find(item => item.key === column)?.label || fallbackLabel;
    const values = Array.from(productTableRef.current?.querySelectorAll<HTMLTableCellElement>("tbody td[data-col]") || [])
      .filter(cell => cell.dataset.col === column)
      .map(cell => cell.dataset.colorValue || cell.textContent?.trim() || "");
    setColorEditor({ column, label, values });
  };
  const showProductPins = isProductTableTab && !showGoogleLabelRules && (tab !== "all" || columnPresetView !== "tag");
  const pinColumns = menuDefinitions
    .filter(column => manager ? manager.isVisible(column.key) : isTableColumnVisible(column.key as ProductColumnKey))
    .map(column => ({ key: column.key, label: labelForColumn(column) }));
  const visiblePinKeys = new Set(pinColumns.map(column => column.key));
  const savedPins = tab === "all" ? productPins : tabProductPins[tab] || [];
  const activeProductPins = showProductPins ? savedPins.filter(key => visiblePinKeys.has(key)).slice(0, 2) : [];
  const updateActiveProductPins = (update: (previous: string[]) => string[]) => {
    if (tab === "all") setProductPins(update);
    else setTabProductPins(previous => ({ ...previous, [tab]: update(previous[tab] || []) }));
  };
  const toggleProductPin = (key: string) => updateActiveProductPins(previous => {
    if (previous.includes(key)) return previous.filter(item => item !== key);
    const visiblePins = previous.filter(item => visiblePinKeys.has(item));
    return visiblePins.length < 2 ? [...visiblePins, key] : previous;
  });
  const clearProductPins = () => updateActiveProductPins(() => []);
  const issuePinnedOrder = [...activeProductPins, ...LEADING_PRODUCT_COLUMNS];
  const issueColumnLayout = [...new Set([...issuePinnedOrder, ...ISSUE_COLUMN_ORDER])].filter(key => ISSUE_COLUMN_ORDER.includes(key));
  const productColumnConfig: FiltersColumnsConfig = {
    columns: menuDefinitions.map(labelForColumn),
    lockedColumns: menuDefinitions.filter(column => column.key === "style" || tab === "price" && PRICE_COLUMNS.some(item => item.key === column.key && item.pinned)).map(labelForColumn),
    visibleColumns: menuDefinitions.filter(column => manager ? manager.isVisible(column.key) : isColumnVisible(column.key as ProductColumnKey)).map(labelForColumn),
    onToggleColumn: label => manager ? manager.toggle(keyForLabel(label)) : toggleColumn(keyForLabel(label) as ProductColumnKey),
    onShowAll: () => { if (manager) manager.orderedColumns.forEach(column => { if (!manager.isVisible(column.key)) manager.toggle(column.key); }); else setVisibleColumns(previous => ({ ...previous, ...Object.fromEntries(menuDefinitions.map(column => [column.key, true])) })); },
    onReset: () => { clearProductPins(); setAddedTabColumns(previous => ({ ...previous, [tab]: [] })); if (manager) manager.reset(); else resetColumns(); },
    onReorder: (source, target) => { const from = keyForLabel(source), to = keyForLabel(target); if (activeProductPins.includes(from) || activeProductPins.includes(to)) return; if (manager) manager.move(from, to); else moveColumn(from as ProductColumnKey, to as ProductColumnKey); },
    columnOverrides: Object.fromEntries(menuDefinitions.map(column => [labelForColumn(column), columnStyles[`${tab}:${column.key}`] || {}])),
    onUpdateOverride: (label, patch) => updateColumnStyle(`${tab}:${keyForLabel(label)}`, { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }),

    onDeleteColumn: label => { const key = keyForLabel(label); if (key === "style") return; if (addedColumns.includes(key)) setAddedTabColumns(previous => ({ ...previous, [tab]: (previous[tab] || []).filter(item => item !== key) })); else if (tab === "all" && isProductsAdmin) deleteColumn(key as ProductColumnKey); },
    canDeleteColumn: label => addedColumns.includes(keyForLabel(label)) || tab === "all" && isProductsAdmin,
    deletedColumns: tab === "all" ? PRODUCT_COLUMNS.filter(column => deletedColumns.includes(column.key) && (!FELYA_ONLY_PRODUCT_COLUMN_KEYS.has(column.key) || isFerzanAdmin)).map(labelForColumn) : [],
    onRestoreColumn: label => restoreColumn(keyForLabel(label) as ProductColumnKey),
  };
  const moveProductHeader = (source: string, target: string) => {
    if (["bulkEdit", "image", "style", ...activeProductPins].includes(source) || ["bulkEdit", "image", "style", ...activeProductPins].includes(target)) return;
    if (manager) manager.move(source, target); else moveColumn(source as ProductColumnKey, target as ProductColumnKey);
  };
  const swapProductHeaders = (source: string, target: string) => {
    const pinned = ["bulkEdit", "image", "style", ...activeProductPins];
    if (source === target || pinned.includes(source) || pinned.includes(target)) return;
    const order = manager ? manager.orderedColumns.map(column => column.key) : [...tableColumnOrder];
    const sourceIndex = order.indexOf(source), targetIndex = order.indexOf(target);
    if (sourceIndex < 0 || targetIndex < 0) return;
    [order[sourceIndex], order[targetIndex]] = [order[targetIndex], order[sourceIndex]];
    if (manager) {
      const current = manager.orderedColumns.map(column => column.key);
      for (let index = 0; index < order.length; index++) {
        if (current[index] === order[index] || pinned.includes(order[index]) || pinned.includes(current[index])) continue;
        const fromIndex = current.indexOf(order[index]);
        manager.move(order[index], current[index]);
        current.splice(fromIndex, 1);
        current.splice(index, 0, order[index]);
      }
    } else setColumnOrder(order as ProductColumnKey[]);
  };
  const foreignColumns = addedDefinitions.filter(column => column.key.startsWith("linked:") && (manager ? manager.isVisible(column.key) : visibleColumns[column.key as ProductColumnKey] !== false));
  useLayoutEffect(() => {
    const table = productTableRef.current;
    if (!table) return;
    const measure = () => {
      const next: Record<string, number> = {};
      table.querySelectorAll<HTMLTableCellElement>("thead [data-col]").forEach(cell => { if (cell.dataset.col) next[cell.dataset.col] = cell.getBoundingClientRect().width; });
      setMeasuredPinWidths(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    table.querySelectorAll("thead th").forEach(cell => observer.observe(cell));
    return () => observer.disconnect();
  }, [tab, activeProductPins.join("|"), tableColumnOrder.join("|"), activeProductWidths, productsLoading, showGoogleLabelRules]);
  const destinationTabs = customSources.filter(source => availableTabs.includes(source.tab as ProdTab));
  const targetTab = destinationTabs.some(source => source.tab === existingColumnTarget) ? existingColumnTarget : tab;
  const targetDefaults = targetTab === "price" ? PRICE_COLUMNS : targetTab === "issues" ? ISSUE_COLUMNS : targetTab === "customLabel" ? CUSTOM_LABEL_COLUMNS : PRODUCT_COLUMNS.filter(column => column.key !== "approval" && !GOOGLE_LABEL_COLUMN_KEYS.has(column.key));
  const targetAddedKeys = addedTabColumns[targetTab] || [];
  const existingColumnChoices = columnCatalog.filter(column => !targetDefaults.some(item => item.key === column.key) && !column.key.startsWith(`linked:${targetTab}:`)).sort((left, right) => {
    const leftAdded = targetAddedKeys.indexOf(left.key);
    const rightAdded = targetAddedKeys.indexOf(right.key);
    if (leftAdded >= 0 && rightAdded >= 0) return rightAdded - leftAdded;
    return Number(rightAdded >= 0) - Number(leftAdded >= 0);
  });
  const changeExistingColumn = (key: string, remove: boolean) => {
    setAddedTabColumns(previous => ({ ...previous, [targetTab]: remove ? (previous[targetTab] || []).filter(item => item !== key) : [...new Set([...(previous[targetTab] || []), key])] }));
    if (!remove) {
      if (targetTab === "all") {
        setVisibleColumns(previous => ({ ...previous, [key]: true }));
        setDeletedColumns(previous => previous.filter(item => item !== key));
        setColumnOrder(previous => [...previous.filter(item => item !== key), key as ProductColumnKey]);
      } else setPendingExistingColumn({ tab: targetTab, key });
    } else if (targetTab === "all") setColumnOrder(previous => previous.filter(item => item !== key));
  };

  const auditColumnConfig: FiltersColumnsConfig = {
    columns: productFeedAuditColumns.orderedColumns.map(column => column.label),
    visibleColumns: productFeedAuditColumns.orderedColumns.filter(column => productFeedAuditColumns.isVisible(column.key)).map(column => column.label),
    onToggleColumn: label => { const column = productFeedAuditColumns.orderedColumns.find(column => column.label === label); if (column) productFeedAuditColumns.toggle(column.key); },
    onReorder: (source, target) => { const columns = productFeedAuditColumns.orderedColumns; const from = columns.find(column => column.label === source), to = columns.find(column => column.label === target); if (from && to) productFeedAuditColumns.move(from.key, to.key); },
    onShowAll: () => productFeedAuditColumns.orderedColumns.forEach(column => { if (!productFeedAuditColumns.isVisible(column.key)) productFeedAuditColumns.toggle(column.key); }),
    onReset: productFeedAuditColumns.reset,
    canAddColumn: false,
  };
  return (
    <ProductPinsContext.Provider value={{ keys: activeProductPins, widths: measuredPinWidths }}>
    <PC.Provider key={customColumnPanelKey} panelKey={customColumnPanelKey} user={auth.user} allowCustom={allowCustomColumns} structureLocked={!masterTemplate && customColumnPanelKey === "products"} addAtEnd={masterTemplate && customColumnPanelKey === "products"} sortedColumnId={sortKey.startsWith("custom_") ? sortKey.slice(7) : null} sortedDirection={sortDir} onSortColumn={customColumnPanelKey === "products" ? columnId => toggleSort(`custom_${columnId}`) : undefined} resizable columnStyles={columnStyles} onColumnStyleChange={updateColumnStyle}>
      <PageLoadingBoundary
        skeletonKey="products"
        tab={tab === "all" ? columnPresetView : tab}
        scope="page"
        name="Products"
        loading={isProductTableTab && !showGoogleLabelRules && !productsLoaded && productsLoading}
        error={Boolean(error)}
        columns={tab === "issues" ? issueSkeletonColumns : (tableColumnPresetView === "tag" ? ["bulkEdit", "image", "style", "vendor", "tags"] as ProductColumnKey[] : tab === "customLabel" ? customLabelColumnOrder : tab === "price" ? priceColumnOrder : tableColumnOrder).flatMap<SkeletonColumn>(key => {
          if (key === LABEL_STATUS_COLUMN || key === GMC_ERRORS_COLUMN || key === GMC_DESCRIPTION_COLUMN) {
            return [{ key, label: key === LABEL_STATUS_COLUMN ? "Status" : key === GMC_DESCRIPTION_COLUMN ? "Description" : "GMC Error Name", kind: "text" as const }];
          }
          const column = PRODUCT_COLUMNS.find(item => item.key === key);
          if (!column || !isTableColumnVisible(column.key)) return [];
          return [{ ...column, label: key === "style" ? "Style #" : key === "image" && tableColumnPresetView !== "tag" ? "" : column.label, kind: key === "style" ? "sku" as const : key === "image" ? "image" as const : ["status", "tdoChannelStatus", "approval", "tags"].includes(key) ? "dropdown" as const : "text" as const }];
        })}
      >
        <div className={`w-full ${tab === "productSync" ? "p-3" : "p-6"}`}>
          {rangeEditor && tab === "all" && <ProductRangeFilter key={rangeEditor.column} column={rangeEditor.column} anchor={rangeEditor.anchor}
            value={numericRanges[rangeEditor.column]} onClose={closeRangeEditor}
            onApply={value => {
              setNumericRanges(previous => {
                const next = { ...previous };
                if (value.min === "" && value.max === "") delete next[rangeEditor.column];
                else next[rangeEditor.column] = value;
                return next;
              });
              setPage(1);
              closeRangeEditor();
            }} />}
          {priceAccessOpen && isProductsAdmin && <LazyPane><PricePanelAccess onClose={() => setPriceAccessOpen(false)} /></LazyPane>}
          {/* Top bar */}
          {tab !== "productSync" && tab !== "imageHealth" && <div className="mb-5 space-y-4">
            {/* z-130: above the z-120 push toolbar row so the Columns menu isn't painted under it. */}
            <div className="tdo-header-row relative z-[130] flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <PanelTitle className="text-xl font-bold">{masterTemplate ? "Master Template 1" : "Master Product"}</PanelTitle>
                  {masterTemplate && tab && <ProductTabApproval key={tab} tab={tab} />}
                  {masterTemplate ? <MasterLookControl pins={showProductPins ? { columns: pinColumns, pinned: activeProductPins, max: 2, onToggle: toggleProductPin, onClear: clearProductPins, shared: tab === "all" } : undefined} native={isProductTableTab && !showGoogleLabelRules ? productColumnConfig : undefined} onRenameNative={isProductsAdmin ? (label, next) => updateColumnStyle(`${tab}:${keyForLabel(label)}`, { label: next }) : undefined} panelKey={customColumnPanelKey} nativePills={isProductTableTab ? menuDefinitions.map(column => ({ key: column.key, label: labelForColumn(column), colors: productColumnColors[column.key] })) : undefined} onEditNativePills={isProductTableTab ? openProductColorEditor : undefined} builtInFilters={MASTER_BUILT_IN_FILTERS} /> : <UseMasterLayoutButton />}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5"><span className="tdo-subpill"><Database size={10} />Live data from data.db</span><span className="tdo-subpill"><ShoppingBag size={10} />Multi-store Shopify push</span></div>
              </div>
              {tab !== "sync" && <FilterToolbar
                updatedAt={lastLoaded}
                pinned={showProductPins && <PinnedColumnsDropdown key={tab} tabs={[{ value: tab, label: tab }]} selectedTab={tab} columns={pinColumns} pinned={activeProductPins} onTabChange={() => {}} onToggle={toggleProductPin} onClear={clearProductPins} />}
                columns={tab === "productFeedAudit" ? <FiltersColumnsDropdown config={auditColumnConfig} /> :
                isProductTableTab && !showGoogleLabelRules && <PC.MasterToolbar addButton={masterTemplate && customColumnPanelKey === "products"} addHint={masterTemplate && customColumnPanelKey === "products" ? "The column is added at the end of this table and of every page linked to the Master Template. Each linked page keeps its own values." : undefined} onRenameNative={isProductsAdmin ? (label, next) => updateColumnStyle(`${tab}:${keyForLabel(label)}`, { label: next }) : undefined} native={{ ...productColumnConfig, manageExistingColumns: {
                  destinations: destinationTabs.map(source => ({ id: source.tab, label: source.label })),
                  destinationId: targetTab,
                  columns: existingColumnChoices.map(column => ({ key: column.key, label: column.label, description: column.key.startsWith("linked:") ? "Shared custom column" : "Product data" })),
                  addedColumns: targetAddedKeys,
                  onDestinationChange: setExistingColumnTarget,
                  onToggle: changeExistingColumn,
                  onOpen: () => setExistingColumnTarget(tab),
                  description: "Choose a destination tab, then add or remove shared columns. Values stay matched to each style.",
                }, extraControls: <>
{tab === "all" && <div className="grid grid-cols-3 gap-1.5 border-b border-dark-border px-3 py-2">
                          <button
                            type="button"
                            onClick={applyAnalyticsColumns}
                            className="rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-1.5 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/20"
                          >
                            Analytics
                          </button>
                          <button
                            type="button"
                            onClick={applyListingColumns}
                            className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/20"
                          >
                            Listing
                          </button>
                          <button
                            type="button"
                            onClick={() => setColumnTagPresetOpen(open => !open)}
                            className={`rounded-md border px-2 py-1.5 text-[10px] font-semibold transition-colors ${columnTagPresetOpen || tagPrefixFilter
                              ? "border-fuchsia-400/50 bg-fuchsia-500/15 text-fuchsia-200"
                              : "border-fuchsia-500/30 bg-fuchsia-500/10 text-fuchsia-200 hover:bg-fuchsia-500/20"}`}
                          >
                            All Tag
                          </button>
                        </div>}
                        {tab === "all" && columnTagPresetOpen && (
                          <div className="grid grid-cols-3 gap-1.5 border-b border-dark-border px-3 py-2">
                            {TAG_PREFIX_FILTERS.map(item => (
                              <button
                                key={item.prefix}
                                type="button"
                                onClick={() => {
                                  applyTagPrefixFilter(item.prefix);
                                  applyColumnPreset(Array.from(TAG_FILTER_COLUMN_KEYS), "tag");
                                  setColumnMenuOpen(false);
                                  setColumnTagPresetOpen(false);
                                }}
                                className={`rounded-md border px-2 py-1.5 text-[10px] font-semibold transition-colors ${tagPrefixFilter === item.prefix
                                  ? "border-indigo-400/60 bg-indigo-500/20 text-indigo-200"
                                  : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text2"}`}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        )}
                </> }} />}
                period={isProductTableTab && tab !== "issues" ? { value: datePreset && /^(30|60|90)d$/.test(datePreset) ? Number.parseInt(datePreset, 10) : null, options: PRODUCT_SALES_WINDOWS, onChange: days => applyDatePreset(`${days}d` as Exclude<typeof datePreset, null | "custom">) } : undefined}
                presets={isProductTableTab && tab !== "issues" ? [{ key: "12m", label: "12m", title: "Last 12 months", active: datePreset === null, onSelect: clearDateFilter }] : undefined}
                dateRange={isProductTableTab && tab !== "issues" ? { startDate: dateFrom, endDate: dateTo, presetsInCalendar: true, onChange: (start, end) => { setDateFrom(start); setDateTo(end); setDatePreset(start || end ? "custom" : null); setPage(1); } } : undefined}
                actions={tab === "price" && isProductsAdmin && <button type="button" className="btn-secondary inline-flex items-center gap-2" onClick={() => setPriceAccessOpen(true)}><Shield size={13} />Access control</button>}
                csvExport={(tab === "all" || tab === "issues") && canFeature("export") ? {
                  open: exportMenuOpen, onOpenChange: setExportMenuOpen,
                  columns: EXPORT_COLUMNS.map(column => ({ key: column.key, label: column.label })),
                  selectedColumns: selectedExportColumns.map(column => column.key),
                  onSelectionChange: keys => setExportColumns(Object.fromEntries(EXPORT_COLUMNS.map(column => [column.key, keys.includes(column.key)])) as Record<ExportColumnKey, boolean>),
                  onReset: resetExportColumns, onExport: exportProductsCsv, busy: exportingCsv,
                  description: "Exports all products matching the current export filters.",
                  extraControls: <div className="mt-2"><div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Vendor</div><ProductSelect value={exportVendor} aria-label="Export vendor" menuClassName="export-csv-menu" onChange={event => setExportVendor(event.target.value)} className="input-field h-9 w-full"><option value="all">All Vendors</option>{visibleVendors.map(vendor => <option key={vendor.vendor} value={vendor.vendor}>{("label" in vendor ? vendor.label : vendor.vendor)} ({vendor.count})</option>)}</ProductSelect></div>,
                } : undefined}
                refresh={{ onRefresh: async () => { await loadOverview(true); await fetchProducts({ preserveScroll: true }); }, refreshing: syncing, disabled: !canFeature("sync_products"), busyLabel: "Syncing..." }}
              />}
            </div>

          </div>}
          <div className="flex min-w-0 gap-4 md:gap-6">
            {!inPanel && <ProductPageSidebar title={masterTemplate ? "Master Template 1" : "Products"}
              tabs={availableTabs.map(key => ({ key, label: ({ all: "All", price: "Price", issues: "Sync", productSync: "Product Sync", imageHealth: "Image Health", customLabel: "Google Custom Labels", connectionSheet: "Connection Sheet", connection: "Connection" } as Record<string, string>)[key] ?? key }))}
              activeTab={tab} onSelect={key => setTab(key as ProdTab)} />}
            <div className="min-w-0 flex-1">
              {/* Product Sync draws its own title bar and filters; this block is empty there and only pushed it down. */}
              {tab !== "productSync" && tab !== "imageHealth" && <div className="mb-5 space-y-4">
                {tab === "customLabel" && (
                  <div className="flex w-fit items-center gap-1 rounded-lg border border-dark-border bg-dark-bg3 p-0.5 text-xs" role="tablist" aria-label="Custom Label view">
                    {([["labels", "Labels"], ["rules", "Rules"]] as const).map(([view, label]) => (
                      <button
                        key={view}
                        type="button"
                        role="tab"
                        aria-selected={customLabelView === view}
                        onClick={() => setCustomLabelView(view)}
                        className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${customLabelView === view ? "bg-indigo-500/15 text-indigo-200" : "text-dark-text3 hover:text-dark-text2"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {tab !== "sync" && tab !== "productFeedAudit" && !showGoogleLabelRules && <div className="relative z-[120] flex w-full flex-wrap items-center gap-3">
                  {auth.canEdit("shopify_push") && (
                    <>
                      {/* Google Custom Labels is a label workspace, so Push Price stays off that tab. */}
                      {tab === "price" && canViewPrice && <>
                        <button
                          onClick={() => canViewPrice && setShowSavedPriceQueue(true)}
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
                      </>}
                      {/* Google Label edits are made in this tab's label fields, so their push lives here only. */}
                      {tab === "customLabel" && (
                        <button
                          onClick={() => canFeature("all") && auth.canSubEditPushViewGoogleLabel("products") && setShowSavedCustomLabelQueue(true)}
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
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={refreshLiveInventory}
                    hidden={!canFeature("live_inventory")}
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
                    hidden={!canFeature("live_labels")}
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
                    hidden={!canFeature("push_history")}
                    className="btn-secondary inline-flex items-center gap-2"
                    title="View today's Shopify push history"
                  >
                    <History size={11} />
                    Push History
                  </button>
                </div>}
              </div>}

              {availableTabs.length === 0 && (
                <div role="status" className="rounded-md border border-dark-border bg-dark-bg2 p-6 text-sm text-dark-text2">
                  No Products tabs are available for your account.
                </div>
              )}

              {/* ------- OVERVIEW TAB ------- */}
              {error && isProductTableTab && (
                <div className="card border border-red-500/40 bg-red-500/5">
                  <div className="flex items-start gap-3">
                    <AlertTriangle size={16} className="text-red-400 mt-0.5" />
                    <div>
                      <h2 className="text-sm font-semibold text-red-200">Product data unavailable</h2>
                      <p className="text-xs text-dark-text3 mt-1">{error}</p>
                      <button type="button" className="btn-secondary mt-3" disabled={overviewLoading || productsLoading} onClick={() => { void loadOverview(); void fetchProducts({ preserveScroll: true }); }}>Retry</button>
                    </div>
                  </div>
                </div>
              )}

              {tab === "productSync" && <LazyPane label="product sync"><PanelTitleApprovalContext.Provider value={masterTemplate ? <ProductTabApproval key={tab} tab={tab} /> : <PanelApproval published={{ path: "/products", active: tab, tabs: [{ key: tab, label: "Product Sync" }] }} />}><ProductSyncTab onOpenBoard={() => setTab("issues")} onOpenProduct={openProductByStyle} /></PanelTitleApprovalContext.Provider></LazyPane>}
              {tab === "imageHealth" && <LazyPane label="image health"><PanelTitleApprovalContext.Provider value={masterTemplate ? <ProductTabApproval key={tab} tab={tab} /> : <PanelApproval published={{ path: "/products", active: tab, tabs: [{ key: tab, label: "Image Health" }] }} />}><HealthDashboard kind="images" skeletonKey="image_health" title="Image Health" sheetName="Grok Taste Tracker sheet" embedded /></PanelTitleApprovalContext.Provider></LazyPane>}
              {tab === "productFeedAudit" && <LazyPane label="feed audit"><ProductFeedAuditTab canRun={canFeature("product_feed_audit_run")} columnLayout={productFeedAuditColumns} /></LazyPane>}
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
                      {canViewIssues && <button
                        type="button"
                        onClick={() => setConnectionSheetMode("issues")}
                        className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${connectionSheetMode === "issues" ? "bg-indigo-500/15 text-indigo-200" : "text-dark-text3 hover:text-dark-text2"}`}
                      >
                        Issues
                      </button>}
                    </div>
                  </div>

                  <div className="card overflow-hidden">
                    <div className="overflow-auto">
                      <table className="w-full min-w-max table-fixed text-xs">
                        <thead className="sticky top-0 z-30 bg-dark-bg2">
                          <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                            <th className="sticky left-0 z-20 w-[150px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left font-semibold">{headerTooltip("connectionRow", "Row", <span tabIndex={0}>Row</span>)}</th>
                            {connectionSheetColumns.map(col => (
                              <th key={col.key} className="w-[160px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left font-semibold last:border-r-0">
                                {headerTooltip(col.key, col.label, <span tabIndex={0} className="block truncate">{col.label}</span>)}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          <tr className="border-b border-dark-border/50 h-10">
                            <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-2 py-2 font-bold text-indigo-200">Connection</td>
                            {connectionSheetColumns.map(col => {
                              const showFullFormula = col.key === "returns" || col.key === "conversionRate";
                              return (
                                <td key={col.key} className={`${showFullFormula ? "w-[260px]" : "w-[160px]"} border-r border-dark-border/50 px-2 py-2 text-dark-text2 last:border-r-0`}>
                                  <span className={`inline-flex max-w-full items-center rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] font-semibold ${showFullFormula ? "whitespace-normal leading-relaxed" : ""}`}>
                                    <span className={showFullFormula ? "" : "truncate"} title={PRODUCT_COLUMN_SOURCE[col.key]}>{PRODUCT_COLUMN_SOURCE[col.key]}</span>
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                          <tr className="h-10">
                            <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-2 py-2 font-bold text-emerald-200">Updated At</td>
                            {connectionSheetColumns.map(col => {
                              const group = PRODUCT_COLUMN_SYNC_GROUP[col.key];
                              return (
                                <td key={col.key} className="border-r border-dark-border/50 px-2 py-2 text-dark-text2 last:border-r-0">
                                  <span className="block truncate" title={connectionUpdatedAt[group]}>{connectionUpdatedAt[group]}</span>
                                </td>
                              );
                            })}
                          </tr>
                        </tbody>
                      </table>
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
                      <table className="w-full text-xs">
                        <thead><tr className="text-dark-text3 border-b-2 border-dark-border">
                          <th className="text-left py-2.5">Style</th><th className="text-left py-2.5">Vendor</th>
                          <th className="text-right py-2.5">Sold</th><th className="text-right py-2.5">CVR</th>
                        </tr></thead>
                        <tbody>
                          {topPerformers.map(p => (
                            <tr key={p.style_number} className="border-b border-dark-border/50 h-10">
                              <td className="py-2">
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
                      </table>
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
                        <table className="w-full text-xs">
                          <thead><tr className="text-dark-text3 border-b-2 border-dark-border">
                            <th className="text-left py-2.5">Style</th><th className="text-right py-2.5">Return %</th><th className="text-right py-2.5">Sold</th>
                          </tr></thead>
                          <tbody>
                            {highReturns.slice(0, 6).map(p => (
                              <tr key={p.style_number} className="border-b border-dark-border/50 h-10">
                                <td className="py-2">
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
                        </table>
                      )}
                    </div>
                  </div>
                </>
              )}

              {showGoogleLabelRules && (
                <LazyPane label="Google label rules">
                  <GoogleLabelRulesTab
                    canEdit={auth.canEdit("products")}
                    canPush={auth.canEdit("shopify_push") && auth.canSubEditPushViewGoogleLabel("products")}
                  />
                </LazyPane>
              )}

              {/* ------- ALL PRODUCTS TAB (modified) ------- */}
              {isProductTableTab && !showGoogleLabelRules && (
                <>
                  {/* Keep the full filter bar inside the table width; wrap before 2xl. */}
                  {/* minmax(0, …): tracks keep their width when there is room and shrink instead of pushing Clear off-screen when the side panel is open. */}
                  {masterPillColumns.length > 0 && !["issues", "price", "customLabel"].includes(tab) && <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2" aria-label="Quick filter pills">
                    {masterPillColumns.map(column => <div key={column.id} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={column.label}>
                      <span className="text-[10px] font-bold uppercase tracking-wide text-dark-text3">{column.label}</span>
                      {column.options.length === 0 && <span className="text-[11px] text-dark-text3">No pills yet</span>}
                      {column.options.map(option => {
                        const active = customFilterPicks[column.id] === option;
                        return <button key={option} type="button" aria-pressed={active}
                          onClick={() => { setCustomFilterPicks(previous => ({ ...previous, [column.id]: active ? "" : option })); setPage(1); }}
                          className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${active ? "border-indigo-600 bg-indigo-600 text-white" : "border-dark-border bg-dark-bg2 text-dark-text2 hover:border-indigo-400 hover:text-dark-text"}`}>{option}</button>;
                      })}
                    </div>)}
                    {[...masterFilterColumns, ...masterPillColumns].some(column => customFilterPicks[column.id]) && <button type="button" onClick={() => { setCustomFilterPicks({}); setPage(1); }} className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-500 hover:underline"><X size={10} />Clear</button>}
                  </div>}
                  <div className={`relative z-[100] mt-2 mb-4 grid ${tab === "issues" ? "grid-cols-2 sm:grid-cols-3 xl:grid-cols-[minmax(0,180px)_minmax(0,180px)_minmax(0,140px)_minmax(0,160px)_minmax(0,120px)_minmax(0,110px)]" : tab === "customLabel" ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-[minmax(0,200px)_minmax(0,180px)_minmax(0,110px)_minmax(0,100px)_minmax(0,108px)_minmax(0,110px)_minmax(0,125px)_minmax(0,76px)]" : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-[minmax(0,200px)_minmax(0,180px)_minmax(0,110px)_minmax(0,100px)_minmax(0,108px)_minmax(0,125px)_minmax(0,76px)]"} items-center gap-2`}>
                    {showFilter("search") && <div className="relative min-w-0 tag-filter-menu">
                      <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
                      <input value={searchInput} onChange={e => setSearchInput(e.target.value)}
                        placeholder="Search style, vendor, tags..."
                        className="input-field h-9 w-full pl-7" />
                      {searchInput && searchInput.trim() !== search && (
                        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[9px] text-dark-text3">...</span>
                      )}
                    </div>}
                    {showFilter("vendor") && <div className="vendor-filter-menu relative z-50 min-w-0">
                      <button
                        type="button"
                        onClick={() => setVendorMenuOpen(open => !open)}
                        className="input-field flex h-9 w-full min-w-0 items-center justify-between gap-2 truncate text-left"
                        title={selectedVendorLabel}
                      >
                        <span className="min-w-0 truncate">{selectedVendorLabel}</span>
                        <ChevronDown size={14} className="shrink-0 text-dark-text3" />
                      </button>
                      {vendorMenuOpen && (
                        <div className="absolute left-0 top-[calc(100%+0.375rem)] z-[80] max-h-80 w-full min-w-[200px] overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-xl ring-1 ring-slate-900/5 dark:border-dark-border dark:bg-dark-bg2">
                          <button
                            type="button"
                            onClick={() => { setVendorFilter("all"); setVendorMenuOpen(false); }}
                            className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-dark-bg3 ${vendorFilter === "all" ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-200" : "text-slate-700 dark:text-dark-text"}`}
                          >
                            <span className="truncate">All Vendors</span>
                          </button>
                          {[...(selectedVendorOption ? [selectedVendorOption] : []), ...pinnedVendorOptions, ...unpinnedVendorOptions].map((v, rawIndex) => {
                            const label = String("label" in v ? v.label : v.vendor);
                            const pinned = pinnedVendors.includes(v.vendor);
                            // Index within pinned + unpinned, so the divider logic ignores the selected row.
                            const index = selectedVendorOption ? rawIndex - 1 : rawIndex;
                            const firstUnpinned = pinnedVendorOptions.length > 0 && index === pinnedVendorOptions.length;
                            return (
                              <div key={v.vendor}>
                                {selectedVendorOption && rawIndex === 0 && <div className="border-y border-slate-200 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:border-dark-border/70 dark:bg-dark-bg3/70 dark:text-indigo-300">Selected</div>}
                                {pinnedVendorOptions.length > 0 && index === 0 && <div className="border-y border-slate-200 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:border-dark-border/70 dark:bg-dark-bg3/70 dark:text-indigo-300">Pinned</div>}
                                {(firstUnpinned || (selectedVendorOption && pinnedVendorOptions.length === 0 && rawIndex === 1)) && <div className="border-y border-slate-200 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:border-dark-border/70 dark:bg-dark-bg3/70 dark:text-indigo-300">All vendors</div>}
                                <div className={`group flex items-center gap-1 px-2 py-1 ${vendorFilter === v.vendor ? "bg-indigo-50 dark:bg-indigo-500/10" : "hover:bg-slate-50 dark:hover:bg-dark-bg3"}`}>
                                  <button
                                    type="button"
                                    onClick={() => togglePinnedVendor(v.vendor)}
                                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${pinned ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300" : "text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-dark-text3 dark:hover:bg-dark-bg dark:hover:text-dark-text"}`}
                                    title={pinned ? "Unpin vendor" : "Pin vendor"}
                                    aria-label={pinned ? `Unpin ${label}` : `Pin ${label}`}
                                  >
                                    <Pin size={13} className={pinned ? "fill-current" : ""} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => { setVendorFilter(v.vendor); setVendorMenuOpen(false); }}
                                    className="min-w-0 flex-1 truncate px-1 py-1.5 text-left text-xs text-slate-700 dark:text-dark-text"
                                    title={`${label} (${v.count})`}
                                  >
                                    {label} ({v.count})
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>}

                    {tab !== "issues" && showFilter("approval") && (
                      <ProductSelect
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
                      </ProductSelect>
                    )}
                    {tab === "issues" && (
                      <ProductSelect
                        value={channelStatusFilter}
                        onChange={e => setChannelStatusFilter(e.target.value as ChannelStatusFilter)}
                        className="input-field h-9 w-full min-w-0"
                        title="Filter by store channel status"
                      >
                        <option value="all">All Channels</option>
                        <option value="issues">Needs attention</option>
                        <option value="tdo_only">Only Active on TDO</option>
                        <option value="tdo_wholesale">TDO + Wholesale</option>
                        <option value="inventory_sync">Inventory Sync</option>
                      </ProductSelect>
                    )}

                    {tab === "issues" && <ListingIssueFilter value={listingIssueFilter} onChange={setListingIssueFilter} counts={listingIssueCounts} loading={!listingIssueCounts && (productsLoading || listingIssueCountsLoading)} error={listingIssueCountsError} onOpen={() => { if (!listingIssueCounts || listingIssueCountsError) void refreshListingIssueCounts(); }} />}

                    {tab === "issues" && <button type="button" onClick={listingChecks.refresh} disabled={listingChecks.checking || products.length === 0} className="btn-secondary h-9 justify-center whitespace-nowrap text-[10px] disabled:opacity-50" title="Refresh live product mappings and recheck images, tags, descriptions and SKUs on this page">
                      {listingChecks.checking ? "Checking listings…" : "Recheck listings"}
                    </button>}

                    {showFilter("bulkPush") && <button
                      type="button"
                      onClick={openBulkPushModal}
                      disabled={selectedBulkProducts.length === 0 || bulkPushing || !hasAnyBulkPushViewPermission()}
                      className="btn-secondary h-9 w-full justify-center whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
                      title={hasAnyBulkPushViewPermission() ? "Open selected styles for bulk push" : "Bulk push disabled - insufficient permissions"}
                    >
                      Bulk Push{selectedBulkProducts.length ? " (" + selectedBulkProducts.length + ")" : ""}
                    </button>}
                    {tab !== "issues" && showFilter("inventory") && (
                      <ProductSelect
                        value={inventoryFilter}
                        onChange={e => setInventoryFilter(e.target.value as InventoryFilter)}
                        className="input-field h-9 w-full min-w-0"
                        title="Filter by Stock column"
                      >
                        <option value="all">Inventory</option>
                        <option value="lt10">Less than 10</option>
                        <option value="gt10">More than 10</option>
                      </ProductSelect>
                    )}
                    {tab === "customLabel" && <ProductSelect value={gmcCountry} onChange={e => setGmcCountry(e.target.value)} aria-label="GMC country" title="Show GMC status and issues for this country" className="input-field h-9 w-full min-w-0">
                      {GMC_COUNTRIES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                    </ProductSelect>}
                    {tab !== "issues" && showFilter("tags") && (<>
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
                                  onClick={() => canFeature("edit_tag_management") && setTagAddOpen(open => !open)}
                                  hidden={!canFeature("edit_tag_management")}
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
                                const visibleTagOptions = tags.filter(t => !shouldHideBulkTagOption(t.tag));
                                const prefixTags = tagPrefixFilter
                                  ? visibleTagOptions.filter(t => t.tag.trim().toLowerCase().startsWith(tagPrefixFilter))
                                  : visibleTagOptions;
                                const filteredTags = prefixTags.filter(t => {
                                  if (!query) return true;
                                  const tagName = t.tag.toLowerCase();
                                  const compactTag = tagName.replace(/[^a-z0-9]/g, "");
                                  return tagName.includes(query) || compactTag.includes(compactQuery);
                                });
                                const selectedTagKeys = new Set(includeTags.map(tag => tag.trim()));
                                const orderedTags = [...filteredTags].sort((a, b) => {
                                  const aSelected = selectedTagKeys.has(a.tag.trim());
                                  const bSelected = selectedTagKeys.has(b.tag.trim());
                                  return Number(bSelected) - Number(aSelected);
                                });
                                if (!orderedTags.length) {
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
                                return orderedTags.map(t => {
                                  const active = includeTags.some(tag => tag.trim() === t.tag.trim()) || Boolean(tagPrefixFilter && t.tag.trim().toLowerCase().startsWith(tagPrefixFilter));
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
                                      {isProductsAdmin && (
                                        <button
                                          type="button"
                                          onClick={e => { e.stopPropagation(); removeTagOption(t.tag); }}
                                          className="h-6 w-6 shrink-0 rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 flex items-center justify-center transition-colors"
                                          title="Remove from All Tags list"
                                        >
                                          <Minus size={13} />
                                        </button>
                                      )}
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

                    {/* Filters the Master editor added (Customize → Filters) sit with the built-in ones. */}
                    {!["issues", "price", "customLabel"].includes(tab) && masterFilterColumns.map(column => <ProductSelect key={column.id} aria-label={`Filter by ${column.label}`} title={`Filter by ${column.label}`} value={customFilterPicks[column.id] || ""}
                      onChange={event => { const value = event.target.value; setCustomFilterPicks(previous => ({ ...previous, [column.id]: value })); setPage(1); }}
                      className="input-field h-9 w-full min-w-0">
                      <option value="">All {column.label}</option>
                      {column.options.map(option => <option key={option} value={option}>{option}</option>)}
                    </ProductSelect>)}
                    {tab !== "issues" && (isFiltering ? (
                      <button onClick={() => { setCustomFilterPicks({}); setSearchInput(""); setSearch(""); setVendorFilter("all"); setApprovalFilter("all"); setInventoryFilter("all"); setNumericRanges({}); setPage(1); setChannelStatusFilter("all"); setListingIssueFilter("all"); setIncludeTags([]); setTagPrefixFilter(null); setTagFilterDraft(""); setTagAddOpen(false); setTagMenuSearch(""); setDateFrom(""); setDateTo(""); setDatePreset(null); }}
                        className="flex h-9 w-full shrink-0 items-center justify-center gap-1 rounded-md px-1 text-[10px] text-red-400 hover:bg-red-500/10 hover:text-red-300">
                        <X size={10} /> Clear all
                      </button>
                    ) : (
                      <div />
                    ))}
                  </div>

                  <div className="-mt-1 mb-2 flex justify-end">
                    <span className="rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1 text-[10px] font-semibold text-dark-text3">
                      {total.toLocaleString()} {tab === "issues" ? (channelStatusFilter === "issues" ? "issues" : "styles") : "products"}
                    </span>
                  </div>

                  <div className="card p-0 overflow-hidden flex flex-col max-h-[calc(100vh-230px)]">
                    <div ref={productTableScrollRef} onScroll={e => {
                      productTableScrollPosRef.current = { top: e.currentTarget.scrollTop, left: e.currentTarget.scrollLeft };
                      if (bulkSelectionMenuOpen) setBulkSelectionMenuOpen(false);
                    }} className="overflow-auto flex-1 [container-type:inline-size]">
                      {/* w-max keeps table-fixed from inflating every column to fill a forced min-width */}
                      {/* border-separate: with collapsed borders Chrome won't paint sticky cell
                  backgrounds over adjacent scrolled cells, so rows bleed through the
                  frozen columns. Separate borders keep each cell opaque while sliding. */}
                      {colorEditor && <ProductColumnColorEditor key={colorEditor.column} label={colorEditor.label} values={colorEditor.values} colors={productColumnColors[colorEditor.column] || {}}
                        headerName={productColumnColors[colorEditor.column]?.headerLabel || colorEditor.label}
                        onRenameHeader={async name => {
                          const column = { ...productColumnColors[colorEditor.column] };
                          if (name === colorEditor.label) delete column.headerLabel; else column.headerLabel = name;
                          const next = { ...productColumnColors, [colorEditor.column]: column };
                          if (columnPrefsSaveTimer.current) window.clearTimeout(columnPrefsSaveTimer.current);
                          await api.setPreference<ProductColumnsPreference>(PRODUCT_COLUMNS_PREF_KEY, { visibleColumns, columnOrder, deletedColumns, columnColors: next });
                          setProductColumnColors(next);
                        }} onClose={() => setColorEditor(null)} onChange={(patch, value) => setProductColumnColors(current => ({ ...current, [colorEditor.column]: patchColumnColors(current[colorEditor.column] || {}, patch, value) }))} />}
                      <table ref={productTableRef} className={`${tab === "issues" ? "w-max" : tableColumnPresetView === "tag" ? "min-w-[900px] w-full" : "w-max min-w-full"} text-xs table-fixed border-separate border-spacing-0`} style={tab === "issues" ? { minWidth: issueTableMinWidth } : undefined}>
                        {tab === "issues" && (
                          <colgroup>
                            {issueColumnLayout.map(key => <col key={key} style={{ width: activeProductWidths[key] || issueColumnWidth(key) }} />)}
                          </colgroup>
                        )}
                        {tableColumnPresetView === "tag" && (
                          <colgroup>
                            <col style={{ width: "96px" }} />
                            <col style={{ width: "96px" }} />
                            <col style={{ width: "220px" }} />
                            <col style={{ width: "260px" }} />
                            <col />
                          </colgroup>
                        )}
                        <thead className="sticky top-0 z-[60] bg-dark-bg2">
                          <AdjustableProductRow widths={activeProductWidths} onWidth={setProductWidth} onMove={moveProductHeader} onSwap={swapProductHeaders} renderColorControl={renderProductColorControl} columnPresetView={tableColumnPresetView} columnOrder={tableColumnOrder} className="text-[11px] [&_th]:bg-dark-bg2 [&_th]:py-2.5 [&_th]:align-middle [&_th]:text-center [&_th]:z-[60] [&_th]:border-b-2 [&_th]:border-b-dark-border">
                            {isTableColumnVisible("bulkEdit") && <th data-col="bulkEdit" onMouseDown={e => e.preventDefault()} className={`sticky top-0 ${tableColumnPresetView === "tag" ? "w-[120px]" : "w-[76px] min-w-[76px]"} border-b border-r border-dark-border bg-dark-bg2 px-1 py-2 text-center font-medium`} style={tabColumns ? { width: issueColumnWidth("bulkEdit"), minWidth: issueColumnWidth("bulkEdit"), maxWidth: issueColumnWidth("bulkEdit") } : undefined}>
                              <div className="inline-block text-left">
                                {headerTooltip("bulkEdit", "Edit", <button
                                  type="button"
                                  onClick={event => {
                                    const rect = event.currentTarget.getBoundingClientRect();
                                    setBulkSelectionMenuPosition({ top: rect.bottom + 6, left: rect.left });
                                    setBulkSelectionMenuOpen(open => !open);
                                  }}
                                  disabled={displayedProducts.length === 0 || selectingAllFilteredProducts}
                                  aria-expanded={bulkSelectionMenuOpen}
                                  aria-haspopup="menu"
                                  title={descriptiveHeaders ? undefined : "Choose products for bulk edit"}
                                  className={`${TH_PILL} ${allDisplayedBulkSelected ? "border-indigo-400/60 bg-indigo-500/25 text-indigo-100" : ""} inline-flex items-center gap-1 hover:bg-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-50`}
                                >
                                  {selectingAllFilteredProducts ? "Selecting…" : "Edit"} <ChevronDown size={11} />
                                </button>)}
                                {bulkSelectionMenuOpen && bulkSelectionMenuPosition && createPortal(
                                  <div
                                    role="menu"
                                    className="fixed z-[9999] w-48 overflow-hidden rounded-md border border-slate-200 bg-white py-1 text-left shadow-xl shadow-slate-900/15"
                                    style={{ top: bulkSelectionMenuPosition.top, left: bulkSelectionMenuPosition.left }}
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={e => { setBulkSelectionMenuOpen(false); toggleAllDisplayedBulkStyles(e); }}
                                      className="block w-full px-3 py-2 text-left text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
                                    >
                                      {allDisplayedBulkSelected ? "Unselect this page" : `Select this page (${displayedProducts.length})`}
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => void selectAllFilteredBulkStyles()}
                                      disabled={selectingAllFilteredProducts || total === 0}
                                      className="block w-full px-3 py-2 text-left text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                      {selectingAllFilteredProducts ? "Selecting filtered products…" : `Select all filtered (${total})`}
                                    </button>
                                  </div>,
                                  document.body,
                                )}
                              </div>
                            </th>}
                            {isTableColumnVisible("image") && <th data-col="image" className={`sticky top-0 bg-dark-bg2 py-2 px-2 text-center font-medium w-[96px] border-b border-r border-dark-border`} style={tabColumns ? { width: 96, minWidth: 96, maxWidth: 96 } : undefined}>{headerTooltip("image", "Image", <span tabIndex={descriptiveHeaders ? 0 : undefined} aria-label="Image" className={TH_PILL}>Image</span>)}</th>}
                            {isTableColumnVisible("style") && <SortTh dataCol="style" k="style_number" label="Style #" className={`${tableColumnPresetView === "tag" ? "w-[220px]" : tab === "issues" ? "" : "w-[100px]"} border-r`} style={tabColumns ? { width: issueColumnWidth("style"), minWidth: issueColumnWidth("style"), maxWidth: issueColumnWidth("style") } : undefined} />}
                            {isTableColumnVisible("approval") && <th data-col="approval" className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium border-b border-dark-border">
                              {/* Lit while the Approval filter narrows the rows, so header and filter read as one control. */}
                              {headerTooltip("approval", "Approval", <span tabIndex={0} className={`${TH_PILL} ${approvalFilter !== "all" ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200" : ""}`}>
                                Approval{approvalFilter !== "all" && <span className="capitalize">· {approvalFilter}</span>}
                              </span>)}
                            </th>}
                            {isTableColumnVisible("vendor") && <SortTh dataCol="vendor" k="vendor" label="Vendor" className={tableColumnPresetView === "tag" ? "w-[260px]" : "w-[118px]"} style={tab === "issues" ? { width: issueColumnWidth("vendor"), minWidth: issueColumnWidth("vendor"), maxWidth: issueColumnWidth("vendor") } : undefined} />}
                            {isTableColumnVisible("retail") && <SortTh dataCol="retail" k="tdo_price" label="Retail" className="w-[130px]" />}
                            {isTableColumnVisible("retailMultiplier") && <SortTh dataCol="retailMultiplier" k="retail_multiplier" label="Retail X" className="w-[100px]" />}
                            {isTableColumnVisible("wholesale") && <SortTh dataCol="wholesale" k="wholesale_price" label="Wholesale" className="w-[130px]" />}
                            {isTableColumnVisible("wholesaleMultiplier") && <SortTh dataCol="wholesaleMultiplier" k="wholesale_multiplier" label="Wholesale X" className="w-[112px]" />}
                            {isTableColumnVisible("cost") && isFerzanAdmin && <SortTh dataCol="cost" k="cost" label="Cost" className="w-[130px]" />}
                            {isTableColumnVisible("wholesaleDiff") && <SortTh dataCol="wholesaleDiff" k="wholesale_diff" label="Price Diff" className="w-[130px]" />}
                            {isSpecialColumnVisible(LABEL_STATUS_COLUMN) && (
                              <th data-col={LABEL_STATUS_COLUMN} className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium w-[90px] border-b border-dark-border">
                                {headerTooltip(LABEL_STATUS_COLUMN, "Status", <span tabIndex={0} className={`${TH_PILL} inline-flex cursor-default items-center gap-1`}>
                                  Status <Info size={11} aria-hidden />
                                </span>)}
                              </th>
                            )}
                            {isSpecialColumnVisible(GMC_ERRORS_COLUMN) && (
                              <SortTh dataCol={GMC_ERRORS_COLUMN} k="gmc_error_name" label="GMC Error Name" className="w-[230px] min-w-[230px] !px-3 !text-left" title="Sort error names A–Z or Z–A; styles with errors appear first, no GMC data appears last" />
                            )}
                            {isSpecialColumnVisible(GMC_DESCRIPTION_COLUMN) && (
                              <th data-col={GMC_DESCRIPTION_COLUMN} className="sticky top-0 bg-dark-bg2 z-10 py-2 px-3 !text-left font-medium w-[360px] min-w-[360px] border-b border-dark-border">
                                {headerTooltip(GMC_DESCRIPTION_COLUMN, "Description", <span tabIndex={0} className={TH_PILL}>Description</span>)}
                              </th>
                            )}
                            {GOOGLE_LABEL_TABLE_FIELDS.map(labelField => isTableColumnVisible(labelField.column) ? (
                              <th key={labelField.column} data-col={labelField.column} className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium w-[210px] border-b border-dark-border">
                                <div className="inline-flex items-center gap-1">
                                  {headerTooltip(labelField.column, labelField.field.replace("google_shopping_label_", "Google Label "), <span tabIndex={0} className={TH_PILL}>{labelField.field.replace("google_shopping_label_", "Google Label ")}</span>)}
                                  {auth.canSubEditPushEditGoogleLabel("products") && selectedBulkProducts.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => setClearSelectedGoogleLabelKey(labelField.key)}
                                      disabled={selectedBulkProducts.length === 0 || clearingSelectedGoogleLabels}
                                      className="inline-flex h-5 w-5 items-center justify-center rounded border border-red-500/30 bg-red-500/10 text-red-300 transition-colors hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                                      title={selectedBulkProducts.length ? `Remove ${labelField.field} from ${selectedBulkProducts.length} selected style${selectedBulkProducts.length === 1 ? "" : "s"}` : "Select styles first"}
                                      aria-label={`Remove ${labelField.field} from selected styles`}
                                    >
                                      <Trash2 size={11} />
                                    </button>
                                  )}
                                </div>
                              </th>
                            ) : null)}
                            {isTableColumnVisible("semrushVolume") && <SortTh dataCol="semrushVolume" k="semrush_volume" label="Volume" className="w-[90px]" />}
                            {isTableColumnVisible("semrushPosition") && <SortTh dataCol="semrushPosition" k="semrush_position" label="Position" className="w-[92px]" />}
                            {isTableColumnVisible("views") && <SortTh dataCol="views" k="views" label="Views" className="w-[90px]" />}
                            {isTableColumnVisible("sold") && <SortTh dataCol="sold" k="sold" label="Sold" className={tab === "issues" ? "w-[110px]" : "w-[85px]"} />}
                            {isTableColumnVisible("retailSold") && <SortTh dataCol="retailSold" k="retailSold" label="Retail Sold" className={tab === "issues" ? "w-[120px]" : "w-[105px]"} />}
                            {isTableColumnVisible("returnNo") && <SortTh dataCol="returnNo" k="returnNo" label="Return No" className={tab === "issues" ? "w-[120px]" : "w-[105px]"} />}
                            {isTableColumnVisible("returns") && <SortTh dataCol="returns" k="returns" label="Return" className="w-[95px]" title="Returns / Units Sold * 100" />}
                            {isTableColumnVisible("conversionRate") && <SortTh dataCol="conversionRate" k="conversionRate" label="Conversion Rate" className="w-[135px]" title="Units Sold / Product Page Views * 100" />}
                            {isTableColumnVisible("stock") && <SortTh dataCol="stock" k="total_inventory" label="Stock" className={tab === "issues" ? "w-[110px]" : "w-[80px]"} />}
                            {isTableColumnVisible("daysOfInventory") && <SortTh dataCol="daysOfInventory" k="days_of_inventory" label="Days of Inventory" className="w-[170px]" title="Current stock × days in selected lookback period ÷ Retail Sold in that period. 12m = 365 days." />}

                            {isTableColumnVisible("totalReviews") && <SortTh dataCol="totalReviews" k="totalReviews" label="Total Reviews" className="w-[120px]" />}
                            {isTableColumnVisible("avgRating") && <SortTh dataCol="avgRating" k="avgRating" label="Avg Rating" className="w-[105px]" />}
                            {isTableColumnVisible("tdoChannelStatus") && <th data-col="tdoChannelStatus" className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium w-[100px] border-b border-dark-border">{headerTooltip("tdoChannelStatus", "TDO Status", <span tabIndex={descriptiveHeaders ? 0 : undefined} className={TH_PILL}>TDO Status</span>)}</th>}

                            {isTableColumnVisible("inventoryIssues") && <th data-col="inventoryIssues" className={`sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium ${tab === "issues" ? "w-[180px]" : "w-[168px]"} border-b border-dark-border`}>{headerTooltip("inventoryIssues", "Inventory Issues", <span tabIndex={descriptiveHeaders ? 0 : undefined} className={TH_PILL}>Inventory Issues</span>)}</th>}
                            {ISSUE_COMPARE_STORES.flatMap(store => ISSUE_COMPARE_FIELDS.filter(field => isSpecialColumnVisible(`${store.key}:${field.key}`)).map(field => field.key !== "availability" ? (
                              /* Price / Inventory sort server-side (`{store}_{field}`, empties last); Availability is a status, so it stays plain. */
                              <SortTh
                                key={`${store.key}:${field.key}`}
                                dataCol={`${store.key}:${field.key}`}
                                k={`${store.key}_${field.key}`}
                                label={issueColumnLabel(store.label, field.key)}
                                title={`${store.label} ${field.label}`}
                                className={field.key === "listing" ? "!px-0 [&_button]:!px-1 [&_button]:!tracking-normal" : "px-1.5"}
                                pillClassName={field.key === "listing" ? "!px-0 !text-[9px] !tracking-normal" : "!px-2 !tracking-normal"}
                              />
                            ) : (
                              <th
                                key={`${store.key}:${field.key}`}
                                data-col={`${store.key}:${field.key}`}
                                aria-label={`${store.label} ${field.label}`}
                                className="sticky top-0 z-10 border-b border-dark-border bg-dark-bg2 px-1.5 py-2 text-center font-medium"
                              >
                                {headerTooltip(`${store.key}:${field.key}`, `${store.label} ${field.label}`, <span tabIndex={0} className={`${TH_PILL} !px-2 !tracking-normal`}>{issueColumnLabel(store.label, field.key)}</span>)}
                              </th>
                            )))}
                            {isTableColumnVisible("status") && <SortTh dataCol="status" k="status" label="Status" className={tab === "issues" ? "w-[188px]" : "w-[160px]"} />}
                            {isTableColumnVisible("tags") && <th data-col="tags" className={`sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium ${columnPresetView === "tag" ? "w-auto" : "w-[160px]"} border-b border-dark-border`}>{headerTooltip("tags", "Tags", <span tabIndex={descriptiveHeaders ? 0 : undefined} className={TH_PILL}>Tags</span>)}</th>}
                            {isTableColumnVisible("notes") && <th data-col="notes" className="sticky top-0 bg-dark-bg2 z-10 py-2 px-2 text-center font-medium w-[190px] border-b border-dark-border">{headerTooltip("notes", "Notes", <span tabIndex={descriptiveHeaders ? 0 : undefined} className={TH_PILL}>Notes</span>)}</th>}
                            {isTableColumnVisible("createdAt") && <SortTh dataCol="createdAt" k="date_created" label="Created At" className="w-[110px]" />}
                            {foreignColumns.map(column => <th key={column.key} data-col={column.key} className="sticky top-0 z-10 border-b border-dark-border bg-dark-bg2 px-2 py-2 text-center font-medium">{headerTooltip(column.key, column.label, <span className={TH_PILL}>{column.label}</span>)}</th>)}
                            <PC.Headers />
                          </AdjustableProductRow>
                        </thead>
                        <tbody>
                          {<TableLoadingBoundary loading={productsLoading} colSpan={tableVisibleColumnCount} skeleton={<PageSkeleton name="Products" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={8} rowHeight={tab === "issues" ? 52 : 40} columns={tab === "issues" ? issueSkeletonColumns : tab === "customLabel" ? customLabelSkeletonColumns : PRODUCT_COLUMNS.filter(column => isTableColumnVisible(column.key)).map(column => ({ key: column.key, label: column.label, kind: column.key === "image" ? "image" as const : "text" as const }))} /></PageSkeleton>}>{displayedProducts.length === 0 ? (
                            <tr><td colSpan={tableVisibleColumnCount} className="border-0 p-0"><div className="sticky left-0 z-30 flex h-[min(24rem,calc(100vh-340px))] w-[100cqi] items-center justify-center px-6 text-center text-xs text-dark-text3">{tab === "issues" && listingIssueFilter !== "all" ? (listingIssueFilter === "missing_tags" ? "No missing-tag issues detected in saved checks. This check flags empty Shopify tag lists; specific required tags are not configured." : "No saved findings for this issue and the current filters.") : "No products found"}</div></td><PC.Spacer /></tr>
                          ) : displayedProducts.map((p) => {
                            const statusInfo = getStatusInfo(p);
                            const tdoChannelStatusInfo = getTdoChannelStatusInfo(p);
                            const inventoryIssueInfo = getInventoryIssueInfo(p);
                            const issueComparison = tab === "issues" || addedColumns.some(key => key.includes(":") && !key.startsWith("linked:")) ? buildIssueStoreComparison(p) : null;
                            const gmcApprovalInfo = getGmcApprovalInfo(p);
                            const tags = parseTagList(p.current_target_tags);
                            const displayTags = tagPrefixFilter
                              ? tags.filter(tag => tag.trim().toLowerCase().startsWith(tagPrefixFilter))
                              : tags;
                            const priceNote = getPriceNote(p);
                            const priceDraft = getRowPriceDraft(p);
                            const costValue = costValueForStyle(p.style_number);
                            const retailMultiplier = formatCostMultiplier(priceDraft.retail, costValue);
                            const wholesaleMultiplier = formatCostMultiplier(priceDraft.wholesale, costValue);
                            const queuedPrice = savedPriceQueue[p.style_number];
                            const savedRetail = queuedPrice?.retail ?? priceInputValue(p.tdo_price);
                            const savedWholesale = queuedPrice?.wholesale ?? priceInputValue(getWholesalePrice(p));
                            const priceDirty =
                              priceDraft.retail !== savedRetail ||
                              priceDraft.wholesale !== savedWholesale;
                            const priceQueued = Boolean(queuedPrice);
                            const canRevertPrice = priceDirty || priceQueued;
                            const styleAdminLink = adminLinkForProduct(p, vendorFilter);
                            return (
                              <AdjustableProductRow widths={activeProductWidths} onWidth={setProductWidth} onMove={moveProductHeader} onSwap={swapProductHeaders} columnColors={productColumnColors} key={p.id || p.style_number} columnPresetView={tableColumnPresetView} columnOrder={tableColumnOrder} onMouseLeave={() => setHoverPreview(null)} className={`hover:bg-dark-bg3/50 transition-colors [&>td]:align-middle [&>td]:text-center [&>td]:border-b [&>td]:border-b-dark-border/50 h-[52px]`}>
                                {isTableColumnVisible("bulkEdit") && <td data-col="bulkEdit" onMouseDown={e => e.preventDefault()} onClick={e => toggleBulkStyle(p, e)} className={`${tableColumnPresetView === "tag" ? "w-[96px]" : "w-[76px] min-w-[76px]"} cursor-pointer border-r border-dark-border bg-dark-bg2 px-2 text-center`} style={tabColumns ? { width: issueColumnWidth("bulkEdit"), minWidth: issueColumnWidth("bulkEdit"), maxWidth: issueColumnWidth("bulkEdit") } : undefined}><input type="checkbox" checked={Boolean(selectedBulkStyles[p.style_number])} readOnly tabIndex={-1} className="pointer-events-none h-3.5 w-3.5 accent-indigo-500" /></td>}
                                {/* Image thumbnail */}
                                {isTableColumnVisible("image") && <td data-col="image" onMouseLeave={() => setHoverPreview(null)} className="bg-dark-bg2 py-1 px-2 text-center border-r border-dark-border" style={tabColumns ? { width: 96, minWidth: 96, maxWidth: 96 } : undefined}>
                                  {p.first_image_url ? (
                                    <div
                                      data-product-image-preview-trigger="true"
                                      className={`w-9 h-11 rounded mx-auto overflow-hidden bg-dark-bg3 border border-dark-border cursor-pointer relative flex items-center justify-center text-[0px]`}
                                      onPointerEnter={(e) => {
                                        const previewWidth = 160;
                                        const previewHeight = 224;
                                        const gap = 16;
                                        const left = e.clientX + gap + previewWidth < window.innerWidth
                                          ? e.clientX + gap
                                          : Math.max(gap, e.clientX - previewWidth - gap);
                                        const top = e.clientY + gap + previewHeight < window.innerHeight
                                          ? e.clientY + gap
                                          : Math.max(gap, e.clientY - previewHeight - gap);
                                        setHoverPreview({ url: p.first_image_url!, style: p.style_number, left, top });
                                      }}
                                      onPointerMove={(e) => {
                                        const previewWidth = 160;
                                        const previewHeight = 224;
                                        const gap = 16;
                                        const left = e.clientX + gap + previewWidth < window.innerWidth
                                          ? e.clientX + gap
                                          : Math.max(gap, e.clientX - previewWidth - gap);
                                        const top = e.clientY + gap + previewHeight < window.innerHeight
                                          ? e.clientY + gap
                                          : Math.max(gap, e.clientY - previewHeight - gap);
                                        setHoverPreview({ url: p.first_image_url!, style: p.style_number, left, top });
                                      }}
                                      onPointerLeave={() => setHoverPreview(null)}
                                      onClick={() => {
                                        setHoverPreview(null);
                                        if (canFeature("image")) setEnlargedImg(p.first_image_url!);
                                      }}>
                                      <img src={p.first_image_url} alt="" className="w-full h-full object-cover shrink-0" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                                    </div>
                                  ) : (
                                    <div className={`w-9 h-11 rounded mx-auto bg-dark-bg3 border border-dark-border flex items-center justify-center`}>
                                      <Package size={10} className="text-dark-text3" />
                                    </div>
                                  )}</td>}

                                {/* Style # */}
                                {isTableColumnVisible("style") && <td data-col="style" className="bg-dark-bg2 py-1.5 px-2 border-r border-dark-border" style={tabColumns ? { width: issueColumnWidth("style"), minWidth: issueColumnWidth("style"), maxWidth: issueColumnWidth("style") } : undefined}>
                                  <div className="mx-auto flex max-w-full items-center justify-center gap-1">
                                    <button onClick={() => {
                                      if (isPriceView ? canViewPrice : auth.canSubEditDetails("products")) {
                                        openSingleEditSection(p.style_number);
                                      } else {
                                        triggerToast("Insufficient permissions to view product details", "warning", "Access Denied");
                                      }
                                    }}
                                      className="min-w-0 truncate font-bold text-indigo-400 hover:text-indigo-300">{p.style_number}</button>
                                    {styleAdminLink && (
                                      <a href={styleAdminLink} target="_blank" rel="noreferrer" className="inline-flex shrink-0 text-dark-text3 hover:text-dark-text2" title="Open in Shopify admin">
                                        <ExternalLink size={10} />
                                      </a>
                                    )}
                                  </div>
                                </td>}

                                {/* GMC approval */}
                                {isTableColumnVisible("approval") && <td data-col="approval" className="px-2 text-center align-middle">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const approval = (p.gmc_approval_status || "").toLowerCase();
                                      if (approval === "partial" || approval === "disapproved") {
                                        if (canFeature("gmc_approval")) setGmcApprovalProduct(p);
                                      }
                                    }}
                                    className={`inline-flex max-w-full items-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none !text-white ${gmcApprovalInfo.cls} ${["partial", "disapproved"].includes((p.gmc_approval_status || "").toLowerCase())
                                      ? "cursor-pointer hover:brightness-125"
                                      : "cursor-default"
                                      }`}
                                    style={{ color: "#fff" }}
                                    title={
                                      ["partial", "disapproved"].includes((p.gmc_approval_status || "").toLowerCase())
                                        ? `${gmcApprovalInfo.title}\nClick to view reason`
                                        : gmcApprovalInfo.title
                                    }
                                  >
                                    <span className="truncate" style={{ color: "#fff" }}>{gmcApprovalInfo.label}</span>
                                  </button>
                                </td>}
                                {/* Vendor */}
                                {isTableColumnVisible("vendor") && <td data-col="vendor" className="text-dark-text3 px-2">
                                  <span className="block truncate" title={p.vendor || ""}>{p.vendor || "-"}</span>
                                </td>}
                                {/* Price (TDO) */}
                                {isTableColumnVisible("retail") && <td data-col="retail" className="px-1 py-1 text-center align-middle w-[130px] min-w-[130px]">
                                  <div className="relative inline-flex items-center justify-center w-[114px]">
                                    <input
                                      ref={(node) => { productEditInputRefs.current[`${p.style_number}:retail`] = node; }}
                                      value={priceDraft.retail}
                                      disabled={!canEditPrice || !auth.canSubEditPrices("products")}
                                      onFocus={e => rememberProductEditFocus(`${p.style_number}:retail`, e.currentTarget)}
                                      onChange={e => { rememberProductEditFocus(`${p.style_number}:retail`, e.currentTarget); updateRowPriceDraft(p, "retail", e.target.value); }}
                                      onBlur={() => handleProductEditBlur(`${p.style_number}:retail`, () => { if (priceDirty) saveRowPrices(p); })}
                                      className={`input-field h-7 w-[80px] px-1 text-center text-[11px] ${priceQueued ? "border-emerald-500/60 text-emerald-200" : ""} disabled:opacity-50 disabled:cursor-not-allowed`}
                                      placeholder="Retail"
                                      inputMode="decimal"
                                    />
                                    {canEditPrice && auth.canEdit("shopify_push") && auth.canSubEditPrices("products") && (
                                      <div className={`absolute -right-1 top-1/2 -translate-y-1/2 flex items-center justify-center ${canRevertPrice ? "" : "invisible pointer-events-none"}`}>
                                        <button
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => revertRowPrices(p)}
                                          disabled={pushingPriceStyle === p.style_number}
                                          className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                                          title="Revert price"
                                        >
                                          <X size={10} />
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                </td>}
                                {isTableColumnVisible("retailMultiplier") && (
                                  <td data-col="retailMultiplier" className="w-[100px] min-w-[100px] px-2 text-center text-[11px] font-semibold text-dark-text">
                                    {retailMultiplier}
                                  </td>
                                )}
                                {/* Wholesale */}
                                {isTableColumnVisible("wholesale") && <td data-col="wholesale" className="px-1 py-1 text-center align-middle w-[130px] min-w-[130px]">
                                  <div className="relative inline-flex items-center justify-center w-[114px]">
                                    <input
                                      ref={(node) => { productEditInputRefs.current[`${p.style_number}:wholesale`] = node; }}
                                      value={priceDraft.wholesale}
                                      disabled={!canEditPrice || !auth.canSubEditPrices("products")}
                                      onFocus={e => rememberProductEditFocus(`${p.style_number}:wholesale`, e.currentTarget)}
                                      onChange={e => { rememberProductEditFocus(`${p.style_number}:wholesale`, e.currentTarget); updateRowPriceDraft(p, "wholesale", e.target.value); }}
                                      onBlur={() => handleProductEditBlur(`${p.style_number}:wholesale`, () => { if (priceDirty) saveRowPrices(p); })}
                                      className={`input-field h-7 w-[80px] px-1 text-center text-[11px] ${priceQueued ? "border-emerald-500/60 text-emerald-200" : ""} disabled:opacity-50 disabled:cursor-not-allowed`}
                                      placeholder="Wholesale"
                                      inputMode="decimal"
                                    />
                                    {canEditPrice && auth.canEdit("shopify_push") && auth.canSubEditPrices("products") && (
                                      <div className={`absolute -right-1 top-1/2 -translate-y-1/2 flex items-center justify-center ${canRevertPrice ? "" : "invisible pointer-events-none"}`}>
                                        <button
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => revertRowPrices(p)}
                                          disabled={pushingPriceStyle === p.style_number}
                                          className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                                          title="Revert price"
                                        >
                                          <X size={10} />
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                </td>}
                                {isTableColumnVisible("wholesaleMultiplier") && (
                                  <td data-col="wholesaleMultiplier" className="w-[112px] min-w-[112px] px-2 text-center text-[11px] font-semibold text-dark-text">
                                    {wholesaleMultiplier}
                                  </td>
                                )}
                                {/* Cost */}
                                {isTableColumnVisible("cost") && isFerzanAdmin && (
                                  <td data-col="cost" className="px-1 py-1 text-center align-middle w-[130px] min-w-[130px]">
                                    <div className="relative inline-flex items-center justify-center w-[114px]">
                                      <input
                                        ref={(node) => { productEditInputRefs.current[`${p.style_number}:cost`] = node; }}
                                        value={costValue}
                                        disabled={!isFerzanAdmin || !canEditPrice}
                                        onFocus={e => rememberProductEditFocus(`${p.style_number}:cost`, e.currentTarget)}
                                        onChange={e => {
                                          rememberProductEditFocus(`${p.style_number}:cost`, e.currentTarget);
                                          updateRowCost(p, e.target.value);
                                        }}
                                        onBlur={() => handleProductEditBlur(`${p.style_number}:cost`, () => undefined)}
                                        className={`input-field h-7 w-[80px] px-1 text-center text-[11px] border-amber-500/30 focus:border-amber-400 ${savingCostStyle === p.style_number ? "opacity-50" : ""} disabled:opacity-50 disabled:cursor-not-allowed`}
                                        placeholder="Cost"
                                        inputMode="decimal"
                                      />
                                      {savedCostStyles[p.style_number] && (
                                        <Check size={13} className="absolute right-0 text-emerald-400" aria-label="Cost saved" />
                                      )}
                                    </div>
                                  </td>
                                )}
                                {/* Wholesale Diff */}
                                {isTableColumnVisible("wholesaleDiff") && (
                                  <td data-col="wholesaleDiff" className="w-[130px] min-w-[130px] overflow-visible px-1 py-1 text-center align-middle">
                                    {(() => {
                                      const diff = getWholesalePriceDiffStatus(p);
                                      if (diff.status === "none") {
                                        return <span className="text-dark-text3 text-[11px]">{tab === "issues" ? "No wholesale prices available" : "-"}</span>;
                                      }
                                      return (
                                        <div className="inline-flex flex-col items-center justify-center">
                                          <span
                                            className={`inline-flex w-[108px] items-center justify-center gap-1 rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${diff.status === "synced" ? "border-emerald-600 bg-emerald-600 text-white" : "border-red-600 bg-red-600 text-white"}`}
                                          >
                                            {diff.status === "synced" ? <CheckCircle2 size={11} className="shrink-0" /> : <AlertTriangle size={11} className="shrink-0" />}
                                            <span className="whitespace-nowrap">{tab === "issues" && diff.status === "mismatch" ? "Price mismatch" : diff.label}</span>
                                          </span>
                                          {tab === "issues" && <div className="mt-2 grid w-full min-w-[180px] grid-cols-3 gap-1">
                                            {diff.storeValues.map(store => (
                                              <div key={store.label} className={`rounded-md border px-1.5 py-1 text-center ${store.value === null ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300" : diff.mismatchStores.includes(store.label) ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300" : "border-slate-200/70 bg-slate-50 text-slate-700 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2"}`}>
                                                <div className="text-[9px] font-semibold tracking-wide opacity-75">{store.label}</div>
                                                <div className="mt-0.5 text-[11px] font-semibold tabular-nums">{store.value === null ? "No price" : `$${store.value.toFixed(2)}`}</div>
                                              </div>
                                            ))}
                                          </div>}
                                        </div>
                                      );
                                    })()}
                                  </td>
                                )}
                                {isSpecialColumnVisible(LABEL_STATUS_COLUMN) && (() => {
                                  // Reads what the label fields show, so an edit flips the icon straight away.
                                  const filled = GOOGLE_LABEL_TABLE_FIELDS
                                    .map(f => ({ name: f.field.replace("google_shopping_label_", "Google Label "), value: getRowCustomLabelDraft(p, f.key).trim() }))
                                    .filter(f => f.value);
                                  const hasLabel = filled.length > 0;
                                  const status = gmcLabelStatus(hasLabel, p, gmcLoading || !!gmcError);
                                  const isReady = status === "ready";
                                  const statusText = status === "missing-label" ? "Add a value to at least one Google label (0–4)."
                                    : status === "errors" ? `Google label is present, but GMC errors or disapproved offers remain for ${gmcCountryLabel(gmcCountry)}.`
                                      : status === "unknown" ? `Google label is present; GMC status for ${gmcCountryLabel(gmcCountry)} is not yet confirmed.`
                                        : `Google label is present and saved GMC data has no errors for ${gmcCountryLabel(gmcCountry)}.`;
                                  const tip = (
                                    <span className="block whitespace-normal text-left">
                                      {statusText}
                                      {filled.map(f => <span key={f.name} className="block">{f.name}: {f.value}</span>)}
                                    </span>
                                  );
                                  return (
                                    <td data-col={LABEL_STATUS_COLUMN} className="px-2 text-center w-[90px]">
                                      <ThemedTooltip content={tip}>
                                        <span
                                          role="img"
                                          tabIndex={0}
                                          aria-label={statusText}
                                          className={`inline-flex h-6 w-6 cursor-default items-center justify-center rounded-full text-white shadow-sm ${isReady ? "bg-emerald-500" : status === "unknown" ? "bg-slate-400" : "bg-red-500"}`}
                                        >
                                          {isReady ? <Check size={14} strokeWidth={3} /> : status === "unknown" ? <span aria-hidden>—</span> : <X size={14} strokeWidth={3} />}
                                        </span>
                                      </ThemedTooltip>
                                    </td>
                                  );
                                })()}
                                {(isSpecialColumnVisible(GMC_ERRORS_COLUMN) || isSpecialColumnVisible(GMC_DESCRIPTION_COLUMN)) && (() => {
                                  const errors = Number(p.gmc_error_count || 0);
                                  const warnings = Number(p.gmc_warning_count || 0);
                                  const issues = Number(p.gmc_issue_count || 0);
                                  const reasons = (p.gmc_top_issues || []).map(issue => issue.description).filter(Boolean);
                                  const codes = (p.gmc_top_codes || []).map(issue => issue.code).filter(Boolean);
                                  const disapproved = Number(p.gmc_shopping_disapproved_count || 0) + Number(p.gmc_local_disapproved_count || 0);
                                  const hasIssues = errors > 0 || warnings > 0 || issues > 0 || reasons.length > 0 || codes.length > 0 || disapproved > 0;
                                  const hasData = Number(p.gmc_status_rows || 0) > 0 || hasIssues;
                                  const summary = disapproved > 0 ? "Disapproved" : hasIssues ? "GMC issues" : hasData ? p.gmc_snapshot_partial ? "No issues in scanned offers" : "No errors" : gmcLoading ? "Loading GMC…" : gmcError ? "GMC unavailable" : "No GMC data";
                                  const issueDetails = p.gmc_issue_details?.length ? p.gmc_issue_details : (reasons.length ? reasons : codes).map(name => ({ description: name, detail: null, code: null, severity: null, countries: [] as string[] }));
                                  const showName = isSpecialColumnVisible(GMC_ERRORS_COLUMN);
                                  const showDescription = isSpecialColumnVisible(GMC_DESCRIPTION_COLUMN);
                                  const renderIssueName = (issue: (typeof issueDetails)[number], index: number) => (
                                    <div className="flex items-start gap-2 whitespace-normal break-words px-3 py-3 text-[12px] font-semibold leading-5 text-dark-text">
                                      <span className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] ${issue.severity === "warning" ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "bg-red-500/10 text-red-700 dark:text-red-300"}`}>{index + 1}</span>
                                      <div className="min-w-0">
                                        <span>{issue.description || issue.code?.replace(/_/g, " ") || "Unnamed GMC issue"}</span>
                                        <div className="mt-1.5" aria-label="Affected countries">
                                          {issue.countries?.length ? <CountryBadges values={issue.countries} /> : <span className="text-[10px] font-normal text-dark-text3">Countries unavailable</span>}
                                        </div>
                                      </div>
                                    </div>
                                  );
                                  const renderIssueDescription = (issue: (typeof issueDetails)[number], index: number) => (
                                    <div className="flex items-start gap-2 px-3 py-3 text-[12px] leading-5 text-dark-text2">
                                      <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-dark-bg3 text-[10px] font-semibold text-dark-text3">{index + 1}</span>
                                      <span className="whitespace-pre-wrap break-words">{issue.detail?.trim() || "No detailed explanation provided in saved GMC data."}</span>
                                    </div>
                                  );
                                  if (issueDetails.length > 0) {
                                    // Keep paired issue rows aligned while the two columns are adjacent.
                                    const paired = showName && showDescription && !activeProductPins.includes(GMC_ERRORS_COLUMN) && !activeProductPins.includes(GMC_DESCRIPTION_COLUMN) && customLabelColumnOrder.indexOf(GMC_DESCRIPTION_COLUMN) === customLabelColumnOrder.indexOf(GMC_ERRORS_COLUMN) + 1;
                                    if (paired) return (
                                      <td key="gmc-pair" data-col={GMC_ERRORS_COLUMN} colSpan={2} className="min-w-[590px] !p-0 !text-left">
                                        <ol className="py-1">
                                          {issueDetails.map((issue, index) => <li key={index} className="grid grid-cols-[230px_minmax(360px,1fr)] items-start border-b border-dark-border/40 last:border-b-0">
                                            {renderIssueName(issue, index)}
                                            {renderIssueDescription(issue, index)}
                                          </li>)}
                                        </ol>
                                      </td>
                                    );
                                    return [
                                      showName && <td key="gmc-name" data-col={GMC_ERRORS_COLUMN} className="w-[230px] min-w-[230px] !p-0 !text-left align-top">
                                        <ol className="py-1">{issueDetails.map((issue, index) => <li key={index} className="border-b border-dark-border/40 last:border-b-0">{renderIssueName(issue, index)}</li>)}</ol>
                                      </td>,
                                      showDescription && <td key="gmc-description" data-col={GMC_DESCRIPTION_COLUMN} className="w-[360px] min-w-[360px] !p-0 !text-left align-top">
                                        <ol className="py-1">{issueDetails.map((issue, index) => <li key={index} className="border-b border-dark-border/40 last:border-b-0">{renderIssueDescription(issue, index)}</li>)}</ol>
                                      </td>,
                                    ];
                                  }
                                  return [
                                    showName && <td key="gmc-name" data-col={GMC_ERRORS_COLUMN} className="w-[230px] min-w-[230px] px-3 py-3 text-center align-middle">
                                      <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold ${errors > 0 || disapproved > 0 ? "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300" : hasIssues ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300" : hasData ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "border-dark-border text-dark-text3"}`}>
                                        {hasIssues && <AlertTriangle size={11} aria-hidden />}
                                        {summary}
                                      </span>
                                    </td>,
                                    showDescription && <td key="gmc-description" data-col={GMC_DESCRIPTION_COLUMN} className="w-[360px] min-w-[360px] max-w-[420px] px-3 py-3 text-center align-middle">
                                      <span className="text-[11px] text-dark-text3">{hasIssues ? "No issue description provided in saved GMC data." : "—"}</span>
                                    </td>,
                                  ];
                                })()}
                                {GOOGLE_LABEL_TABLE_FIELDS.map(labelField => {
                                  if (!isTableColumnVisible(labelField.column)) return null;
                                  const draft = getRowCustomLabelDraft(p, labelField.key);
                                  const saved = savedCustomLabelQueue[customLabelDraftId(p.style_number, labelField.key)];
                                  const original = getCustomLabelValue(p, labelField.key);
                                  const dirty = draft.trim() !== original;
                                  const queued = Boolean(saved);
                                  const needsSave = dirty && (!saved || saved.label !== draft.trim());
                                  const canRevert = dirty || queued;
                                  const focusKey = `${p.style_number}:${labelField.column}`;
                                  return (
                                    <td key={labelField.column} data-col={labelField.column} className="px-1 py-1 text-center align-middle w-[210px] min-w-[210px]">
                                      <div className="relative inline-flex items-center justify-center w-[164px]">
                                        <input
                                          ref={(node) => { productEditInputRefs.current[focusKey] = node; }}
                                          value={draft}
                                          disabled={!canEditPrice || !auth.canSubEditPrices("products")}
                                          onFocus={e => rememberProductEditFocus(focusKey, e.currentTarget)}
                                          onChange={e => { rememberProductEditFocus(focusKey, e.currentTarget); updateRowCustomLabelDraft(p, e.target.value, labelField.key); }}
                                          onBlur={() => handleProductEditBlur(focusKey, () => { if (needsSave) saveRowCustomLabel(p, labelField.key); })}
                                          className={`input-field h-7 w-[140px] px-2 text-center text-[11px] ${queued ? "border-cyan-500/60 text-cyan-200" : ""} disabled:opacity-50 disabled:cursor-not-allowed`}
                                          placeholder="-"
                                          title={queued ? `Queued for ${labelField.field} push` : labelField.field}
                                        />
                                        {canEditPrice && auth.canEdit("shopify_push") && auth.canSubEditPrices("products") && (
                                          <div className={`absolute -right-1 top-1/2 -translate-y-1/2 flex items-center justify-center ${canRevert ? "" : "invisible pointer-events-none"}`}>
                                            <button
                                              onMouseDown={(e) => e.preventDefault()}
                                              onClick={() => revertRowCustomLabel(p, labelField.key)}
                                              disabled={pushingCustomLabelStyle === p.style_number}
                                              className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                                              title={`Revert ${labelField.field}`}
                                            >
                                              <X size={10} />
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    </td>
                                  );
                                })}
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
                                {/* Views (clickable ? graph popup) */}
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
                                {/* Sold (clickable ? graph popup) */}
                                {isTableColumnVisible("sold") && <td data-col="sold" className="px-2 text-center">
                                  {(() => {
                                    const soldFields = metricWindow === "60d" ? ["units_sold_60d"] : metricWindow === "90d" ? ["units_sold_90d"] : metricWindow === "12m" ? ["units_sold_12m", "sold_12"] : ["units_sold_30d", "units_sold_90d"];
                                    if (!soldFields.some(field => (p as any)[field] != null)) return <span title="Sold data is unavailable for this style and period">-</span>;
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

                                {isTableColumnVisible("daysOfInventory") && <td data-col="daysOfInventory" className="px-2 text-center">
                                  {(() => {
                                    const days = getDaysOfInventory(p, metricWindow);
                                    const status = days === null ? null
                                      : days > 180 ? { label: "Critical Overstock / Dead Stock", color: "border-red-300 bg-red-50 text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300" }
                                        : days >= 30 && days <= 90 ? { label: "Healthy / Normal", color: "border-yellow-300 bg-yellow-50 text-yellow-800 dark:border-yellow-500/40 dark:bg-yellow-500/10 dark:text-yellow-300" }
                                          : days < 15 ? { label: "Low Stock / Reorder Soon", color: "border-green-300 bg-green-50 text-green-700 dark:border-green-500/40 dark:bg-green-500/10 dark:text-green-300" }
                                            : null;
                                    const description = days === null
                                      ? `No estimate: no retail sales in the selected ${metricWindow} period or data unavailable`
                                      : `${status?.label || "Outside marked ranges"}: ${days.toLocaleString(undefined, { maximumFractionDigits: 1 })} days of supply. Based on Retail Sold in the selected ${metricWindow} period.`;
                                    return <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${status?.color || "border-dark-border bg-dark-bg2 text-dark-text2"}`} title={description} aria-label={description}>
                                      {status && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />}
                                      {days === null ? "\u2014" : days.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                    </span>;
                                  })()}
                                </td>}
                                {isTableColumnVisible("totalReviews") && <td data-col="totalReviews" className="px-2 text-center">
                                  <span className="font-semibold text-indigo-300">{(p.total_reviews || 0).toLocaleString()}</span>
                                </td>}
                                {isTableColumnVisible("avgRating") && <td data-col="avgRating" className="px-2 text-center">
                                  <span className="font-semibold text-amber-300">{(p.avg_rating || 0) > 0 ? Number(p.avg_rating).toFixed(1) : "-"}</span>
                                </td>}
                                {isTableColumnVisible("tdoChannelStatus") && <td data-col="tdoChannelStatus" className="px-2">
                                  <span className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${tdoChannelStatusInfo.cls}`}>
                                    <span className={`h-2 w-2 rounded-full ${tdoChannelStatusInfo.dot}`} />
                                    <span className="truncate">{tdoChannelStatusInfo.label}</span>
                                  </span>
                                  {tab === "issues" && <p className="mt-2 text-[10px] leading-snug text-slate-500 dark:text-dark-text3">{tdoChannelStatusInfo.label === "Active" ? "Live and available in TDO" : tdoChannelStatusInfo.label === "Draft" ? "Saved in TDO, but not published" : tdoChannelStatusInfo.label === "Unavailable" ? "No TDO listing record found" : "Review the product's TDO listing status"}</p>}
                                </td>}

                                {/* Inventory Issues */}
                                {isTableColumnVisible("inventoryIssues") && <td data-col="inventoryIssues" className="px-2 py-2 overflow-visible align-middle">
                                  <div className="inline-flex items-center justify-center gap-1">
                                    <span className="w-5 shrink-0" aria-hidden />
                                    <button
                                      type="button"
                                      onClick={(event) => {
                                        event.currentTarget.blur();
                                        if (auth.canSubEditInventory("products")) {
                                          if (canOpenProductInventory) setInventoryKpiProduct(p);
                                        } else {
                                          triggerToast("Insufficient permissions to view inventory popup", "warning", "Access Denied");
                                        }
                                      }}
                                      className={`inline-flex ${tab === "issues" ? "min-w-[128px]" : "w-[96px]"} justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none transition hover:brightness-125 ${inventoryIssueInfo.cls}`}
                                    >
                                      <span className="truncate">{tab === "issues" && inventoryIssueInfo.chips.some(chip => chip.endsWith(" mismatch")) ? "Inventory mismatch" : inventoryIssueInfo.chips.length ? inventoryIssueInfo.chips[0] : inventoryIssueInfo.label}</span>
                                    </button>
                                    {tab !== "issues" && inventoryIssueInfo.chips.length > 1 ? <OverflowPills label="More inventory issues"
                                      className="inline-flex w-5 shrink-0 justify-center rounded bg-indigo-500/20 py-0.5 text-[9px] font-bold leading-4 text-indigo-600 ring-1 ring-indigo-500/20 hover:bg-indigo-500/30 dark:text-indigo-300"
                                      items={inventoryIssueInfo.chips.slice(1).map(chip => <span key={chip} className={`rounded-md border px-2 py-1 text-[10px] font-semibold ${inventoryIssueInfo.cls}`}>{chip}</span>)}
                                    /> : <span className="w-5 shrink-0" aria-hidden />}
                                  </div>
                                  {tab === "issues" && <div className="mx-auto mt-2 grid max-w-[280px] min-w-[220px] grid-cols-4 gap-1">
                                    {inventoryIssueInfo.storeValues.map(store => {
                                      const baseline = inventoryIssueInfo.storeValues.find(value => value.label === "TDO")?.value;
                                      const differs = store.value !== null && baseline != null && store.value !== baseline;
                                      return <div key={store.label} className={`rounded-md border px-1.5 py-1 ${store.value === null ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300" : differs ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300" : store.label === "TDO" ? "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300" : "border-slate-200/70 bg-slate-50 text-slate-700 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2"}`}>
                                        <div className="text-[9px] font-semibold tracking-wide opacity-75">{store.label}</div>
                                        <div className="mt-0.5 text-[11px] font-semibold tabular-nums">{store.value === null ? "No data" : store.value.toLocaleString()}</div>
                                      </div>;
                                    })}
                                  </div>}
                                </td>}
                                {issueComparison && ISSUE_COMPARE_STORES.flatMap(store => ISSUE_COMPARE_FIELDS.filter(field => isSpecialColumnVisible(`${store.key}:${field.key}`)).map(field => (
                                  <td
                                    key={`${store.key}:${field.key}`}
                                    data-col={`${store.key}:${field.key}`}
                                    className={`${field.key === "listing" ? "px-0" : "px-1.5"} py-1 align-middle`}
                                  >
                                    {field.key === "listing"
                                      ? <ListingIssues summary={listingChecks.rows[p.style_number]?.[store.key]} loading={listingChecks.checking && !listingChecks.rows[p.style_number]?.[store.key]} error={listingChecks.error} retrying={listingChecks.retrying} issueFilter={listingIssueFilter} />
                                      : <IssueMetricValue metric={issueComparison[store.key][field.key]} />}
                                  </td>
                                )))}
                                {/* Status (merged TDO/WDO/KOS/IM) */}
                                {isTableColumnVisible("status") && <td data-col="status" className="px-2 py-2 overflow-visible align-middle">
                                  <div className="inline-flex items-center justify-center gap-1">
                                    <span className="w-5 shrink-0" aria-hidden />
                                    <span
                                      className={`inline-flex w-[96px] items-center justify-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${statusInfo.cls}`}
                                    >
                                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusInfo.dot}`} />
                                      <span className="truncate">{statusInfo.chips.length ? statusInfo.chips[0] : statusInfo.label}</span>
                                    </span>
                                    {statusInfo.chips.length > 1 ? <OverflowPills label="More channel statuses"
                                      className="inline-flex w-5 shrink-0 justify-center rounded bg-indigo-500/20 py-0.5 text-[9px] font-bold leading-4 text-indigo-600 ring-1 ring-indigo-500/20 hover:bg-indigo-500/30 dark:text-indigo-300"
                                      items={statusInfo.chips.slice(1).map(chip => <span key={chip} className={`rounded-md border px-2 py-1 text-[10px] font-semibold ${statusInfo.cls}`}>{chip}</span>)}
                                    /> : <span className="w-5 shrink-0" aria-hidden />}
                                  </div>
                                  {tab === "issues" && <p className={`mx-auto mt-2 max-w-[200px] whitespace-normal text-[11px] leading-relaxed ${statusInfo.chips.length ? "text-slate-700 dark:text-dark-text2" : "text-slate-500 dark:text-dark-text3"}`}>{statusInfo.chips.length ? statusInfo.explanation : "All channel listings are healthy"}</p>}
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
                                    if (isEditing && canEditProductNotes) {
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
                                          className="mx-auto block min-h-[58px] w-[124px] resize-y rounded-md border border-indigo-500/40 bg-dark-bg3 px-2 py-1 text-center text-[10px] leading-tight text-dark-text outline-none focus:border-indigo-400"
                                          placeholder="Add notes..."
                                          disabled={savingNoteStyle === style}
                                        />
                                      );
                                    }
                                    return (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          if (!canEditProductNotes) return;
                                          setNoteDrafts(prev => ({ ...prev, [style]: savedNote }));
                                          setEditingNoteStyle(style);
                                        }}
                                        className={`mx-auto block w-[124px] rounded-md border px-2 py-1 text-center text-[10px] leading-tight transition ${(canEditProductNotes) ? "border-dark-border bg-dark-bg3/70 text-dark-text2 hover:border-indigo-500/50 hover:text-dark-text" : "border-transparent text-dark-text3 pointer-events-none"}`}
                                        title={(canEditProductNotes) ? "Click to edit note" : savedNote}
                                      >
                                        <span className={savedNote ? "line-clamp-3" : "text-dark-text3"}>{savingNoteStyle === style ? "Saving..." : savedNote || "Add note"}</span>
                                      </button>
                                    );
                                  })()}
                                </td>}
                                {isTableColumnVisible("createdAt") && <td data-col="createdAt" className="px-2 w-[110px] text-[10px] text-dark-text2 whitespace-nowrap">
                                  {p.date_created ? new Date(p.date_created).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" }) : "-"}
                                </td>}
                                {foreignColumns.map(column => <td key={column.key} data-col={column.key} className="px-2 py-2 text-center" title={column.key.startsWith("linked:") ? "Shared from the source tab; edit the value there" : undefined}>{linkedColumnValue(column.key, p)}</td>)}
                                <PC.Cells rowId={p.style_number} />
                              </AdjustableProductRow>
                            );
                          })}</TableLoadingBoundary>}
                        </tbody>
                      </table>
                    </div>

                    <div className={isPagedProductTab ? "shrink-0 [&>div>div:last-child]:min-w-0 [&>div>div:last-child]:max-w-full [&>div>div:last-child]:flex-wrap" : "shrink-0"}>
                      <ProductTablePagination
                        page={page}
                        totalPages={totalPages}
                        pageSize={pageSize}
                        totalCount={total}
                        noun="products"
                        onPageChange={setPage}
                        pageSizeControl={isPagedProductTab ? (
                          <ProductSelect value={pageSize} onChange={event => { setAllPageSize(Number(event.target.value)); setPage(1); }} aria-label="Rows per page" className="input-field mr-1 h-8 min-w-[112px] py-0 text-[10px]">
                            {[50, 100, 250, 500, 1000].map(size => <option key={size} value={size}>{size}/page</option>)}
                          </ProductSelect>
                        ) : undefined}
                      />
                    </div>
                  </div>
                </>
              )
              }

              {/* ------- SKU ANALYSIS TAB (unchanged) ------- */}
              {tab === "sku" && <LazyPane label="SKU analysis"><SkuAnalysisPanel data={skuData} /></LazyPane>}


              {openTagsDropdownStyle && canFeature("all") && auth.canSubEditPushViewTags("products") && (() => {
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
                                  <table className="w-full text-xs">
                                    <thead className="sticky top-0 z-10 bg-dark-bg2 text-[10px] uppercase tracking-wider text-dark-text3">
                                      <tr>
                                        <th className="px-2 py-2.5 text-left font-semibold">Tag</th>
                                        <th className="w-20 px-2 py-2.5 text-right font-semibold">Count</th>
                                        <th className="w-24 px-2 py-2.5 text-right font-semibold">Action</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {modalAvailableTags.map(({ tag, count }) => {
                                        const selected = modalTagKeys.has(tagKey(tag));
                                        return (
                                          <tr key={tag} className={"border-t border-dark-border/50 transition-colors " + (selected ? "bg-emerald-500/[0.05]" : "hover:bg-dark-bg3/50")}>
                                            <td className="px-2 py-2 text-dark-text2"><div className="truncate font-medium" title={tag}>{tag}</div></td>
                                            <td className="px-2 py-2 text-right font-mono text-[11px] text-dark-text3">{count}</td>
                                            <td className="px-2 py-2 text-right">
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
                                  </table>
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

              {hoverPreview && canFeature("image") && !enlargedImg && isTableColumnVisible("image") && createPortal(
                <div
                  className="pointer-events-none fixed h-56 w-40 overflow-hidden rounded-xl border border-dark-border bg-dark-bg3 shadow-2xl"
                  style={{ left: hoverPreview.left, top: hoverPreview.top, zIndex: 2147483647 }}
                >
                  <img src={hoverPreview.url} alt={hoverPreview.style} className="h-full w-full object-cover" />
                </div>,
                document.body,
              )}
              {enlargedImg && canFeature("image") && createPortal(
                <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/75 p-8" onClick={() => setEnlargedImg(null)}>
                  <div className="relative max-h-[80vh] max-w-lg overflow-hidden rounded-2xl border border-dark-border shadow-2xl" onClick={e => e.stopPropagation()}>
                    <img src={enlargedImg} alt="Enlarged" className="max-h-[80vh] max-w-full bg-black object-contain" />
                    <button onClick={() => setEnlargedImg(null)}
                      className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80">
                      <X size={14} />
                    </button>
                  </div>
                </div>,
                document.body,
              )}

              {/* ------- Graph Popup (Views or Sold) ------- */}
              {/* Inventory KPI Modal */}
              {
                inventoryKpiProduct && canOpenProductInventory && (() => {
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

                  return createPortal(
                    <>
                      <div className="tdo-dialog-scrim fixed inset-0 z-[100000] bg-slate-950/35 backdrop-blur-sm" onClick={() => setInventoryKpiProduct(null)} />
                      <div className="fixed inset-0 z-[100001] flex items-center justify-center p-6" onClick={() => setInventoryKpiProduct(null)}>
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
                    </>,
                    document.body,
                  );
                })()
              }
              {
                gmcApprovalProduct && canFeature("gmc_approval") && !assignTaskProduct && createPortal(
                  <>
                    <div className="tdo-dialog-scrim fixed inset-0 z-[140]" onClick={() => setGmcApprovalProduct(null)} />
                    <div className="fixed inset-0 z-[141] flex items-center justify-center p-4 sm:p-6" onClick={() => setGmcApprovalProduct(null)} role="dialog" aria-modal="true" aria-labelledby="gmc-approval-title">
                      <div className="tdo-dialog-panel flex max-h-[calc(100dvh-3rem)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
                        <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4 sm:px-6">
                          <div className="flex items-center gap-3">
                            <span className="hidden rounded-xl bg-indigo-500/10 p-2.5 text-indigo-600 dark:text-indigo-300 sm:block"><ShoppingBag size={20} /></span>
                            <div>
                              <div id="gmc-approval-title" className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">GMC Product Details</div>
                              <div className="mt-1 text-lg font-bold text-dark-text">Style {gmcApprovalProduct.style_number}</div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              disabled={!canFeature("work_actions")} onClick={() => openAssignTaskForProduct(gmcApprovalProduct, "gmc")}
                              className="flex items-center gap-1.5 rounded-lg border border-indigo-500/20 bg-indigo-500/10 px-3 py-2 text-xs font-medium text-indigo-600 transition-colors hover:bg-indigo-500/20 disabled:opacity-40 dark:text-indigo-300"
                              title="Assign a work order for this product"
                            >
                              <ClipboardList size={13} /> Assign Task
                            </button>
                            <button aria-label="Close GMC details" onClick={() => setGmcApprovalProduct(null)} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
                              <X size={16} />
                            </button>
                          </div>
                        </div>

                        <GmcProductDetails key={String(gmcApprovalProduct.tdo_product_id || gmcApprovalProduct.style_number)} product={gmcApprovalProduct} onSynced={() => { void fetchProducts({ preserveScroll: true }); }} syncStatus={gmcSyncStatus} country={tab === "customLabel" ? gmcCountry : "all"} onCountryChange={tab === "customLabel" ? setGmcCountry : undefined} />
                      </div>
                    </div>
                  </>, document.body
                )
              }

              {assignTaskProduct && canFeature("work_actions") && createPortal(
                <div className="relative z-[150]">
                  <LazyPane label="work order"><ProductWorkOrderModal
                    product={{
                      styleNumber: assignTaskProduct.style_number,
                      vendor: assignTaskProduct.vendor || undefined,
                      price: assignTaskProduct.tdo_price ?? null,
                      status: assignTaskProduct.gmc_approval_status || undefined,
                      imageUrl: assignTaskProduct.first_image_url || undefined,
                    }}
                    initialTitle={assignTaskSource === "gmc" ? `GMC ${getGmcApprovalInfo(assignTaskProduct).label}: ${assignTaskProduct.style_number}` : `Product Task: ${assignTaskProduct.style_number}`}
                    initialDescription={assignTaskSource === "gmc" ? buildGmcTaskDescription(assignTaskProduct) : buildProductTaskDescription(assignTaskProduct)}
                    onClose={() => setAssignTaskProduct(null)}
                    onSuccess={() => setAssignTaskProduct(null)}
                  /></LazyPane>
                </div>, document.body
              )}

              {showPushHistory && canFeature("push_history") && createPortal(
                <>
                  {/* Portaled above the page. The Master Product header and the push
              toolbar are z-120, so an in-page popup at z-100 lets those rows
              paint through the dialog. */}
                  <div className="theme-overlay fixed inset-0 z-[140] backdrop-blur-[1px]" onClick={() => setShowPushHistory(false)} />
                  <div className="fixed inset-0 z-[141] flex items-center justify-center p-6" onClick={() => setShowPushHistory(false)}>
                    <div role="dialog" aria-modal="true" aria-label="Push history" className="flex h-[min(600px,calc(100dvh-48px))] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
                      <div className="flex shrink-0 items-start justify-between gap-4 border-b border-dark-border px-5 py-4">
                        <div>
                          <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Same-day Push History</div>
                          <h3 className="mt-1 text-base font-bold text-dark-text">Shopify & Faire Push History</h3>
                          <p className="mt-1 text-xs text-dark-text3">{pushHistory?.date || todayForPushHistory()}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="flex items-center gap-1.5 rounded-lg border border-dark-border bg-dark-bg px-2.5 py-1.5 shadow-inner">
                            <Calendar size={14} className="text-indigo-400" />
                            <input
                              type="date"
                              value={pushHistoryDate}
                              min={minPushHistoryDate()}
                              max={todayForPushHistory()}
                              onChange={e => {
                                const val = e.target.value;
                                if (val) {
                                  setPushHistoryDate(val);
                                  setPushHistoryAccountFilter("all");
                                  loadPushHistory(val);
                                }
                              }}
                              className="bg-transparent text-xs font-semibold text-dark-text focus:outline-none cursor-pointer"
                            />
                          </div>
                          <ProductSelect
                            value={pushHistoryAccountFilter}
                            onChange={e => setPushHistoryAccountFilter(e.target.value)}
                            className="h-9 min-w-[150px] rounded-lg border border-dark-border bg-dark-bg px-2.5 text-xs font-semibold text-dark-text focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                            title="Filter push history by account"
                          >
                            <option value="all">All Accounts</option>
                            {pushHistoryAccountOptions.map(name => (
                              <option key={name} value={name}>{name}</option>
                            ))}
                          </ProductSelect>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                const t = todayForPushHistory();
                                setPushHistoryDate(t);
                                setPushHistoryAccountFilter("all");
                                loadPushHistory(t);
                              }}
                              className={`rounded-md px-2 py-1.5 text-xs font-semibold transition-all ${pushHistoryDate === todayForPushHistory() ? "bg-indigo-600 text-white shadow" : "border border-dark-border bg-dark-bg text-dark-text2 hover:text-dark-text"}`}
                            >
                              Today
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const d = new Date();
                                d.setDate(d.getDate() - 1);
                                const y = d.getFullYear();
                                const m = String(d.getMonth() + 1).padStart(2, "0");
                                const day = String(d.getDate()).padStart(2, "0");
                                const yest = `${y}-${m}-${day}`;
                                setPushHistoryDate(yest);
                                setPushHistoryAccountFilter("all");
                                loadPushHistory(yest);
                              }}
                              className={`rounded-md px-2 py-1.5 text-xs font-semibold transition-all ${pushHistoryDate !== todayForPushHistory() ? "bg-indigo-600/30 text-indigo-300 border border-indigo-500/40" : "border border-dark-border bg-dark-bg text-dark-text2 hover:text-dark-text"}`}
                            >
                              Yesterday
                            </button>
                          </div>
                          <a
                            href="https://docs.google.com/spreadsheets/d/1gZsdYocHDpvb8h4nICQNkH8K0alHus9HkQySBd2WRUY/edit?gid=0#gid=0"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 transition-colors"
                            title="Open Push History Google Sheet"
                          >
                            <ExternalLink size={13} />
                            <span>Open Sheet</span>
                          </a>
                          <button aria-busy={Boolean(syncingSheet)}
                            type="button"
                            onClick={handleSyncPushHistorySheet}
                            hidden={!canFeature("sync_push_history")}
                            disabled={syncingSheet}
                            className="flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/15 px-3 py-1.5 text-xs font-bold text-indigo-300 hover:bg-indigo-500/25 disabled:opacity-50 transition-colors"
                            title="Sync selected date push history entries to Google Sheet"
                          >
                            <RefreshCw size={13} />
                            <span>{syncingSheet ? "Syncing..." : "Sync Sheet"}</span>
                          </button>
                          <button aria-busy={Boolean(pushHistoryLoading)} type="button" className="btn-secondary h-9" onClick={() => loadPushHistory(pushHistoryDate)} disabled={pushHistoryLoading}>
                            <RefreshCw size={13} />
                            {(pushHistoryLoading) ? "Refreshing…" : "Refresh"}
                          </button>
                          <button type="button" className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" onClick={() => setShowPushHistory(false)} title="Close">
                            <X size={18} />
                          </button>
                        </div>
                      </div>

                      <div className="flex min-h-0 flex-1 flex-col p-5">
                        {pushHistoryError && (
                          <div className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-300">
                            {pushHistoryError}
                          </div>
                        )}

                        <div className="mb-4 grid grid-cols-4 gap-3">
                          <button
                            type="button"
                            onClick={() => setPushHistoryFilter("all")}
                            className={`rounded-lg border px-3 py-3 text-left transition-all ${pushHistoryFilter === "all" ? "border-indigo-500 bg-indigo-500/15 ring-2 ring-indigo-500/30" : "border-dark-border bg-dark-bg hover:bg-dark-bg/80"}`}
                          >
                            <div className="text-[10px] font-bold uppercase text-dark-text3">Total</div>
                            <div className="mt-1 text-xl font-black text-dark-text">{pushHistoryFilteredSummary.total}</div>
                          </button>
                          <button
                            type="button"
                            onClick={() => setPushHistoryFilter("done")}
                            className={`rounded-lg border px-3 py-3 text-left transition-all ${pushHistoryFilter === "done" ? "border-emerald-500 bg-emerald-500/25 ring-2 ring-emerald-500/40" : "border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/20"}`}
                          >
                            <div className="text-[10px] font-bold uppercase text-emerald-300/80">Done</div>
                            <div className="mt-1 text-xl font-black text-emerald-300">{pushHistoryFilteredSummary.done}</div>
                          </button>
                          <button
                            type="button"
                            onClick={() => setPushHistoryFilter("failed")}
                            className={`rounded-lg border px-3 py-3 text-left transition-all ${pushHistoryFilter === "failed" ? "border-red-500 bg-red-500/25 ring-2 ring-red-500/40" : "border-red-500/25 bg-red-500/10 hover:bg-red-500/20"}`}
                          >
                            <div className="text-[10px] font-bold uppercase text-red-300/80">Failed</div>
                            <div className="mt-1 text-xl font-black text-red-300">{pushHistoryFilteredSummary.failed}</div>
                          </button>
                          <button
                            type="button"
                            onClick={() => setPushHistoryFilter("pending")}
                            className={`rounded-lg border px-3 py-3 text-left transition-all ${pushHistoryFilter === "pending" ? "border-indigo-500 bg-indigo-500/25 ring-2 ring-indigo-500/40" : "border-indigo-500/25 bg-indigo-500/10 hover:bg-indigo-500/20"}`}
                          >
                            <div className="text-[10px] font-bold uppercase text-indigo-300/80">Pending</div>
                            <div className="mt-1 text-xl font-black text-indigo-300">{pushHistoryFilteredSummary.pending}</div>
                          </button>
                        </div>

                        <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-dark-border">
                          <table className="min-w-full text-xs">
                            <thead className="sticky top-0 bg-dark-bg2 text-dark-text3">
                              <tr>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Time</th>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Style</th>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Store</th>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Pushed By</th>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Action</th>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Status</th>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Pushed Retail Price</th>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Pushed Wholesale Price</th>
                                <th className="px-2 py-2.5 text-left font-semibold uppercase">Message</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-dark-border/50">
                              {<TableLoadingBoundary loading={Boolean(pushHistoryLoading && (!pushHistory || pushHistory.date !== pushHistoryDate))} colSpan={9} skeleton={<PageSkeleton name="history" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={5} rowHeight={40} columns={["Time", "Style", "Store", "Pushed By", "Action", "Status", "Pushed Retail Price", "Pushed Wholesale Price", "Message"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "11.11%" }))} /></PageSkeleton>}>{(() => {
                                const historyRows = pushHistoryAccountRows.filter(item => {
                                  if (pushHistoryFilter === "all") return true;
                                  return String(item.status || "").toLowerCase() === pushHistoryFilter;
                                });
                                if (historyRows.length === 0) {
                                  return <tr><td colSpan={9} className="px-3 py-8 text-center text-dark-text3">No {pushHistoryFilter === "all" ? "" : pushHistoryFilter} pushes found{pushHistoryAccountFilter === "all" ? "" : ` for ${pushHistoryAccountFilter}`} on this date.</td></tr>;
                                }
                                return historyRows.map(item => (
                                  <tr key={item.id} className="hover:bg-dark-bg3/50 h-10">
                                    <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{fmtPushHistoryTime(item.processed_at || item.created_at)}</td>
                                    <td className="whitespace-nowrap px-2 py-2 font-bold text-indigo-300">
                                      <div className="inline-flex items-center gap-1.5">
                                        <span>{item.style_number}</span>
                                        {item.admin_link && item.admin_link.startsWith("http") && (
                                          <a
                                            href={item.admin_link}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="inline-flex items-center gap-1 rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/25 hover:text-indigo-200"
                                            title="Open Product Link"
                                          >
                                            <span>Link</span>
                                            <ExternalLink size={10} />
                                          </a>
                                        )}
                                      </div>
                                    </td>
                                    <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{pushHistoryStoreLabel(item)}</td>
                                    <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{pushHistoryPushedBy(item)}</td>
                                    <td className="whitespace-nowrap px-2 py-2 text-dark-text">{pushActionLabel(item.action_type)}</td>
                                    <td className="whitespace-nowrap px-2 py-2">
                                      <span className={`rounded-md px-2 py-1 text-[10px] font-bold uppercase ${item.status === "done" ? "bg-emerald-500/15 text-emerald-300" : item.status === "failed" ? "bg-red-500/15 text-red-300" : "bg-indigo-500/15 text-indigo-300"}`}>
                                        {item.status}
                                      </span>
                                    </td>
                                    <td className="whitespace-nowrap px-2 py-2 font-semibold text-dark-text2">{pushedHistoryPrices(item).retail}</td>

                                    <td className="whitespace-nowrap px-2 py-2 font-semibold text-dark-text2">{pushedHistoryPrices(item).wholesale}</td>

                                    <td className="max-w-[360px] px-2 py-2 text-dark-text2">
                                      <span className="line-clamp-2" title={formatPushHistoryMessage(item)}>{formatPushHistoryMessage(item)}</span>
                                    </td>
                                  </tr>
                                ));
                              })()}</TableLoadingBoundary>}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  </div>
                </>,
                document.body,
              )}

              {pricePushing && !showSavedPriceQueue && (
                <button
                  type="button"
                  onClick={() => canViewPrice && setShowSavedPriceQueue(true)}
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
                            {pricePushTarget === "faire" ? "Faire Price Push" : pricePushTarget === "faire_im" ? "Faire IM Price Push" : "Shopify Price Push"}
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
                  onClick={() => canFeature("all") && auth.canSubEditPushViewTags("products") && setShowSavedTagQueue(true)}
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

              {showSavedPriceQueue && canViewPrice && (
                <>
                  <div className="tdo-dialog-scrim fixed inset-0 z-[140] bg-slate-950/30 backdrop-blur-md" onClick={() => setShowSavedPriceQueue(false)} />
                  <div className="fixed inset-0 z-[141] flex items-center justify-center overflow-y-auto p-3 sm:p-6" onClick={() => setShowSavedPriceQueue(false)} role="dialog" aria-modal="true" aria-labelledby="push-price-queue-title">
                    <div className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl sm:max-h-[calc(100dvh-3rem)]" onClick={e => e.stopPropagation()}>
                      <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                        <div>
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">
                            {pricePushTarget === "faire" ? "Push to Faire" : pricePushTarget === "faire_im" ? "Push to Faire IM" : pricePushTarget === "shopify" ? "Push to Shopify" : "Push Price Queue"}
                          </div>
                          <div id="push-price-queue-title" className="mt-1 text-sm font-bold text-dark-text">
                            {pricePushTarget === "faire"
                              ? `${priceQueueDisplayCount} ready to push to Faire`
                              : pricePushTarget === "faire_im"
                                ? `${priceQueueDisplayCount} ready to push to Faire IM`
                                : pricePushTarget === "shopify"
                                  ? `${priceQueueDisplayCount} ready to push to Shopify`
                                  : `${savedPriceItems.length} price update${savedPriceItems.length === 1 ? "" : "s"} ready to push`}
                          </div>
                        </div>
                        <button onClick={() => setShowSavedPriceQueue(false)} className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
                          <X size={16} />
                        </button>
                      </div>

                      <div className="shrink-0 border-b border-dark-border px-5 py-4">
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[120px_1fr]">
                          <div className="relative mx-auto flex h-28 w-28 items-center justify-center rounded-full border border-dark-border bg-dark-bg3 sm:mx-0">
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
                              <button
                                type="button"
                                onClick={() => setPushQueueTab("queued")}
                                className={`rounded-lg border px-3 py-2 text-left transition-all ${pushQueueTab === "queued" ? "border-indigo-500 bg-indigo-500/25 ring-2 ring-indigo-500/40" : "border-indigo-500/25 bg-indigo-500/10 hover:bg-indigo-500/20"}`}
                              >
                                <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-indigo-300">
                                  <span className="h-2 w-2 rounded-full bg-indigo-400" /> Queued
                                </div>
                                <div className="mt-1 text-lg font-bold text-indigo-200">{priceQueueDisplayCount}</div>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setPushQueueTab("pushed");
                                  if (!pushHistory) loadPushHistory();
                                }}
                                className={`rounded-lg border px-3 py-2 text-left transition-all ${pushQueueTab === "pushed" ? "border-emerald-500 bg-emerald-500/25 ring-2 ring-emerald-500/40" : "border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/20"}`}
                              >
                                <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-emerald-300">
                                  <span className="h-2 w-2 rounded-full bg-emerald-400" /> Pushed
                                </div>
                                <div className="mt-1 text-lg font-bold text-emerald-300">{pricePushStats.pushed}</div>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setPushQueueTab("failed");
                                  if (!pushHistory) loadPushHistory();
                                }}
                                className={`rounded-lg border px-3 py-2 text-left transition-all ${pushQueueTab === "failed" ? "border-red-500 bg-red-500/25 ring-2 ring-red-500/40" : "border-red-500/25 bg-red-500/10 hover:bg-red-500/20"}`}
                              >
                                <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-red-300">
                                  <span className="h-2 w-2 rounded-full bg-red-400" /> Failed
                                </div>
                                <div className="mt-1 text-lg font-bold text-red-300">{pricePushStats.failed}</div>
                              </button>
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

                      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                        {pushQueueTab === "failed" || pushQueueTab === "pushed" ? (
                          <div className="overflow-hidden rounded-lg border border-dark-border">
                            <table className="min-w-full text-xs">
                              <thead className="sticky top-0 bg-dark-bg2 text-dark-text3">
                                <tr>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Time</th>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Style</th>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Store</th>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Pushed By</th>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Action</th>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Status</th>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Pushed Retail Price</th>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Pushed Wholesale Price</th>
                                  <th className="px-2 py-2.5 text-left font-semibold uppercase">Message</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-dark-border/50">
                                {(() => {
                                  const targetStatus = pushQueueTab === "failed" ? "failed" : "done";
                                  const rows = pushHistoryAccountRows.filter(item => item.status === targetStatus);
                                  if (rows.length === 0) {
                                    return <tr><td colSpan={9} className="px-3 py-8 text-center text-dark-text3">No {pushQueueTab} items found for today.</td></tr>;
                                  }
                                  return rows.map(item => (
                                    <tr key={item.id} className="hover:bg-dark-bg3/50 h-10">
                                      <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{fmtPushHistoryTime(item.processed_at || item.created_at)}</td>
                                      <td className="whitespace-nowrap px-2 py-2 font-bold text-indigo-300">
                                        <div className="inline-flex items-center gap-1.5">
                                          <span>{item.style_number}</span>
                                          {item.admin_link && item.admin_link.startsWith("http") && (
                                            <a
                                              href={item.admin_link}
                                              target="_blank"
                                              rel="noreferrer"
                                              className="inline-flex items-center gap-1 rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/25 hover:text-indigo-200"
                                              title="Open Product Link"
                                            >
                                              <span>Link</span>
                                              <ExternalLink size={10} />
                                            </a>
                                          )}
                                        </div>
                                      </td>
                                      <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{pushHistoryStoreLabel(item)}</td>
                                      <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{pushHistoryPushedBy(item)}</td>
                                      <td className="whitespace-nowrap px-2 py-2 text-dark-text">{pushActionLabel(item.action_type)}</td>
                                      <td className="whitespace-nowrap px-2 py-2">
                                        <span className={`rounded-md px-2 py-1 text-[10px] font-bold uppercase ${item.status === "done" ? "bg-emerald-500/15 text-emerald-300" : "bg-red-500/15 text-red-300"}`}>
                                          {item.status}
                                        </span>
                                      </td>
                                      <td className="whitespace-nowrap px-2 py-2 font-semibold text-dark-text2">{pushedHistoryPrices(item).retail}</td>

                                      <td className="whitespace-nowrap px-2 py-2 font-semibold text-dark-text2">{pushedHistoryPrices(item).wholesale}</td>

                                      <td className="max-w-[300px] px-2 py-2 text-dark-text2">
                                        <span className="line-clamp-2" title={formatPushHistoryMessage(item)}>{formatPushHistoryMessage(item)}</span>
                                      </td>
                                    </tr>
                                  ));
                                })()}
                              </tbody>
                            </table>
                          </div>
                        ) : savedPriceItems.length === 0 ? (
                          <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">
                            No saved price updates yet.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {savedPriceItems.map(item => (
                              <div key={item.product.style_number} className="flex flex-wrap items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2 sm:flex-nowrap">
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
                                <div className="grid w-full grid-cols-2 gap-2 text-right sm:w-auto sm:shrink-0 sm:grid-cols-4">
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
                                  <div className="rounded-md border border-dark-border bg-dark-bg2 px-2 py-1">
                                    <div className="text-[9px] font-semibold uppercase text-dark-text3">Faire IM</div>
                                    <div className="text-xs font-bold text-dark-text">${item.faire_im || item.faire}</div>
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

                      <div className="flex shrink-0 flex-col-reverse gap-3 border-t border-dark-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                        <button
                          onClick={() => setShowSavedPriceQueue(false)}
                          className="w-full rounded-md border border-dark-border bg-dark-bg3 px-3 py-2 text-xs font-semibold text-dark-text2 hover:text-dark-text disabled:opacity-40 sm:w-auto"
                        >
                          Close
                        </button>
                        <div className="grid w-full grid-cols-1 gap-2 sm:flex sm:w-auto sm:items-center">
                          <button
                            onClick={pushSavedPricesToFaireIm}
                            disabled={!canEditPrice || savedPriceItems.length === 0 || pushingPriceStyle !== null || !auth.canSubEditPush("products")}
                            className="rounded-lg border border-cyan-500/30 bg-cyan-500/15 px-4 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            {pricePushTarget === "faire_im" ? "Pushing..." : "Push Faire IM"}
                          </button>
                          <button
                            onClick={pushSavedPricesToFaire}
                            disabled={!canEditPrice || savedPriceItems.length === 0 || pushingPriceStyle !== null || !auth.canSubEditPush("products")}
                            className="rounded-lg border border-amber-500/30 bg-amber-500/15 px-4 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            {pricePushTarget === "faire" ? "Pushing..." : "Push Faire"}
                          </button>
                          <button
                            onClick={pushSavedPricesToShopify}
                            disabled={!canEditPrice || savedPriceItems.length === 0 || pushingPriceStyle !== null || !auth.canSubEditPush("products")}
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


              {masterTemplate && !isPriceView && singleEditProduct && canViewProductMode(singleEditMode) && <MasterProductRecordModal
                key={singleEditProduct.style_number} product={singleEditProduct} auth={auth} canViewMode={canViewProductMode}
                rowPosition={(page - 1) * pageSize + displayedProducts.findIndex(item => item.style_number === singleEditProduct.style_number) + 1} rowCount={total}
                onPreviousRow={page > 1 || displayedProducts[0]?.style_number !== singleEditProduct.style_number ? () => openNextSingleEditSection(singleEditProduct.style_number, -1) : undefined}
                onNextRow={(page - 1) * pageSize + displayedProducts.findIndex(item => item.style_number === singleEditProduct.style_number) + 1 < total ? () => openNextSingleEditSection(singleEditProduct.style_number, 1) : undefined}
                onClose={() => setSingleEditStyle(null)} />}
              {(!masterTemplate || isPriceView) && singleEditStyle && canViewProductMode(singleEditMode) && (() => {
                const product = singleEditProduct;
                const singleProducts = product ? [product] : [];
                const canEditCurrentSingleMode =
                  singleEditMode === "tags" ? (bulkTagPushTarget === "googleLabel" ? auth.canSubEditPushEditGoogleLabel("products") : auth.canSubEditPushEditTags("products")) :
                    singleEditMode === "internalTags" ? canFeature("edit_internal_tags") :
                      singleEditMode === "googleLabel" ? auth.canSubEditPushEditGoogleLabel("products") :
                        singleEditMode === "status" ? auth.canSubEditPushEditStatus("products") :
                          singleEditMode === "price" ? canEditPrice :
                            singleEditMode === "publishChannels" ? auth.canSubEditPushEditPublishChannels("products") :
                              singleEditMode === "notes" ? canEditProductNotes :
                                singleEditMode === "sheetNote" ? canFeature("edit_sheet_note") : true;
                const singlePushOptions = singleEditMode === "tags" ? bulkTagOptions : singleEditMode === "status" ? [...BULK_STATUS_OPTIONS] : singleEditMode === "overview" || singleEditMode === "internalTags" || singleEditMode === "price" || singleEditMode === "publishChannels" || singleEditMode === "return" || singleEditMode === "notes" || singleEditMode === "sheetNote" || singleEditMode === "work" || singleEditMode === "access" || singleEditMode === "analytics" || singleEditMode === "variantTracker" || singleEditMode === "taskTracker" ? [] : bulkGoogleLabelDbOptions;
                const singleModeLabel = () => {
                  if (singleEditMode === "overview") return "Overview";
                  if (singleEditMode === "tags") return bulkTagPushTarget === "googleLabel" ? "Google Label" : "All Tags";
                  if (singleEditMode === "internalTags") return "Internal Tags";
                  if (singleEditMode === "googleLabel") return "google_shopping_label_0";
                  if (singleEditMode === "status") return "Status";
                  if (singleEditMode === "price") return "Price";
                  if (singleEditMode === "publishChannels") return "Publish Channels";
                  if (singleEditMode === "work") return "Work";
                  if (singleEditMode === "notes") return "Notes";
                  if (singleEditMode === "sheetNote") return "Sheet Note";
                  if (singleEditMode === "access") return "Access";
                  if (singleEditMode === "analytics") return "Analytics";
                  if (singleEditMode === "variantTracker") return "Variant Tracker";
                  if (singleEditMode === "taskTracker") return "Task Tracker";
                  return "";
                };
                const singleValuePlaceholder = () => {
                  if (singleEditMode === "overview") return "No value needed";
                  if (singleEditMode === "tags") return bulkTagPushTarget === "googleLabel" ? "Select tag for Google Label" : "Select tag";
                  if (singleEditMode === "googleLabel") return "Select Google Label";
                  if (singleEditMode === "status") return "Select status";
                  if (singleEditMode === "price") return "Enter price";
                  if (singleEditMode === "publishChannels") return "No value needed";
                  if (singleEditMode === "notes") return "Write note";
                  if (singleEditMode === "internalTags") return "Enter tag name";
                  if (singleEditMode === "work" || singleEditMode === "access" || singleEditMode === "analytics" || singleEditMode === "variantTracker" || singleEditMode === "taskTracker" || singleEditMode === "comparison" || singleEditMode === "sheetNote") return "No value needed";
                  return "";
                };
                const singleCurrentValue = (item: Product) => {
                  if (singleEditMode === "tags") return bulkTagPushTarget === "googleLabel" ? (getRowCustomLabelDraft(item, bulkGoogleLabelKey) || "-") : (parseTagList(item.current_target_tags).join(", ") || "-");
                  if (singleEditMode === "internalTags") return item.internal_tags?.join(", ") || "-";
                  if (singleEditMode === "status") return bulkStatusSummary(item);
                  if (singleEditMode === "price") return `Retail: ${priceInputValue(item.tdo_price) || "-"} | Wholesale: ${priceInputValue(getWholesalePrice(item)) || "-"}${isFerzanAdmin ? ` | Cost: ${priceInputValue(costValueForStyle(item.style_number)) || "-"}` : ""}`;
                  if (singleEditMode === "publishChannels") return availableShopifyStoreLabels(item).join(", ") || "No Shopify links";
                  if (singleEditMode === "notes") return noteDrafts[item.style_number] ?? productNotes[item.style_number] ?? "";
                  return getRowCustomLabelDraft(item, singleEditMode === "googleLabel" ? bulkGoogleLabelKey : "custom_label_0") || "-";
                };
                const closeEditSection = () => setSingleEditStyle(null);
                const railFrame = { left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" };
                return createPortal(
                  <>
                    {/* ── Held BETWEEN THE RAILS, above the page chrome ─────────
                The product header and filter row are z-120 so their menus
                clear the sticky table. This sheet used to be z-90, so those
                rows painted through the popup. It is portaled to the body so
                it also escapes the page loading boundary, which isolates
                stacking and would keep any in-page z-index underneath.

                No backdrop blur: filtering the full product table on open
                stalled the main thread, and the popup sat there unresponsive.

                `inset-y-0` with explicit left/right, not `inset-0`: the rails
                change width when collapsed, and a variable is the only thing
                that follows them. */}
                    <div
                      className="fixed inset-y-0 z-[140]"
                      style={{ ...railFrame, backgroundColor: "rgba(15, 23, 42, 0.55)" }}
                      onClick={closeEditSection}
                    />
                    <div
                      className="product-style-popup fixed inset-y-0 z-[141] flex items-center justify-center p-4 sm:p-6"
                      style={railFrame}
                      onClick={closeEditSection}
                    >
                      <div
                        ref={editDialog.ref}
                        /* A dialog, not a second full screen. The size was a fixed
                           share of the viewport; it now comes from the hook — a sane
                           default, eight drag handles, and whatever this user last
                           chose, remembered between sessions.
        
                           `max-w/max-h: 100%` keeps a saved box inside the space
                           between the rails, so a size chosen on a wide monitor cannot
                           push the panel under them on a laptop.
        
                           The transition is dropped while a handle is held, or every
                           pointer move would be animated against itself. */
                        className={`tdo-dialog-panel relative flex min-h-0 min-w-0 max-h-full gap-4 overflow-hidden ${editDialog.resizing ? "" : "transition-[width,height] duration-150 ease-out"}`}
                        style={{ width: editDialog.size.w, height: editDialog.size.h, maxWidth: "100%", maxHeight: "100%" }}
                        onClick={e => e.stopPropagation()}
                      >
                        {/* Eight edges and corners. They sit above the body but are
                    only 1.5–3.5px wide, so they never steal a click from it. */}
                        {RESIZE_HANDLES.map(h => (
                          <div
                            key={h.dir}
                            onPointerDown={e => editDialog.start(e, h.dir)}
                            className={`absolute z-30 ${h.className}`}
                            aria-hidden
                          />
                        ))}
                        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
                          <ProductPopupHeader title={product?.style_number || singleEditStyle || "Product"} navigation={<>{(() => {
                              const idx = displayedProducts.findIndex(item => item.style_number === singleEditStyle);
                              const hasPrev = idx > 0 || page > 1;
                              const hasNext = (idx >= 0 && idx < displayedProducts.length - 1) || page < totalPages;
                              const navBtn = "flex h-8 w-8 items-center justify-center text-dark-text2 transition-colors hover:bg-dark-bg3 hover:text-dark-text disabled:pointer-events-none disabled:opacity-30";
                              return (
                                <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-dark-border bg-dark-bg">
                                  <button type="button" title="Previous style" aria-label="Previous style" disabled={!hasPrev || productsLoading} onClick={() => singleEditStyle && openNextSingleEditSection(singleEditStyle, -1)} className={navBtn}><ChevronLeft size={16} /></button>
                                  {idx >= 0 && <span className="border-x border-dark-border px-2.5 text-[11px] font-semibold tabular-nums text-dark-text3">{(page - 1) * pageSize + idx + 1}</span>}
                                  <button type="button" title="Next style" aria-label="Next style" disabled={!hasNext || productsLoading} onClick={() => singleEditStyle && openNextSingleEditSection(singleEditStyle, 1)} className={navBtn}><ChevronRight size={16} /></button>
                                </div>
                              );
                            })()}</>} actions={<>{isPriceView && isProductsAdmin && <button type="button" className="btn-secondary inline-flex items-center gap-2" onClick={() => setPriceAccessOpen(true)}><Shield size={13} />Price access</button>}
                            {isProductsAdmin && !isPriceView && currentBulkAccessKey && (
                              <div className="ml-auto hidden w-fit max-w-[520px] rounded-md border border-dark-border bg-dark-bg px-1.5 py-1 lg:block">
                                <div className="flex min-w-0 items-center justify-end gap-1.5">
                                  <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-dark-text3">
                                    <Users size={12} className="text-indigo-300" />
                                    <span className="hidden xl:inline">{currentBulkAccessLabel} Access</span><span className="xl:hidden">Access</span>
                                  </div>
                                  <div data-products-dropdown="access" className="relative w-[170px] shrink-0">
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
                            <div className="ml-auto flex shrink-0 items-center justify-end gap-2">
                              <EditTabsButton open={singleTabsMenuOpen} onToggle={() => setSingleTabsMenuOpen(open => !open)} />
                              {!showSingleWorkPanel && canFeature("work") && (
                                <button
                                  onClick={() => setShowSingleWorkPanel(true)}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 text-[11px] font-bold text-indigo-300 transition-colors hover:bg-indigo-500/25"
                                  title="Open Work Panel"
                                >
                                  <ClipboardList size={13} />
                                  <span>Work</span>
                                </button>
                              )}
                              <button onClick={closeEditSection} className="flex h-8 w-8 items-center justify-center rounded-md text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" title="Close">
                                <X size={16} />
                              </button>
                            </div></>} />

                          <div className="shrink-0 flex flex-wrap items-center gap-3 border-b border-dark-border px-5 pb-2">
                            <div className="flex min-w-0 max-w-full flex-1 flex-wrap items-center gap-2">
                              <div className="tm-e product-popup-tabs max-w-full flex-1 !border-b-0 !px-3" role="tablist" aria-label="Product sections">
                                {([
                                  ...(auth.canSubEditDetails("products") ? [["overview", "Overview"] as [SingleEditMode, string]] : []),
                                  ["tags", "All Tags"],
                                  ["internalTags", "Internal Tags"],
                                  ["status", "Status"],
                                  ["price", "Price"],
                                  ["publishChannels", "Publish Channels"],
                                  ["return", "Return"],
                                  ["notes", "Notes"],
                                  ["sheetNote", "Sheet Note"],
                                  ["access", "Access"],
                                  ["analytics", "Analytics"],
                                  ["variantTracker", "Variant Tracker"],
                                  ["taskTracker", "Task Tracker"],
                                  ["comparison", "Comparison"],
                                ] as [SingleEditMode, string][]).filter(([mode]) => canViewProductMode(mode) && (mode === "comparison" || isEditTabVisible(mode as ProductEditTabMode)) && !masterPopupTab(mode)?.hidden && !(masterPopupTab(mode)?.inOverview && auth.canSubEditDetails("products")))
                                  // The tabs the Master lays out swap places among themselves, in the Master's order; the others stay where they are.
                                  .map((entry, _index, list) => {
                                    const shared = list.filter(([mode]) => masterPopupTab(mode));
                                    if (!masterPopupTab(entry[0])) return entry;
                                    const ordered = [...shared].sort((a, b) => masterPopupTab(a[0])!.index - masterPopupTab(b[0])!.index);
                                    return ordered[shared.indexOf(entry)];
                                  }).map(([mode, label]) => (
                                  <button
                                    key={mode}
                                    type="button"
                                    onClick={() => {
                                      if (mode === singleEditMode) return;
                                      if (mode === "tags") {
                                        switchSingleTagPushTarget(auth.canSubEditPushViewTags("products") ? "tags" : "googleLabel");
                                      } else {
                                        setBulkPushValue("");
                                      }
                                      setSingleEditMode(mode);
                                      setSingleOverviewColumnsOpen(false);
                                      if (mode === "work") {
                                        setShowSingleWorkPanel(true);
                                      }
                                      setBulkCustomOpen(false);
                                      setBulkCustomDraft("");
                                      setBulkTagPickerOpen(false);
                                      setBulkValuePickerOpen(false);
                                      setBulkPriceDraft({ retail: "", wholesale: "", cost: "" });
                                      setBulkRowValues({});
                                      setBulkRowCustomDrafts({});
                                      setBulkRowPriceDrafts({});
                                      setBulkSelectedSalesChannels({});
                                    }}
                                    role="tab" aria-selected={singleEditMode === mode}
                                  >
                                    <ProductTabIcon label={label} />{label}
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
                                        const selectedStoreIds = new Set(getSelectedPublicationIds(store));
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
                                                  <label key={channel.id} className={`flex cursor-pointer items-start gap-2 rounded border px-2 py-1.5 text-[11px] transition-colors ${selectedStoreIds.has(channel.id) ? "border-indigo-500/70 bg-indigo-500/15 text-indigo-100" : "border-dark-border/60 bg-dark-bg2 text-dark-text2 hover:border-indigo-500/40"} ${!canEditCurrentSingleMode ? "pointer-events-none" : ""}`}>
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
                            ) : singleEditMode === "overview" || singleEditMode === "return" || singleEditMode === "work" || singleEditMode === "access" || singleEditMode === "analytics" || singleEditMode === "variantTracker" || singleEditMode === "taskTracker" || singleEditMode === "comparison" || singleEditMode === "sheetNote" || singleEditMode === "internalTags" ? null : (
                              <button
                                onClick={singleEditMode === "notes" ? () => product && saveProductNote(product.style_number) : () => product && pushSingleEditToShopify(product)}
                                disabled={!product || bulkPushing || !canEditCurrentSingleMode || (singleEditMode !== "notes" && !hasSingleEditValueForProduct(product))}
                                className="ml-auto min-h-9 w-full shrink-0 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40 sm:w-auto"
                              >
                                {bulkPushing ? (singleEditMode === "notes" ? "Saving..." : "Pushing...") : singleEditMode === "notes" ? "Save Notes" : singleEditMode === "publishChannels" ? "Push Selected Channels" : singleEditMode === "tags" && bulkTagPushTarget === "googleLabel" ? "Push Google Label" : "Push to Shopify for Style"}
                              </button>
                            )}
                          </div>

                          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 custom-scrollbar">
                            {singleEditMode !== "overview" && singleEditMode !== "return" && singleEditMode !== "notes" && singleEditMode !== "sheetNote" && singleEditMode !== "internalTags" && singleEditMode !== "publishChannels" && singleEditMode !== "work" && singleEditMode !== "access" && singleEditMode !== "analytics" && singleEditMode !== "variantTracker" && singleEditMode !== "taskTracker" && singleEditMode !== "comparison" && (
                              <div className="mb-4 rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-3">
                                <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">{singleModeLabel()}</div>
                                {singleEditMode === "price" ? (
                                  <div className="flex max-w-3xl flex-wrap items-start gap-4">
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

                                    {isFerzanAdmin && (
                                      <PriceInputWithModifiers
                                        value={bulkPriceDraft.cost}
                                        disabled={!canEditCurrentSingleMode}
                                        onChange={updateTopCost}
                                        placeholder="Cost price"
                                        widthClass="w-[240px]"
                                        theme="amber"
                                        pctMod={costPctMod}
                                        setPctMod={setCostPctMod}
                                        addMod={costAddMod}
                                        setAddMod={setCostAddMod}
                                        onApplyPct={() => adjustTopCost("pct")}
                                        onApplyAdd={() => adjustTopCost("add")}
                                      />
                                    )}
                                  </div>
                                ) : singleEditMode === "tags" ? (
                                  <LazyPane label="product tagging board"><ProductTaggingBoard
                                    target={bulkTagPushTarget}
                                    onTargetChange={target => { switchSingleTagPushTarget(target); setBulkCustomOpen(false); setBulkCustomDraft(""); if (target === "googleLabel") { setBulkRowRemoveAllTags({}); setBulkRowRemoveTagValues({}); setBulkRemoveTagValue(""); } }}
                                    canUseTags={auth.canSubEditPushViewTags("products")}
                                    canUseGoogleLabel={auth.canSubEditPushViewGoogleLabel("products")}
                                    disabled={!canEditCurrentSingleMode}
                                    googleLabelKey={bulkGoogleLabelKey}
                                    onGoogleLabelKeyChange={setBulkGoogleLabelKey}
                                    allTags={bulkTagOptions}
                                    pinTags={bulkPinTags}
                                    bestTags={bulkBestTags}
                                    topTags={bulkTopTags}
                                    noTags={bulkNoTags}
                                    collectionTags={bulkCollectionTags}
                                    hiddenTags={deletedTagOptions}
                                    selectedTags={bulkSelectedTags}
                                    removeTags={bulkSelectedRemoveTags}
                                    onToggleRemoveTag={toggleBulkRemoveTagValue}
                                    onToggleTag={toggleBulkTagValue}
                                    onToggleList={toggleBulkTagList}
                                    onToggleOther={selectAll => toggleAllTagsInCategory(null, selectAll)}
                                    onDeleteTagOption={isProductsAdmin ? removeTagOption : undefined}
                                    customDraft={bulkCustomDraft}
                                    onCustomDraftChange={setBulkCustomDraft}
                                    onApplyCustom={applyBulkCustomValue}
                                    masterProductLabels={masterProductLabels}
                                    masterProductLabelDraft={masterProductLabelDraft}
                                    onMasterProductLabelDraftChange={setMasterProductLabelDraft}
                                    onAddMasterProductLabel={addMasterProductLabel}
                                    onDeleteMasterProductLabel={isProductsAdmin ? removeMasterProductLabel : undefined}
                                  /></LazyPane>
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
                            )}
                            {!product ? (
                              <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Loading style data...</div>
                            ) : singleEditMode === "overview" ? (<>
                              <ProductStyleOverview
                                canViewWork={canFeature("work")}
                                product={product}
                                metricWindow={metricWindow}
                                note={productNotes[product.style_number] ?? ""}
                                noteDraft={noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? ""}
                                accessItems={productOverviewAccessItems()}
                                overviewControls={(
                                  <OverviewColumnsButton
                                    open={singleOverviewColumnsOpen}
                                    onToggle={() => {
                                      setBulkOverviewColumnsOpen(false);
                                      setSingleOverviewColumnsOpen(open => !open);
                                    }}
                                  />
                                )}
                                visibleSections={{ ...resolvedOverviewSectionVisibility, ...Object.fromEntries(Object.entries(linkedLook?.popupParts || {}).filter(([, on]) => on === false)) }}
                                onOpenMode={(mode: ProductOverviewMode) => {
                                  if (!canViewProductMode(mode)) return;
                                  // A tab the Master shows inside the Overview is a block further down: go to it.
                                  const blockMode = mode === "googleLabel" ? "tags" : mode;
                                  const shared = masterPopupTab(blockMode);
                                  if (shared?.inOverview && !shared.hidden) { document.querySelector(`[data-overview-block="${blockMode}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
                                  if (mode === "googleLabel") {
                                    switchSingleTagPushTarget("googleLabel");
                                    setSingleEditMode("tags");
                                    return;
                                  }
                                  if (mode === "tags") switchSingleTagPushTarget(auth.canSubEditPushViewTags("products") ? "tags" : "googleLabel");
                                  setSingleEditMode(mode);
                                  if (mode === "work") setShowSingleWorkPanel(true);
                                }}
                                onAssignTask={openAssignTaskForProduct}
                                onSelectWorkOrder={(id) => selectProductWorkOrder(id, "single")}
                                workOrdersVersion={workOrdersVersion}
                              />
                              {/* Tabs the Master Template puts inside the Overview (Customize > Pop-up tabs), in the Master's order. */}
                              {([["tags", "All Tags"], ["access", "Access"], ["analytics", "Analytics"]] as [SingleEditMode, string][])
                                .filter(([mode]) => { const shared = masterPopupTab(mode); return Boolean(shared?.inOverview && !shared.hidden && canViewProductMode(mode)); })
                                .sort((a, b) => masterPopupTab(a[0])!.index - masterPopupTab(b[0])!.index)
                                .map(([mode, label]) => <section key={mode} data-overview-block={mode} className="mt-4 overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
                                  <h3 className="flex items-center gap-2 border-b border-dark-border px-4 py-2.5 text-xs font-bold text-dark-text"><ProductTabIcon label={label} />{label}</h3>
                                  <div className="min-w-0 p-4">
                                    {mode === "tags" ? <ProductTaggingPanel row={masterProductRow(product)} />
                                      : mode === "access" ? <LazyPane label="products access tab"><ProductsAccessTab /></LazyPane>
                                        : <ProductStyleOverview product={product} metricWindow={metricWindow} onOpenMode={() => undefined} visibleSections={{ chart: true, variants: false, workSummary: false, tags: false, googleLabel: false, performance: false, price: false, publishChannels: false, notes: false }} />}
                                  </div>
                                </section>)}
                            </>) : singleEditMode === "internalTags" ? (
                              <div className="space-y-2">
                                <div className="rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-3">
                                  <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">Tag Name</div>
                                  <div className="relative max-w-xl">
                                    <input
                                      value={bulkInternalTagDraft}
                                      onChange={e => setBulkInternalTagDraft(e.target.value)}
                                      onKeyDown={e => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          if (bulkInternalTagSuggestionIndex >= 0 && bulkInternalTagSuggestionIndex < bulkInternalTagSuggestions.length) {
                                            handleSingleInternalTagAction(product, "add", bulkInternalTagSuggestions[bulkInternalTagSuggestionIndex]);
                                          } else {
                                            handleSingleInternalTagAction(product, "add");
                                          }
                                        } else if (e.key === "ArrowDown") {
                                          e.preventDefault();
                                          setBulkInternalTagSuggestionIndex(prev => Math.min(bulkInternalTagSuggestions.length - 1, prev + 1));
                                        } else if (e.key === "ArrowUp") {
                                          e.preventDefault();
                                          setBulkInternalTagSuggestionIndex(prev => Math.max(0, prev - 1));
                                        } else if (e.key === "Escape") {
                                          setBulkInternalTagSuggestionIndex(-1);
                                        }
                                      }}
                                      placeholder="Enter tag name..."
                                      className="input-field h-9 w-full text-xs"
                                    />
                                    {bulkInternalTagSuggestions.length > 0 && (
                                      <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-40 overflow-y-auto rounded-md border border-dark-border bg-dark-bg3 p-1 shadow-2xl">
                                        {bulkInternalTagSuggestions.map((suggestion, idx) => (
                                          <div
                                            key={suggestion}
                                            onMouseDown={e => { e.preventDefault(); handleSingleInternalTagAction(product, "add", suggestion); }}
                                            className={`cursor-pointer rounded px-2 py-1 text-[10px] text-dark-text transition-colors hover:bg-indigo-600 hover:text-white ${idx === bulkInternalTagSuggestionIndex ? "bg-indigo-600 text-white" : ""}`}
                                          >
                                            {suggestion}
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                  {canEditCurrentSingleMode && (
                                    <div className="mt-3 flex items-center gap-2">
                                      <button type="button" onClick={() => handleSingleInternalTagAction(product, "add")} disabled={bulkPushing || !bulkInternalTagDraft.trim()} className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40">Add Tag</button>
                                      <button type="button" onClick={() => handleSingleInternalTagAction(product, "remove")} disabled={bulkPushing || !bulkInternalTagDraft.trim()} className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs font-bold text-red-300 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40">Remove Tag</button>
                                    </div>
                                  )}
                                </div>
                                <div className="grid grid-cols-[auto_auto_minmax(220px,360px)_minmax(0,1fr)] items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                                  <button type="button" onClick={closeEditSection} title="Close edit section" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-red-500/40 bg-red-500/10 text-red-300 transition-colors hover:bg-red-500/20 hover:text-red-200"><X size={14} /></button>
                                  {product.first_image_url ? <img src={product.first_image_url} alt={product.style_number} className="h-12 w-9 shrink-0 rounded object-cover" /> : <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dark-border bg-dark-bg2"><Package size={12} className="text-dark-text3" /></div>}
                                  <div className="min-w-0">
                                    <div className="flex min-w-0 items-center gap-1.5">
                                      <div className="truncate text-xs font-bold text-indigo-300">{product.style_number}</div>
                                      <button type="button" disabled={!canFeature("work_actions")} onClick={() => openAssignTaskForProduct(product)} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 transition-colors hover:bg-emerald-500/20 hover:text-emerald-200" title={`Assign task for style ${product.style_number}`}><ClipboardList size={12} /></button>
                                    </div>
                                    <div className="mt-0.5 truncate text-[10px] text-dark-text3">{product.vendor || "-"}</div>
                                  </div>
                                  <div className="min-w-0 rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-2 shadow-inner shadow-black/20">
                                    <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">Internal Tags</div>
                                    <ProductSelect
                                      value=""
                                      onChange={e => { if (e.target.value) setBulkInternalTagDraft(e.target.value); }}
                                      className="input-field h-9 w-full border-indigo-500/30 bg-dark-bg2 text-xs text-dark-text focus:border-indigo-400"
                                      title="Select an internal tag to use as Tag Name"
                                    >
                                      <option value="">Use top value{bulkInternalTagDraft ? `: ${bulkInternalTagDraft}` : ""}</option>
                                      {(product.internal_tags || []).map(tag => <option key={`current-${tag}`} value={tag}>Current: {tag}</option>)}
                                      {allInternalTags.filter(tag => !(product.internal_tags || []).some(current => tagKey(current) === tagKey(tag))).map(tag => <option key={tag} value={tag}>{tag}</option>)}
                                    </ProductSelect>
                                    <div className="mt-2 flex flex-wrap gap-1">
                                      {(product.internal_tags || []).length ? (product.internal_tags || []).map(tag => <span key={tag} className="rounded-md border border-cyan-500/25 bg-cyan-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-200">{tag}</span>) : <span className="text-[10px] italic text-dark-text3">No internal tags</span>}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            ) : singleEditMode === "sheetNote" ? (
                              <div className="flex h-full min-h-0 flex-col gap-3">
                                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                                  <div className="min-w-0">
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Sheet Note</div>
                                    <div className="truncate text-xs text-dark-text2">{sheetNote?.sheet_name || "Google Sheet"}</div>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <button type="button" onClick={() => setSheetNoteAutoSync(value => !value)} className={`inline-flex h-8 items-center gap-1 rounded-md border px-2 text-[11px] font-bold ${sheetNoteAutoSync ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}>
                                      <span className={`h-1.5 w-1.5 rounded-full ${sheetNoteAutoSync ? "bg-emerald-300" : "bg-dark-text3"}`} /> Auto-Sync: {sheetNoteAutoSync ? "On" : "Off"}
                                    </button>
                                    {sheetNote?.google_sheet_url && (
                                      <a href={sheetNote.google_sheet_url} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[11px] font-bold text-dark-text2 hover:border-indigo-400/50 hover:text-indigo-200">
                                        <ExternalLink size={13} /> Open
                                      </a>
                                    )}
                                    <button aria-busy={Boolean(sheetNoteLoading)} type="button" onClick={loadSheetNote} disabled={sheetNoteLoading} className="inline-flex h-8 items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[11px] font-bold text-dark-text2 hover:border-indigo-400/50 hover:text-indigo-200 disabled:opacity-50">
                                      <RefreshCw size={13} /> {(sheetNoteLoading) ? "Refreshing…" : "Refresh"}
                                    </button>
                                  </div>
                                </div>
                                {sheetNoteError && <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">{sheetNoteError}</div>}
                                {<PageLoadingBoundary loading={Boolean(sheetNoteLoading && !sheetNote)} skeleton={<PageSkeleton name="Sheet Note" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={4} rowHeight={52} columns={["Row", "", ""].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "33.33%" }))} /></PageSkeleton>}>{(sheetNoteLoading && !sheetNote) ? null : (sheetNote ? (
                                  <div className="flex min-h-0 flex-1 flex-col overflow-auto rounded-lg border border-indigo-500/30 bg-dark-bg3 custom-scrollbar">
                                    <table className="min-w-full table-fixed border-collapse text-xs">
                                      <thead className="sticky top-0 z-10 bg-dark-bg2">
                                        <tr>
                                          <th className="w-20 border-b border-r border-indigo-500/25 px-2 py-2.5 text-left text-[10px] font-semibold uppercase tracking-widest text-dark-text3">Row</th>
                                          {sheetNote.headers.map((header, colIndex) => (
                                            <th key={colIndex} className="w-[240px] border-b border-r border-indigo-500/25 px-2 py-2.5 text-left align-middle">
                                              <div className="flex items-center gap-2">
                                                <input defaultValue={header} disabled={!canEditCurrentSingleMode} onBlur={event => renameSheetNoteHeader(colIndex, event.target.value)} className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[11px] font-bold uppercase tracking-widest text-dark-text3 outline-none transition-colors focus:text-indigo-100 disabled:opacity-60" />
                                                <button type="button" onClick={() => deleteSheetNoteColumn(colIndex)} disabled={!canEditCurrentSingleMode || sheetNote.headers.length <= 1 || !!sheetNoteSaving} title="Delete column" className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-red-500/30 bg-red-500/10 text-red-300 opacity-70 hover:bg-red-500/20 hover:opacity-100 disabled:opacity-30"><X size={11} /></button>
                                              </div>
                                            </th>
                                          ))}
                                          <th className="w-16 border-b border-indigo-500/25 px-2 py-2.5 text-center"><button type="button" onClick={openSheetNoteColumnModal} disabled={!canEditCurrentSingleMode || !!sheetNoteSaving} title="Add column" className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/70 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"><Plus size={16} /></button></th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {sheetNote.rows.length === 0 ? (<tr><td colSpan={sheetNote.headers.length + 2} className="px-4 py-8 text-center text-xs text-dark-text3">No rows yet.</td></tr>) : sheetNote.rows.map(row => (
                                          <tr key={row.sheet_row} className="border-b border-indigo-500/20 hover:bg-dark-bg3/50 h-10">
                                            <td className="border-r border-indigo-500/20 bg-dark-bg/35 px-2 py-2 align-middle text-xs font-bold text-dark-text3">{row.sheet_row}</td>
                                            {sheetNote.headers.map((_, colIndex) => {
                                              const key = `${row.sheet_row}:${colIndex}`; return (
                                                <td key={colIndex} className="w-[240px] border-r border-indigo-500/20 px-2 py-2 align-middle">
                                                  <textarea value={row.values[colIndex] || ""} disabled={!canEditCurrentSingleMode} onChange={event => setSheetNoteCellLocal(row.sheet_row, colIndex, event.target.value)} onBlur={event => saveSheetNoteCell(row.sheet_row, colIndex, event.target.value)} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") event.currentTarget.blur(); }} className="min-h-[34px] w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-xs font-semibold leading-5 text-dark-text outline-none transition-colors placeholder:text-dark-text3 focus:text-indigo-100 disabled:opacity-60" />
                                                  {sheetNoteSaving === key && <div className="mt-1 text-[9px] font-semibold text-indigo-300">Saving...</div>}
                                                </td>
                                              );
                                            })}
                                            <td className="px-2 py-2 align-middle"><button type="button" onClick={() => deleteSheetNoteRow(row.sheet_row)} disabled={!canEditCurrentSingleMode || !!sheetNoteSaving} title="Delete row" className="flex h-7 w-7 items-center justify-center rounded border border-red-500/30 bg-red-500/10 text-red-300 opacity-70 hover:bg-red-500/20 hover:opacity-100 disabled:opacity-30"><X size={12} /></button></td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                    <div className="sticky bottom-0 flex justify-center border-t border-indigo-500/25 bg-dark-bg2/95 px-3 py-2 backdrop-blur"><button type="button" onClick={addSheetNoteRow} disabled={!canEditCurrentSingleMode || !!sheetNoteSaving} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-indigo-500/60 bg-indigo-500/10 px-3 text-[11px] font-bold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"><Plus size={12} /> Add row</button></div>
                                  </div>
                                ) : (<div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Sheet Note is not loaded.</div>))}</PageLoadingBoundary>}
                              </div>
                            ) : singleEditMode === "return" ? (
                              <div className="space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-3">
                                  <div className="flex min-w-0 items-center gap-3">
                                    {singleReturnGroup?.image_src || product.first_image_url ? (
                                      <img src={singleReturnGroup?.image_src || product.first_image_url} alt={product.style_number} className="h-12 w-10 shrink-0 rounded-lg border border-dark-border bg-dark-bg object-cover" />
                                    ) : (
                                      <div className="flex h-12 w-10 shrink-0 items-center justify-center rounded-lg border border-dark-border bg-dark-bg"><Package size={16} className="text-dark-text3" /></div>
                                    )}
                                    <div className="min-w-0">
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Return History - {product.style_number}</div>
                                      <div className="mt-1 text-xs text-dark-text2">
                                        {singleReturnLoading ? "Loading returns..." : `${singleReturnGroup?.count || 0} return${(singleReturnGroup?.count || 0) === 1 ? "" : "s"} in last 90 days`}
                                      </div>
                                      <div className="mt-0.5 text-[10px] text-dark-text3">Last return: {singleReturnGroup?.last_return_date || "-"}</div>
                                    </div>
                                  </div>
                                  <button aria-busy={Boolean(singleReturnLoading)} type="button" onClick={() => loadSingleReturnData(product.style_number)} disabled={singleReturnLoading} className="inline-flex h-8 items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[11px] font-bold text-dark-text2 hover:border-indigo-400/50 hover:text-indigo-200 disabled:opacity-50">
                                    <RefreshCw size={13} /> {(singleReturnLoading) ? "Refreshing…" : "Refresh"}
                                  </button>
                                </div>
                                {singleReturnError ? (
                                  <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">{singleReturnError}</div>
                                ) : null}
                                {<PageLoadingBoundary loading={Boolean(singleReturnLoading && !singleReturnGroup)} compact skeleton={<PageSkeleton name="return data" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={5} rowHeight={36} columns={["Date", "Order", "SKU", "Size", "Qty", "Price", "Customer", "Reason", "Status"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "11.11%" }))} /></PageSkeleton>}>{(singleReturnLoading && !singleReturnGroup) ? null : (!singleReturnGroup || singleReturnGroup.details.length === 0 ? (
                                  <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">No returns found for this style in the last 90 days.</div>
                                ) : (
                                  <div className="overflow-x-auto rounded-lg border border-dark-border custom-scrollbar">
                                    <table className="min-w-full text-xs">
                                      <thead className="bg-dark-bg2 text-dark-text3">
                                        <tr>
                                          <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase"><button type="button" onClick={() => setSingleReturnSort(sort => sort?.key === "date" && sort.dir === "desc" ? { key: "date", dir: "asc" } : { key: "date", dir: "desc" })} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-dark-bg" title="Sort by date">Date {singleReturnSort?.key === "date" ? (singleReturnSort.dir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />) : <span className="text-dark-text3">-</span>}</button></th>
                                          <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">Order</th>
                                          <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">SKU</th>
                                          <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase"><button type="button" onClick={() => setSingleReturnSort(sort => sort?.key === "size" && sort.dir === "asc" ? { key: "size", dir: "desc" } : { key: "size", dir: "asc" })} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-dark-bg" title="Sort by size">Size {singleReturnSort?.key === "size" ? (singleReturnSort.dir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />) : <span className="text-dark-text3">-</span>}</button></th>
                                          <th className="whitespace-nowrap px-2 py-2.5 text-center font-semibold uppercase"><button type="button" onClick={() => setSingleReturnSort(sort => sort?.key === "qty" && sort.dir === "asc" ? { key: "qty", dir: "desc" } : { key: "qty", dir: "asc" })} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-dark-bg" title="Sort by quantity">Qty {singleReturnSort?.key === "qty" ? (singleReturnSort.dir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />) : <span className="text-dark-text3">-</span>}</button></th>
                                          <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">Price</th>
                                          <th className="px-2 py-2.5 text-left font-semibold uppercase">Customer</th>
                                          <th className="px-2 py-2.5 text-left font-semibold uppercase">Reason</th>
                                          <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">Status</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-dark-border/50">
                                        {singleReturnDetails.map((detail, index) => (
                                          <tr key={detail.return_id || `${detail.order_id || detail.order_number}-${index}`} className="hover:bg-dark-bg3/50 h-10">
                                            <td className="whitespace-nowrap px-2 py-2 font-mono text-dark-text2">{detail.date || "-"}</td>
                                            <td className="whitespace-nowrap px-2 py-2 text-dark-text2">
                                              {detail.order_number ? (
                                                <a href={`https://admin.shopify.com/store/thedressoutlet/orders?query=${String(detail.order_number).replace("#", "")}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-indigo-300 hover:text-indigo-200 hover:underline">
                                                  {detail.order_number}<ExternalLink size={10} />
                                                </a>
                                              ) : (detail.order_id || detail.return_id || "-")}
                                            </td>
                                            <td className="whitespace-nowrap px-2 py-2 font-mono text-dark-text">{detail.sku || "-"}</td>
                                            <td className="whitespace-nowrap px-2 py-2 text-dark-text2"><span className="rounded bg-dark-bg3 px-1.5 py-0.5 font-mono text-dark-text3">{detail.size || "-"}</span></td>
                                            <td className="whitespace-nowrap px-2 py-2 text-center font-mono text-dark-text2">{detail.quantity ?? "-"}</td>
                                            <td className="whitespace-nowrap px-2 py-2 font-mono text-dark-text2">{detail.price ?? "-"} {detail.currency || ""}</td>
                                            <td className="max-w-48 px-2 py-2 text-dark-text2"><span className="block truncate" title={detail.customer_email || ""}>{detail.customer_email || "-"}</span></td>
                                            <td className="max-w-64 px-2 py-2 text-dark-text2"><span className="block truncate" title={detail.reason || ""}>{detail.reason || "-"}</span></td>
                                            <td className="whitespace-nowrap px-2 py-2"><span className="rounded-md bg-dark-bg3 px-2 py-0.5 text-[10px] font-semibold uppercase text-dark-text2">{String(detail.status || "-").replace(/_/g, " ")}</span></td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                ))}</PageLoadingBoundary>}
                              </div>
                            ) : singleEditMode === "analytics" ? (
                              <LazyPane label="product drawer"><ProductDrawer
                                canSyncVariants={canFeature("sync_variants")}
                                canViewWork={canFeature("work")}
                                canEditWork={canFeature("work_actions")}
                                embedded
                                styleNumber={product.style_number}
                                products={products}
                                onClose={closeEditSection}
                                onRefresh={() => { loadOverview(); fetchProducts({ preserveScroll: true }); }}
                                note={productNotes[product.style_number] ?? ""}
                                noteDraft={noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? ""}
                                canEditNotes={canEditProductNotes}
                                savingNote={savingNoteStyle === product.style_number}
                                onNoteDraftChange={(note) => setNoteDrafts(prev => ({ ...prev, [product.style_number]: note }))}
                                onSaveNote={() => saveProductNote(product.style_number)}
                                onSelectWorkOrder={(id) => selectProductWorkOrder(id, "single")}
                              /></LazyPane>
                            ) : singleEditMode === "variantTracker" ? (
                              <LazyPane label="variant tracker tab"><VariantTrackerTab
                                sourceKey={`${auth.user?.id}:${product.style_number}:${product.vendor || ""}`}
                                canSync={canFeature("sync_variants")}
                                canOpenImage={canFeature("image")}
                                product={product}
                                onRefresh={() => { loadOverview(); fetchProducts({ preserveScroll: true }); }}
                              /></LazyPane>
                            ) : singleEditMode === "work" ? (
                              <div className="min-h-[220px] h-[60vh]">
                                <LazyPane label="work order kanban"><WorkOrderKanban
                                  key={`kanban-${canFeature("work_actions")}`}
                                  workOrders={singleEditWorkOrders}
                                  isAdmin={canFeature("work_actions")}
                                  onSelectWorkOrder={(id: number) => selectProductWorkOrder(id, "single")}
                                  onStatusChange={(id: number, status: string) => handleSingleEditWorkOrderStatusChange(id, status)}
                                  onPriorityChange={handleSingleEditWorkOrderPriorityChange}
                                  onUpdated={() => loadSingleEditWorkOrders()}
                                /></LazyPane>
                              </div>
                            ) : singleEditMode === "access" ? (
                              <div className="p-2"><LazyPane label="products access tab"><ProductsAccessTab /></LazyPane></div>
                            ) : singleEditMode === "comparison" ? (
                              <LazyPane label="product comparison tab"><ProductComparisonTab product={product} /></LazyPane>
                            ) : singleEditMode === "taskTracker" ? (
                              <LazyPane label="bulk style task tracker"><BulkStyleTaskTracker
                                canEdit={canFeature("work_actions")}
                                key={`tracker-${canFeature("work_actions")}`}
                                selectedProducts={[product]}
                                onSelectWorkOrder={(id: number) => selectProductWorkOrder(id, "single")}
                                version={workOrdersVersion}
                                onUpdated={() => {
                                  if (isCurrentWorkOrderSource() && workOrderScope.canTrack && workOrderScope.singleOpen && singleEditMode === "taskTracker") setWorkOrdersVersion(prev => prev + 1);
                                }}
                              /></LazyPane>
                            ) : (
                              <div className="space-y-2">
                                {singleProducts.map(item => (
                                  <div key={item.style_number} className="flex min-w-0 items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                                    <button type="button" onClick={closeEditSection} title="Close edit section" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-red-500/40 bg-red-500/10 text-red-300 transition-colors hover:bg-red-500/20 hover:text-red-200"><X size={14} /></button>
                                    {item.first_image_url ? (
                                      <img src={item.first_image_url} alt={item.style_number} className="h-12 w-9 shrink-0 rounded object-cover" />
                                    ) : (
                                      <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dark-border bg-dark-bg2"><Package size={12} className="text-dark-text3" /></div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                      <div className="flex min-w-0 flex-col gap-2">
                                        <div className="min-w-0">
                                          <div className="flex min-w-0 items-center gap-1.5">
                                            <div className="truncate text-xs font-bold text-indigo-300">{item.style_number}</div>
                                            <button
                                              type="button"
                                              disabled={!canFeature("work_actions")} onClick={() => openAssignTaskForProduct(item)}
                                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 transition-colors hover:bg-emerald-500/20 hover:text-emerald-200"
                                              title={`Assign task for style ${item.style_number}`}
                                            >
                                              <ClipboardList size={12} />
                                            </button>
                                          </div>
                                          <div className="mt-0.5 truncate text-[10px] text-dark-text3">{item.vendor || "-"}</div>
                                        </div>
                                        {singleEditMode === "tags" && bulkTagPushTarget === "tags" && (
                                          <div className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-1.5 py-1">
                                            <ProductSelect
                                              value={bulkRowTagStoreSelections[item.style_number] || bulkTagStoreSelection}
                                              disabled={!canEditCurrentSingleMode}
                                              onChange={e => setBulkRowTagStoreSelections(prev => ({ ...prev, [item.style_number]: e.target.value as BulkTagStoreSelection }))}
                                              className="input-field h-7 w-[132px] max-w-full border-indigo-500/30 bg-dark-bg text-[11px] text-dark-text"
                                              title="Store to remove tags from for this style"
                                            >
                                              <option value="all">All stores</option>
                                              {availableShopifyStores(item).map(store => <option key={store} value={store}>{STORE_LABELS[store]}</option>)}
                                            </ProductSelect>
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
                                    <div className={`w-full min-w-0 ${isFerzanAdmin ? "max-w-[780px]" : "max-w-[520px]"} rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-2 shadow-inner shadow-black/20`}>
                                      <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">{singleModeLabel()}</div>
                                      {singleEditMode === "price" ? (
                                        <div className={`grid grid-cols-1 gap-2.5 ${isFerzanAdmin ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                                          <PriceInputWithModifiers value={bulkRowPriceDrafts[item.style_number]?.retail || ""} disabled={!canEditCurrentSingleMode} onChange={val => setBulkRowPriceDrafts(prev => ({ ...prev, [item.style_number]: { ...prev[item.style_number], retail: val } }))} placeholder={bulkPriceDraft.retail ? `Top retail: ${bulkPriceDraft.retail}` : "Retail override"} heightClass="h-8" theme="indigo" pctMod={retailPctMod} setPctMod={setRetailPctMod} addMod={retailAddMod} setAddMod={setRetailAddMod} onApplyPct={() => adjustRowPrice(item, "retail", "pct")} onApplyAdd={() => adjustRowPrice(item, "retail", "add")} />
                                          <PriceInputWithModifiers value={bulkRowPriceDrafts[item.style_number]?.wholesale || ""} disabled={!canEditCurrentSingleMode} onChange={val => setBulkRowPriceDrafts(prev => ({ ...prev, [item.style_number]: { ...prev[item.style_number], wholesale: val } }))} placeholder={bulkPriceDraft.wholesale ? `Top wholesale: ${bulkPriceDraft.wholesale}` : "Wholesale override"} heightClass="h-8" theme="emerald" pctMod={wholesalePctMod} setPctMod={setWholesalePctMod} addMod={wholesaleAddMod} setAddMod={setWholesaleAddMod} onApplyPct={() => adjustRowPrice(item, "wholesale", "pct")} onApplyAdd={() => adjustRowPrice(item, "wholesale", "add")} />
                                          {isFerzanAdmin && (
                                            <PriceInputWithModifiers
                                              value={costValueForStyle(item.style_number)}
                                              disabled={!canEditCurrentSingleMode}
                                              onChange={val => updateRowCost(item, val)}
                                              placeholder={bulkPriceDraft.cost ? `Top cost: ${bulkPriceDraft.cost}` : "Cost override"}
                                              heightClass="h-8"
                                              theme="amber"
                                              pctMod={costPctMod}
                                              setPctMod={setCostPctMod}
                                              addMod={costAddMod}
                                              setAddMod={setCostAddMod}
                                              onApplyPct={() => adjustRowCost(item, "pct")}
                                              onApplyAdd={() => adjustRowCost(item, "add")}
                                            />
                                          )}
                                        </div>
                                      ) : singleEditMode === "notes" ? (
                                        <textarea value={noteDrafts[item.style_number] ?? productNotes[item.style_number] ?? ""} readOnly={!canEditCurrentSingleMode} onChange={e => setNoteDrafts(prev => ({ ...prev, [item.style_number]: e.target.value }))} placeholder="Add note" className="input-field min-h-[96px] w-full resize-y text-xs" />
                                      ) : singleEditMode === "tags" && bulkTagPushTarget === "tags" && bulkRowRemoveAllTags[item.style_number] ? (
                                        <div className="max-w-full overflow-hidden rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">
                                          Remove every current tag from {(bulkRowTagStoreSelections[item.style_number] || bulkTagStoreSelection) === "all" ? "All connected stores" : STORE_LABELS[bulkRowTagStoreSelections[item.style_number] || bulkTagStoreSelection]}.
                                        </div>
                                      ) : (
                                        <>
                                          <div className={!canEditCurrentSingleMode ? "pointer-events-none" : ""}>
                                            <ProductSelect value={bulkRowValues[item.style_number] === "__custom__" ? "__custom__" : (bulkRowValues[item.style_number] || "")} onChange={e => { const value = e.target.value; setBulkRowValues(prev => ({ ...prev, [item.style_number]: value })); if (value !== "__custom__") { setBulkRowCustomDrafts(prev => { const next = { ...prev }; delete next[item.style_number]; return next; }); } }} className="input-field h-9 w-full border-indigo-500/30 bg-dark-bg2 text-xs text-dark-text focus:border-indigo-400" title="Optional row override">
                                              <option value="">Use top value{bulkSelectedValue ? `: ${bulkSelectedValue}` : ""}</option>
                                              {singleEditMode !== "status" && <option value="__custom__">+ Custom add</option>}
                                              {bulkRowValues[item.style_number] && bulkRowValues[item.style_number] !== "__custom__" && !singlePushOptions.includes(bulkRowValues[item.style_number]) && <option value={bulkRowValues[item.style_number]}>Custom: {bulkRowValues[item.style_number]}</option>}
                                              {singlePushOptions.map(option => <option key={option} value={option}>{option}</option>)}
                                            </ProductSelect>
                                          </div>
                                          {bulkRowValues[item.style_number] === "__custom__" && singleEditMode !== "status" && (
                                            <div className="mt-1 flex items-center gap-1.5">
                                              <input value={bulkRowCustomDrafts[item.style_number] || ""} readOnly={!canEditCurrentSingleMode} onChange={e => setBulkRowCustomDrafts(prev => ({ ...prev, [item.style_number]: e.target.value }))} onKeyDown={e => { if (e.key === "Enter") { const value = (bulkRowCustomDrafts[item.style_number] || "").trim(); if (value) setBulkRowValues(prev => ({ ...prev, [item.style_number]: value })); } }} placeholder="Custom Google Label" className="input-field h-8 min-w-0 flex-1 text-xs" />
                                              <button type="button" onClick={() => { const value = (bulkRowCustomDrafts[item.style_number] || "").trim(); if (value) setBulkRowValues(prev => ({ ...prev, [item.style_number]: value })); }} disabled={!(bulkRowCustomDrafts[item.style_number] || "").trim() || !canEditCurrentSingleMode} title="Use custom value for this style" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"><Plus size={14} /></button>
                                            </div>
                                          )}
                                        </>
                                      )}
                                      {singleEditMode === "tags" && bulkTagPushTarget === "tags" ? (
                                        <div className="mt-2 max-w-[520px]">
                                          {(() => {
                                            const preview = bulkTagPreviewForProduct(item);
                                            return (preview.add.length > 0 || preview.remove.length > 0) ? (
                                              <div className="mb-2 space-y-1.5 rounded-md border border-dark-border bg-dark-bg2/70 px-2 py-2">
                                                {preview.add.length > 0 && (
                                                  <div className="flex flex-wrap items-center gap-1">
                                                    <span className="text-[9px] font-black uppercase tracking-wide text-emerald-400">Will add</span>
                                                    {preview.add.map(tag => (
                                                      <span key={`single-add-${item.style_number}-${tag}`} className="rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">{tag}</span>
                                                    ))}
                                                  </div>
                                                )}
                                                {preview.remove.length > 0 && (
                                                  <div className="flex flex-wrap items-center gap-1">
                                                    <span className="text-[9px] font-black uppercase tracking-wide text-red-400">Will remove</span>
                                                    {preview.removeAll ? (
                                                      <span className="rounded-md border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[10px] font-bold text-red-200">All current tags</span>
                                                    ) : preview.remove.map(tag => (
                                                      <span key={`single-remove-${item.style_number}-${tag}`} className="rounded-md border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-200">{tag}</span>
                                                    ))}
                                                  </div>
                                                )}
                                              </div>
                                            ) : (
                                              <div className="mb-2 rounded-md border border-dark-border bg-dark-bg2/60 px-2 py-1.5 text-[10px] font-semibold text-dark-text3">No tag changes queued for this style</div>
                                            );
                                          })()}
                                          <div className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-dark-text3">Current Tags</div>
                                          <div className="max-h-16 max-w-full overflow-auto rounded-md border border-dark-border/70 bg-dark-bg2/70 px-2 py-1.5 custom-scrollbar">
                                            <div className="flex w-max max-w-none flex-nowrap gap-1 pr-2">
                                              {parseTagList(item.current_target_tags).length ? parseTagList(item.current_target_tags).map(tag => <span key={tag} className="shrink-0 rounded-md border border-indigo-500/25 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold leading-5 text-indigo-100">{tag}</span>) : <span className="shrink-0 rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] italic leading-5 text-dark-text3">No tags</span>}
                                            </div>                                </div>
                                        </div>
                                      ) : singleEditMode === "tags" && bulkTagPushTarget === "googleLabel" ? (
                                        <div className="mt-2 max-w-[520px]">
                                          {(() => {
                                            const preview = bulkGoogleLabelPreviewForProduct(item);
                                            return (preview.add.length > 0 || preview.remove.length > 0) ? (
                                              <div className="mb-2 space-y-1.5 rounded-md border border-dark-border bg-dark-bg2/70 px-2 py-2">
                                                {preview.add.length > 0 && (
                                                  <div className="flex flex-wrap items-center gap-1">
                                                    <span className="text-[9px] font-black uppercase tracking-wide text-emerald-600">Will add</span>
                                                    {preview.add.map(label => (
                                                      <span key={`single-google-add-${item.style_number}-${label}`} className="rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">{label}</span>
                                                    ))}
                                                  </div>
                                                )}
                                                {preview.remove.length > 0 && (
                                                  <div className="flex flex-wrap items-center gap-1">
                                                    <span className="text-[9px] font-black uppercase tracking-wide text-red-600">Will remove</span>
                                                    {preview.remove.map(label => (
                                                      <span key={`single-google-remove-${item.style_number}-${label}`} className="rounded-md border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-700">{label}</span>
                                                    ))}
                                                  </div>
                                                )}
                                              </div>
                                            ) : (
                                              <div className="mb-2 rounded-md border border-dark-border bg-dark-bg2/60 px-2 py-1.5 text-[10px] font-semibold text-dark-text3">No Google Label changes queued for this style</div>
                                            );
                                          })()}
                                          <div className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-dark-text3">Google Label</div>
                                          <div className="flex max-w-full flex-nowrap gap-1 overflow-x-auto overflow-y-hidden pb-1 pr-1 scrollbar-thin scrollbar-thumb-emerald-500/40 scrollbar-track-dark-bg2">
                                            {getRowCustomLabelDraft(item, bulkGoogleLabelKey) ? (
                                              <span className="shrink-0 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold leading-5 text-emerald-800">{getRowCustomLabelDraft(item, bulkGoogleLabelKey)}</span>
                                            ) : (
                                              <span className="shrink-0 rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] italic leading-5 text-dark-text3">No Google Label</span>
                                            )}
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

                        {/* Work panel on the right */}
                        {showSingleWorkPanel && canFeature("work") && (
                          <div className="flex h-full min-h-0 w-[400px] shrink-0 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
                            <LazyPane label="work order panel"><WorkOrderPanel
                              canEdit={canFeature("work_actions")}
                              key={`work-${canFeature("work_actions")}`}
                              itemId={singleEditStyle}
                              itemType="product"
                              initialDescription={product ? buildProductTaskDescription(product) : ""}
                              titlePrefix="Product Task: "
                              version={workOrdersVersion}
                              onUpdated={() => {
                                if (!isCurrentWorkOrderSource() || !workOrderScope.canView || !workOrderScope.singleOpen || !showSingleWorkPanel) return;
                                loadSingleEditWorkOrders();
                                setWorkOrdersVersion(prev => prev + 1);
                              }}
                              onClose={() => setShowSingleWorkPanel(false)}
                            /></LazyPane>
                          </div>
                        )}
                      </div>
                    </div>
                  </>,
                  document.body,
                );
              })()}
              {showBulkPushModal && canViewProductMode(bulkPushMode) && (() => {
                const canEditCurrentBulkMode =
                  bulkPushMode === "tags" ? (bulkTagPushTarget === "googleLabel" ? auth.canSubEditPushEditGoogleLabel("products") : auth.canSubEditPushEditTags("products")) :
                    bulkPushMode === "internalTags" ? canFeature("edit_internal_tags") :
                      bulkPushMode === "googleLabel" ? auth.canSubEditPushEditGoogleLabel("products") :
                        bulkPushMode === "status" ? auth.canSubEditPushEditStatus("products") :
                          bulkPushMode === "price" ? canEditPrice :
                            bulkPushMode === "publishChannels" ? auth.canSubEditPushEditPublishChannels("products") :
                              bulkPushMode === "notes" ? canEditProductNotes :
                                bulkPushMode === "sheetNote" ? canFeature("edit_sheet_note") :
                                  bulkPushMode === "overview" || bulkPushMode === "return" || bulkPushMode === "work" || bulkPushMode === "access" || bulkPushMode === "analytics" || bulkPushMode === "variantTracker" || bulkPushMode === "taskTracker" || bulkPushMode === "comparison" ? true : false;
                const activeBulkStyleNumber = bulkSelectedStyle || bulkAnalyticsStyle || selectedBulkProducts[0]?.style_number || "";
                const activeBulkOverviewProduct = selectedBulkProducts.find(product => product.style_number === activeBulkStyleNumber) || selectedBulkProducts[0] || null;
                const bulkAnalyticsProduct = activeBulkOverviewProduct;
                const selectBulkActiveStyle = (styleNumber: string) => {
                  setBulkSelectedStyle(styleNumber);
                  setBulkAnalyticsStyle(styleNumber);
                  setBulkOverviewOpenStyle(styleNumber);
                };
                const openBulkOverviewMode = (mode: ProductOverviewMode) => {
                  if (!canViewProductMode(mode)) return;
                  if (mode === "googleLabel") {
                    setBulkPushMode("tags");
                    setBulkTagPushTarget("googleLabel");
                    return;
                  }
                  setBulkPushMode(mode);
                  if (mode === "tags") setBulkTagPushTarget(auth.canSubEditPushViewTags("products") ? "tags" : "googleLabel");
                  if (mode === "work") setShowBulkWorkPanel(true);
                  if (mode === "analytics" && activeBulkOverviewProduct) {
                    setBulkAnalyticsStyle(activeBulkOverviewProduct.style_number);
                  }
                };

                return createPortal(
                  <>
                    <div className="fixed inset-0 z-[140]" style={{ backgroundColor: "rgba(15, 23, 42, 0.55)" }} onClick={() => setShowBulkPushModal(false)} />
                    <div className="product-style-popup fixed inset-0 z-[141] flex items-center justify-center p-6" onClick={() => setShowBulkPushModal(false)}>
                      <div className={`flex h-[calc(100vh-3rem)] max-h-[calc(100vh-3rem)] min-h-0 w-full gap-4 ${showBulkWorkPanel ? "max-w-[90vw]" : "max-w-[86vw]"}`} onClick={e => e.stopPropagation()}>
                        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
                          <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                            <div className="shrink-0">
                              <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Bulk Push</div>
                              <div className="mt-1 text-sm font-bold text-dark-text">{selectedBulkProducts.length} selected style{selectedBulkProducts.length === 1 ? "" : "s"}</div>
                            </div>
                            <div className="ml-auto hidden w-fit max-w-[760px] rounded-md border border-dark-border bg-dark-bg px-1.5 py-1 lg:block">
                              <div className="flex min-w-0 items-center justify-end gap-2.5">
                                {isProductsAdmin && !isPriceView && currentBulkAccessKey && (
                                  <div className="flex min-w-0 items-center justify-end gap-1.5">
                                    <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-dark-text3">
                                      <Users size={12} className="text-indigo-300" />
                                      <span className="hidden xl:inline">{currentBulkAccessLabel} Access</span><span className="xl:hidden">Access</span>
                                    </div>
                                    <div data-products-dropdown="access" className="relative w-[170px] shrink-0">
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
                                    {bulkAccessError && <div className="mt-1 text-[10px] font-semibold text-red-300">{bulkAccessError}</div>}
                                  </div>
                                )}
                              </div>
                            </div>
                            <EditTabsButton open={bulkTabsMenuOpen} onToggle={() => setBulkTabsMenuOpen(open => !open)} />
                            {!showBulkWorkPanel && canFeature("work") && (
                              <button
                                onClick={() => setShowBulkWorkPanel(true)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 text-[11px] font-bold text-indigo-300 transition-colors hover:bg-indigo-500/25"
                                title="Open Work Panel"
                              >
                                <ClipboardList size={13} />
                                <span>Work</span>
                              </button>
                            )}
                            <button onClick={() => setShowBulkPushModal(false)} className="shrink-0 rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text">
                              <X size={16} />
                            </button>
                          </div>

                          <div className="shrink-0 flex flex-wrap items-center gap-3 border-b border-dark-border px-5 py-3">
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                              <div className="flex min-w-0 flex-wrap gap-1 rounded-lg border border-dark-border bg-dark-bg px-1 py-1">
                                {([
                                  ["overview", "Overview", auth.canSubEditDetails("products")],
                                  ["tags", "All Tags", auth.canSubEditPushViewTags("products") || auth.canSubEditPushViewGoogleLabel("products")],
                                  ["internalTags", "Internal Tags", auth.canSubEditDetails("products")],
                                  ["status", "Status", auth.canSubEditPushViewStatus("products")],
                                  ["price", "Price", auth.canSubEditPushViewPrice("products")],
                                  ["publishChannels", "Publish Channels", auth.canSubEditPushViewPublishChannels("products")],
                                  ["return", "Return", auth.canView("products")],
                                  ["notes", "Notes", auth.canSubEditPushViewNotes("products")],
                                  ["sheetNote", "Sheet Note", auth.canSubEditPushViewNotes("products") || auth.canView("products")],
                                  ["access", "Access", true],
                                  ["analytics", "Analytics", auth.canSubEditDetails("products")],
                                  ["variantTracker", "Variant Tracker", auth.canSubEditDetails("products")],
                                  ["taskTracker", "Task Tracker", true],
                                  ["comparison", "Comparison", true],
                                ] as [BulkPushMode, string, boolean][])
                                  .filter(([mode, , hasView]) => hasView && canViewProductMode(mode) && (mode === "comparison" || isEditTabVisible(mode)))
                                  .map(([mode, label]) => (
                                    <button
                                      key={mode}
                                      type="button"
                                      onClick={() => {
                                        setBulkPushMode(mode);
                                        if (mode === "tags") setBulkTagPushTarget(auth.canSubEditPushViewTags("products") ? "tags" : "googleLabel");
                                        setBulkOverviewColumnsOpen(false);
                                        if (mode === "work") {
                                          setShowBulkWorkPanel(true);
                                        }
                                        setBulkPushValue("");
                                        setBulkCustomOpen(false);
                                        setBulkCustomDraft("");
                                        setBulkTagPickerOpen(false);
                                        setBulkValuePickerOpen(false);
                                        setBulkPriceDraft({ retail: "", wholesale: "", cost: "" });
                                        setBulkRowValues({});
                                        setBulkRowCustomDrafts({});
                                        setBulkRowPriceDrafts({});
                                        setBulkSelectedSalesChannels({});
                                        setBulkRowTagStoreSelections({});
                                        setBulkRowRemoveAllTags({}); setBulkRowRemoveTagValues({}); setBulkRemoveTagValue("");
                                      }}
                                      className={`rounded-md px-3 py-2 text-xs font-bold transition-colors ${bulkPushMode === mode ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}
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
                                        const selectedStoreIds = new Set(getSelectedPublicationIds(store));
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
                                                  <label key={channel.id} className={`flex cursor-pointer items-start gap-2 rounded border px-2 py-1.5 text-[11px] transition-colors ${selectedStoreIds.has(channel.id) ? "border-indigo-500/70 bg-indigo-500/15 text-indigo-100" : "border-dark-border/60 bg-dark-bg2 text-dark-text2 hover:border-indigo-500/40"} ${!canEditCurrentBulkMode ? "pointer-events-none" : ""}`}>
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
                            {bulkPushMode === "status" ? (
                              <div className="ml-auto flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
                                <button
                                  type="button"
                                  onClick={() => pushSelectedStatusGroup("retail")}
                                  disabled={selectedBulkProducts.length === 0 || bulkPushing || !canEditCurrentBulkMode || !selectedBulkProducts.some(product => hasDraftStatusStore(product, "retail"))}
                                  className="min-h-9 rounded-lg bg-[#059669] px-4 py-2 text-xs font-bold !text-white hover:bg-[#047857] hover:!text-white disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  {bulkPushing ? "Pushing..." : "Retail Active Push"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => pushSelectedStatusGroup("wholesale")}
                                  disabled={selectedBulkProducts.length === 0 || bulkPushing || !canEditCurrentBulkMode || !selectedBulkProducts.some(product => hasDraftStatusStore(product, "wholesale"))}
                                  className="min-h-9 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  {bulkPushing ? "Pushing..." : "Wholesale Active Push"}
                                </button>
                              </div>
                            ) : bulkPushMode === "overview" || bulkPushMode === "return" || bulkPushMode === "work" || bulkPushMode === "access" || bulkPushMode === "analytics" || bulkPushMode === "variantTracker" || bulkPushMode === "taskTracker" || bulkPushMode === "comparison" || bulkPushMode === "sheetNote" || bulkPushMode === "internalTags" ? null : (
                              <button
                                onClick={bulkPushMode === "notes" ? saveSelectedBulkNotes : pushSelectedBulkToShopify}
                                disabled={
                                  selectedBulkProducts.length === 0 ||
                                  bulkPushing ||
                                  !canEditCurrentBulkMode ||
                                  (bulkPushMode === "tags"
                                    ? !selectedBulkProducts.some(product => hasBulkValueForProduct(product))
                                    : bulkPushMode !== "notes" && selectedBulkProducts.some(product => !hasBulkValueForProduct(product)))
                                }
                                className="ml-auto min-h-9 w-full shrink-0 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40 sm:w-auto"
                              >
                                {bulkPushing
                                  ? (bulkPushMode === "notes" ? "Saving..." : "Pushing...")
                                  : bulkPushMode === "notes"
                                    ? "Save Notes"
                                    : bulkPushMode === "publishChannels"
                                      ? "Push Selected Channels"
                                      : "Push to Shopify for All"}
                              </button>
                            )}
                          </div>

                          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 custom-scrollbar">
                            {bulkPushMode !== "overview" && bulkPushMode !== "return" && bulkPushMode !== "notes" && bulkPushMode !== "sheetNote" && bulkPushMode !== "internalTags" && bulkPushMode !== "publishChannels" && bulkPushMode !== "work" && bulkPushMode !== "access" && bulkPushMode !== "analytics" && bulkPushMode !== "variantTracker" && bulkPushMode !== "taskTracker" && bulkPushMode !== "comparison" && (
                              <div className="mb-4 rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-3">
                                <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">{bulkModeLabel()}</div>
                                {bulkPushMode === "price" ? (
                                  <div className="flex max-w-3xl flex-wrap items-start gap-4">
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

                                    {isFerzanAdmin && (
                                      <PriceInputWithModifiers
                                        value={bulkPriceDraft.cost}
                                        disabled={!canEditCurrentBulkMode}
                                        onChange={updateTopCost}
                                        placeholder="Cost price"
                                        widthClass="w-[240px]"
                                        theme="amber"
                                        pctMod={costPctMod}
                                        setPctMod={setCostPctMod}
                                        addMod={costAddMod}
                                        setAddMod={setCostAddMod}
                                        onApplyPct={() => adjustTopCost("pct")}
                                        onApplyAdd={() => adjustTopCost("add")}
                                      />
                                    )}
                                  </div>
                                ) : bulkPushMode === "tags" ? (
                                  <div className="space-y-3">
                                    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dark-border bg-dark-bg px-3 py-2">
                                      <div className="flex rounded-md border border-dark-border bg-dark-bg2 p-1">
                                        <button type="button" onClick={() => { setBulkTagPushTarget("tags"); setBulkPushValue(""); setBulkCustomOpen(false); setBulkCustomDraft(""); }} disabled={!auth.canSubEditPushViewTags("products")} className={`rounded px-3 py-1.5 text-[11px] font-bold transition-colors ${bulkTagPushTarget === "tags" ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"} disabled:cursor-not-allowed disabled:opacity-40`}>Push Tags</button>
                                        <button type="button" onClick={() => { setBulkTagPushTarget("googleLabel"); setBulkPushValue(parseTagList(bulkPushValue)[0] || ""); setBulkCustomOpen(false); setBulkCustomDraft(""); setBulkRowRemoveAllTags({}); setBulkRowRemoveTagValues({}); setBulkRemoveTagValue(""); }} disabled={!auth.canSubEditPushViewGoogleLabel("products")} className={`rounded px-3 py-1.5 text-[11px] font-bold transition-colors ${bulkTagPushTarget === "googleLabel" ? "bg-emerald-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"} disabled:cursor-not-allowed disabled:opacity-40`}>Google Label</button>
                                      </div>
                                      {bulkTagPushTarget === "googleLabel" && (
                                        <>
                                          <label className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">
                                            Push to
                                            <ProductSelect
                                              value={bulkGoogleLabelKey}
                                              aria-label="Google label field"
                                              onChange={e => setBulkGoogleLabelKey(e.target.value as GoogleLabelKey)}
                                              className="h-8 rounded-md border border-emerald-500/40 bg-dark-bg2 px-2 text-xs font-bold normal-case tracking-normal text-emerald-200 outline-none focus:border-emerald-400"
                                            >
                                              {GOOGLE_LABEL_KEY_OPTIONS.map(option => (
                                                <option key={option.key} value={option.key}>{option.label}</option>
                                              ))}
                                            </ProductSelect>
                                          </label>
                                          <ProductSelect aria-label="Target stores" value={bulkTagStoreSelection} onChange={e => setBulkTagStoreSelection(e.target.value as BulkTagStoreSelection)} className="input-field h-8 w-[170px] border-emerald-500/30 bg-dark-bg2 text-[11px] text-dark-text">
                                            <option value="all">All stores</option>
                                            {bulkTagStoreOptions.map(store => <option key={store} value={store}>{STORE_LABELS[store]}</option>)}
                                          </ProductSelect>
                                          <span className="text-[10px] font-semibold text-dark-text3">Target: {bulkTagTargetLabel}</span>
                                        </>
                                      )}
                                    </div>
                                    <div className="max-h-[calc(100vh-360px)] min-h-[380px] overflow-auto pr-2 pb-3 custom-scrollbar">
                                      <div className={`grid gap-5 ${bulkTagPushTarget === "googleLabel" ? "min-w-[2090px] grid-cols-[270px_270px_270px_270px_270px_270px_330px]" : "min-w-[1800px] grid-cols-[270px_270px_270px_270px_270px_330px]"}`}>
                                        <TagPrefixSelectorColumn
                                          title="Pin Tag"
                                          disabled={!canEditCurrentBulkMode}
                                          themeColor="cyan"
                                          prefix="pin"
                                          allTags={bulkTagOptions}
                                          exactTags={bulkPinTags}
                                          hiddenTags={deletedTagOptions} selectedTags={bulkSelectedTags}
                                          removeTags={bulkSelectedRemoveTags}
                                          onToggleRemoveTag={toggleBulkRemoveTagValue}
                                          onToggleTag={toggleBulkTagValue}
                                          onToggleAll={selectAll => toggleBulkTagList(bulkPinTags, selectAll)}
                                          onDeleteTagOption={isProductsAdmin ? removeTagOption : undefined} showAllControl={bulkTagPushTarget === "tags"}
                                        />
                                        <TagPrefixSelectorColumn
                                          title="Best Tag"
                                          disabled={!canEditCurrentBulkMode}
                                          themeColor="indigo"
                                          prefix="best"
                                          allTags={bulkTagOptions}
                                          exactTags={bulkBestTags}
                                          hiddenTags={deletedTagOptions} selectedTags={bulkSelectedTags}
                                          removeTags={bulkSelectedRemoveTags}
                                          onToggleRemoveTag={toggleBulkRemoveTagValue}
                                          onToggleTag={toggleBulkTagValue}
                                          onToggleAll={selectAll => toggleBulkTagList(bulkBestTags, selectAll)}
                                          onDeleteTagOption={isProductsAdmin ? removeTagOption : undefined} showAllControl={bulkTagPushTarget === "tags"}
                                        />
                                        <TagPrefixSelectorColumn
                                          title="Top Tag"
                                          disabled={!canEditCurrentBulkMode}
                                          themeColor="emerald"
                                          prefix="top"
                                          allTags={bulkTagOptions}
                                          exactTags={bulkTopTags}
                                          hiddenTags={deletedTagOptions} selectedTags={bulkSelectedTags}
                                          removeTags={bulkSelectedRemoveTags}
                                          onToggleRemoveTag={toggleBulkRemoveTagValue}
                                          onToggleTag={toggleBulkTagValue}
                                          onToggleAll={selectAll => toggleBulkTagList(bulkTopTags, selectAll)}
                                          onDeleteTagOption={isProductsAdmin ? removeTagOption : undefined} showAllControl={bulkTagPushTarget === "tags"}
                                        />
                                        <TagPrefixSelectorColumn
                                          title="No Tag"
                                          disabled={!canEditCurrentBulkMode}
                                          themeColor="indigo"
                                          prefix="no"
                                          allTags={bulkTagOptions}
                                          exactTags={bulkNoTags}
                                          hiddenTags={deletedTagOptions} selectedTags={bulkSelectedTags}
                                          removeTags={bulkSelectedRemoveTags}
                                          onToggleRemoveTag={toggleBulkRemoveTagValue}
                                          onToggleTag={toggleBulkTagValue}
                                          onToggleAll={selectAll => toggleBulkTagList(bulkNoTags, selectAll)}
                                          onDeleteTagOption={isProductsAdmin ? removeTagOption : undefined} showAllControl={bulkTagPushTarget === "tags"}
                                        />
                                        <TagPrefixSelectorColumn
                                          title="Collection Tag"
                                          disabled={!canEditCurrentBulkMode}
                                          themeColor="emerald"
                                          prefix={null}
                                          allTags={bulkTagOptions}
                                          exactTags={bulkCollectionTags}
                                          hiddenTags={deletedTagOptions} selectedTags={bulkSelectedTags}
                                          removeTags={bulkSelectedRemoveTags}
                                          onToggleRemoveTag={toggleBulkRemoveTagValue}
                                          onToggleTag={toggleBulkTagValue}
                                          onToggleAll={selectAll => toggleBulkTagList(bulkCollectionTags, selectAll)}
                                          onDeleteTagOption={isProductsAdmin ? removeTagOption : undefined} showAllControl={bulkTagPushTarget === "tags"}
                                        />
                                        {bulkTagPushTarget === "googleLabel" && (
                                          <TagPrefixSelectorColumn
                                            title="Master Product Name"
                                            disabled={!canEditCurrentBulkMode}
                                            themeColor="fuchsia"
                                            prefix={null}
                                            allTags={masterProductLabels}
                                            exactTags={masterProductLabels}
                                            selectedTags={bulkSelectedTags}
                                            onToggleTag={toggleBulkTagValue}
                                            onToggleAll={() => { }}
                                            onDeleteTagOption={isProductsAdmin ? removeMasterProductLabel : undefined}
                                            showAllControl={false}
                                            customInput={
                                              <div className="flex items-center gap-1.5">
                                                <input
                                                  value={masterProductLabelDraft}
                                                  onChange={e => setMasterProductLabelDraft(e.target.value)}
                                                  onKeyDown={e => { if (e.key === "Enter") void addMasterProductLabel(); }}
                                                  placeholder="Add Master Product Name"
                                                  className="input-field h-8 min-w-0 flex-1 text-xs"
                                                />
                                                <button
                                                  type="button"
                                                  onClick={() => void addMasterProductLabel()}
                                                  disabled={!masterProductLabelDraft.trim()}
                                                  title="Add Master Product Name label"
                                                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-fuchsia-500/30 bg-fuchsia-500/15 text-fuchsia-300 hover:bg-fuchsia-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                                                >
                                                  <Plus size={14} />
                                                </button>
                                              </div>
                                            }
                                          />
                                        )}
                                        <TagPrefixSelectorColumn
                                          title="Other / Custom Tags"
                                          disabled={!canEditCurrentBulkMode}
                                          themeColor="cyan"
                                          prefix={null}
                                          allTags={bulkTagOptions}
                                          hiddenTags={deletedTagOptions} selectedTags={bulkSelectedTags}
                                          removeTags={bulkSelectedRemoveTags}
                                          onToggleRemoveTag={toggleBulkRemoveTagValue}
                                          onToggleTag={toggleBulkTagValue}
                                          onToggleAll={selectAll => toggleAllTagsInCategory(null, selectAll)}
                                          onDeleteTagOption={isProductsAdmin ? removeTagOption : undefined} showAllControl={bulkTagPushTarget === "tags"}
                                          customInput={
                                            <div className="flex items-center gap-1.5">
                                              <input
                                                value={bulkCustomDraft}
                                                onChange={e => setBulkCustomDraft(e.target.value)}
                                                onKeyDown={e => { if (e.key === "Enter") applyBulkCustomValue(); }}
                                                placeholder={bulkTagPushTarget === "googleLabel" ? "Custom Google Label" : "Add custom tag"}
                                                className="input-field h-8 min-w-0 flex-1 text-xs"
                                              />
                                              <button
                                                type="button"
                                                onClick={applyBulkCustomValue}
                                                disabled={!bulkCustomDraft.trim()}
                                                title={bulkTagPushTarget === "googleLabel" ? "Use custom Google Label" : "Add custom tag"}
                                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                                              >
                                                <Plus size={14} />
                                              </button>
                                            </div>
                                          }
                                        />
                                      </div>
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
                            )}
                            {bulkPushMode === "overview" ? (
                              selectedBulkProducts.length === 0 ? (
                                <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                              ) : (() => {
                                const overviewQuery = bulkOverviewSearch.trim().toLowerCase();
                                const filteredOverviewProducts = selectedBulkProducts.filter(product =>
                                  product.style_number.toLowerCase().includes(overviewQuery)
                                );
                                const openOverviewStyle = bulkOverviewOpenStyle || activeBulkOverviewProduct?.style_number || selectedBulkProducts[0]?.style_number || "";

                                return (
                                  <div className="space-y-4">
                                    <div className="flex flex-wrap items-center justify-between gap-3 overflow-visible">
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">
                                        Selected Styles Overview ({selectedBulkProducts.length} selected)
                                      </div>
                                      <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
                                        <OverviewColumnsButton
                                          open={bulkOverviewColumnsOpen}
                                          onToggle={() => {
                                            setSingleOverviewColumnsOpen(false);
                                            setBulkOverviewColumnsOpen(open => !open);
                                          }}
                                        />
                                        <div className="relative w-full sm:w-72">
                                          <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-dark-text3">
                                            <Search size={12} />
                                          </span>
                                          <input
                                            value={bulkOverviewSearch}
                                            onChange={event => setBulkOverviewSearch(event.target.value)}
                                            placeholder="Search style number..."
                                            className="input-field h-8 w-full rounded-md border-dark-border bg-dark-bg pl-8 pr-8 text-[11px]"
                                          />
                                          {bulkOverviewSearch && (
                                            <button
                                              type="button"
                                              onClick={() => setBulkOverviewSearch("")}
                                              className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-dark-text3 hover:text-dark-text"
                                              title="Clear search"
                                            >
                                              <X size={11} />
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    </div>

                                    <div className="space-y-3">
                                      {filteredOverviewProducts.length === 0 ? (
                                        <div className="rounded-xl border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-[11px] text-dark-text3">No matching styles found.</div>
                                      ) : filteredOverviewProducts.map(product => {
                                        const isOpen = openOverviewStyle === product.style_number;
                                        const tdoStatus = storeStatus(product, "tdo");

                                        return (
                                          <div
                                            key={product.style_number}
                                            className={`overflow-hidden rounded-xl border transition-all ${isOpen
                                              ? "border-indigo-400/80 bg-dark-bg2 shadow-[0_0_0_1px_rgba(129,140,248,0.2)]"
                                              : "border-dark-border bg-dark-bg3 hover:border-indigo-500/35"
                                              }`}
                                          >
                                            <button
                                              type="button"
                                              onClick={() => selectBulkActiveStyle(product.style_number)}
                                              className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-dark-bg2/80"
                                            >
                                              <span className="h-12 w-10 shrink-0 overflow-hidden rounded-md border border-dark-border bg-dark-bg">
                                                {product.first_image_url ? (
                                                  <img src={product.first_image_url} alt={product.style_number} className="h-full w-full object-cover" />
                                                ) : (
                                                  <span className="flex h-full w-full items-center justify-center text-dark-text3">
                                                    <Package size={13} />
                                                  </span>
                                                )}
                                              </span>

                                              <span className="min-w-0 flex-1">
                                                <span className="flex min-w-0 flex-wrap items-center gap-2">
                                                  <span className="truncate text-sm font-black text-dark-text">{product.style_number}</span>
                                                  {tdoStatus !== "missing" && (
                                                    <span className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${tdoStatus === "active"
                                                      ? "bg-emerald-500/15 text-emerald-300"
                                                      : tdoStatus === "draft"
                                                        ? "bg-amber-500/15 text-amber-300"
                                                        : "bg-slate-500/15 text-slate-300"
                                                      }`}>
                                                      {tdoStatus}
                                                    </span>
                                                  )}
                                                </span>
                                                <span className="mt-0.5 block truncate text-[10px] font-medium text-dark-text3">
                                                  {product.vendor || "Master Products"}
                                                </span>
                                              </span>

                                              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors ${isOpen ? "border-indigo-500/50 bg-indigo-500/20 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3"
                                                }`}>
                                                {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                              </span>
                                            </button>

                                            {isOpen && (
                                              <div className="border-t border-dark-border bg-dark-bg px-3 py-4 sm:px-4">
                                                <ProductStyleOverview
                                                  canViewWork={canFeature("work")}
                                                  product={product}
                                                  metricWindow={metricWindow}
                                                  note={productNotes[product.style_number] ?? ""}
                                                  noteDraft={noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? ""}
                                                  accessItems={productOverviewAccessItems()}
                                                  visibleSections={{ ...resolvedOverviewSectionVisibility, ...Object.fromEntries(Object.entries(linkedLook?.popupParts || {}).filter(([, on]) => on === false)) }}
                                                  onOpenMode={openBulkOverviewMode}
                                                  onAssignTask={openAssignTaskForProduct}
                                                  onSelectWorkOrder={(id) => selectProductWorkOrder(id, "bulk")}
                                                  workOrdersVersion={workOrdersVersion}
                                                />
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })()
                            ) : bulkPushMode === "return" ? (
                              selectedBulkProducts.length === 0 ? (
                                <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                              ) : (
                                <div className="space-y-4">
                                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-3">
                                    <div>
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Bulk Return History</div>
                                      <div className="mt-1 text-xs text-dark-text2">{selectedBulkProducts.length} selected styles - last 90 days</div>
                                    </div>
                                    <button aria-busy={Boolean(bulkReturnLoading)} type="button" onClick={loadBulkReturnData} disabled={bulkReturnLoading} className="inline-flex h-8 items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[11px] font-bold text-dark-text2 hover:border-indigo-400/50 hover:text-indigo-200 disabled:opacity-50">
                                      <RefreshCw size={13} /> {(bulkReturnLoading) ? "Refreshing…" : "Refresh"}
                                    </button>
                                  </div>
                                  {bulkReturnError ? <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">{bulkReturnError}</div> : null}
                                  {<PageLoadingBoundary loading={Boolean(bulkReturnLoading)} compact skeleton={<PageSkeleton name="return data" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={5} rowHeight={36} columns={["Date", "Order", "SKU", "Size", "Qty", "Reason", "Status"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "14.29%" }))} /></PageSkeleton>}>{(bulkReturnLoading) ? null : ((() => {
                                    const rows = selectedBulkProducts
                                      .map(product => ({ product, group: bulkReturnGroups[product.style_number.trim().toLowerCase()] }))
                                      .filter(row => row.group && row.group.count > 0)
                                      .sort((a, b) => (b.group?.count || 0) - (a.group?.count || 0) || a.product.style_number.localeCompare(b.product.style_number));
                                    if (rows.length === 0) {
                                      return <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">No returns found for selected styles in the last 90 days.</div>;
                                    }
                                    const openStyle = bulkOverviewOpenStyle || rows[0].product.style_number;
                                    return (
                                      <div className="space-y-3">
                                        {rows.map(({ product, group }) => {
                                          const isOpen = openStyle === product.style_number;
                                          const details = sortReturnDetails(group?.details || [], bulkReturnSort);
                                          return (
                                            <div key={product.style_number} className={`overflow-hidden rounded-xl border ${isOpen ? "border-indigo-400/80 bg-dark-bg2" : "border-dark-border bg-dark-bg3"}`}>
                                              <button type="button" onClick={() => setBulkOverviewOpenStyle(isOpen ? "" : product.style_number)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-dark-bg2/80">
                                                {product.first_image_url ? <img src={product.first_image_url} alt={product.style_number} className="h-12 w-10 shrink-0 rounded-md border border-dark-border object-cover" /> : <div className="flex h-12 w-10 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg"><Package size={13} className="text-dark-text3" /></div>}
                                                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-black text-dark-text">{product.style_number}</span><span className="mt-0.5 block text-[10px] text-dark-text3">{group?.count || 0} returns - Last return: {group?.last_return_date || "-"}</span></span>
                                                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${isOpen ? "border-indigo-500/50 bg-indigo-500/20 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3"}`}>{isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
                                              </button>
                                              {isOpen && (
                                                <div className="border-t border-dark-border bg-dark-bg px-3 py-3">
                                                  <div className="overflow-x-auto rounded-lg border border-dark-border custom-scrollbar">
                                                    <table className="min-w-full text-xs">
                                                      <thead className="bg-dark-bg2 text-dark-text3"><tr>
                                                        <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase"><button type="button" onClick={() => setBulkReturnSort(sort => sort?.key === "date" && sort.dir === "desc" ? { key: "date", dir: "asc" } : { key: "date", dir: "desc" })} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-dark-bg" title="Sort by date">Date {bulkReturnSort?.key === "date" ? (bulkReturnSort.dir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />) : <span className="text-dark-text3">-</span>}</button></th>
                                                        <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">Order</th><th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">SKU</th>
                                                        <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase"><button type="button" onClick={() => setBulkReturnSort(sort => sort?.key === "size" && sort.dir === "asc" ? { key: "size", dir: "desc" } : { key: "size", dir: "asc" })} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-dark-bg" title="Sort by size">Size {bulkReturnSort?.key === "size" ? (bulkReturnSort.dir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />) : <span className="text-dark-text3">-</span>}</button></th>
                                                        <th className="whitespace-nowrap px-2 py-2.5 text-center font-semibold uppercase"><button type="button" onClick={() => setBulkReturnSort(sort => sort?.key === "qty" && sort.dir === "asc" ? { key: "qty", dir: "desc" } : { key: "qty", dir: "asc" })} className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-dark-bg" title="Sort by quantity">Qty {bulkReturnSort?.key === "qty" ? (bulkReturnSort.dir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />) : <span className="text-dark-text3">-</span>}</button></th>
                                                        <th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">Reason</th><th className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">Status</th>
                                                      </tr></thead>
                                                      <tbody className="divide-y divide-dark-border/50">{details.map((detail, index) => (<tr key={detail.return_id || `${detail.order_id || detail.order_number}-${index}`} className="hover:bg-dark-bg3/50 h-10"><td className="whitespace-nowrap px-2 py-2 font-mono text-dark-text2">{detail.date || "-"}</td><td className="whitespace-nowrap px-2 py-2 text-dark-text2">{detail.order_number || detail.order_id || detail.return_id || "-"}</td><td className="whitespace-nowrap px-2 py-2 font-mono text-dark-text">{detail.sku || "-"}</td><td className="whitespace-nowrap px-2 py-2 text-dark-text2"><span className="rounded bg-dark-bg3 px-1.5 py-0.5 font-mono text-dark-text3">{detail.size || "-"}</span></td><td className="whitespace-nowrap px-2 py-2 text-center font-mono text-dark-text2">{detail.quantity ?? "-"}</td><td className="max-w-72 px-2 py-2 text-dark-text2"><span className="block truncate" title={detail.reason || ""}>{detail.reason || "-"}</span></td><td className="whitespace-nowrap px-2 py-2"><span className="rounded-md bg-dark-bg3 px-2 py-0.5 text-[10px] font-semibold uppercase text-dark-text2">{String(detail.status || "-").replace(/_/g, " ")}</span></td></tr>))}</tbody>
                                                    </table>
                                                  </div>
                                                </div>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    );
                                  })())}</PageLoadingBoundary>}
                                </div>
                              )
                            ) : bulkPushMode === "analytics" ? (
                              selectedBulkProducts.length === 0 ? (
                                <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                              ) : selectedBulkProducts.length === 1 ? (
                                <div className="flex min-h-[220px] flex-col gap-3">
                                  {bulkAnalyticsProduct && (
                                    <LazyPane label="product drawer"><ProductDrawer
                                      canSyncVariants={canFeature("sync_variants")}
                                      canViewWork={canFeature("work")}
                                      canEditWork={canFeature("work_actions")}
                                      embedded
                                      styleNumber={bulkAnalyticsProduct.style_number}
                                      products={products}
                                      onClose={() => setShowBulkPushModal(false)}
                                      onRefresh={() => { loadOverview(); fetchProducts({ preserveScroll: true }); }}
                                      note={productNotes[bulkAnalyticsProduct.style_number] ?? ""}
                                      noteDraft={noteDrafts[bulkAnalyticsProduct.style_number] ?? productNotes[bulkAnalyticsProduct.style_number] ?? ""}
                                      canEditNotes={canEditProductNotes}
                                      savingNote={savingNoteStyle === bulkAnalyticsProduct.style_number}
                                      onNoteDraftChange={(note) => setNoteDrafts(prev => ({ ...prev, [bulkAnalyticsProduct.style_number]: note }))}
                                      onSaveNote={() => saveProductNote(bulkAnalyticsProduct.style_number)}
                                      onSelectWorkOrder={(id) => selectProductWorkOrder(id, "bulk")}
                                    /></LazyPane>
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
                                      const isOpen = activeBulkStyleNumber === product.style_number;
                                      return (
                                        <div key={product.style_number} className="flex flex-col">
                                          <button
                                            type="button"
                                            onClick={() => selectBulkActiveStyle(product.style_number)}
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
                                              <div className="flex min-w-0 items-center gap-1.5">
                                                <span className="truncate text-xs font-bold text-dark-text">Style {product.style_number}</span>
                                                <span
                                                  role="button"
                                                  tabIndex={0}
                                                  aria-disabled={!canFeature("work_actions")} onClick={(e) => { e.stopPropagation(); openAssignTaskForProduct(product); }}
                                                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openAssignTaskForProduct(product); } }}
                                                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 transition-colors hover:bg-emerald-500/20 hover:text-emerald-200"
                                                  title={`Assign task for style ${product.style_number}`}
                                                >
                                                  <ClipboardList size={12} />
                                                </span>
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
                                              <LazyPane label="product drawer"><ProductDrawer
                                                canSyncVariants={canFeature("sync_variants")}
                                                canViewWork={canFeature("work")}
                                                canEditWork={canFeature("work_actions")}
                                                embedded
                                                styleNumber={product.style_number}
                                                products={products}
                                                onClose={() => setShowBulkPushModal(false)}
                                                onRefresh={() => { loadOverview(); fetchProducts({ preserveScroll: true }); }}
                                                note={productNotes[product.style_number] ?? ""}
                                                noteDraft={noteDrafts[product.style_number] ?? productNotes[product.style_number] ?? ""}
                                                canEditNotes={canEditProductNotes}
                                                savingNote={savingNoteStyle === product.style_number}
                                                onNoteDraftChange={(note) => setNoteDrafts(prev => ({ ...prev, [product.style_number]: note }))}
                                                onSaveNote={() => saveProductNote(product.style_number)}
                                                onSelectWorkOrder={(id) => selectProductWorkOrder(id, "bulk")}
                                              /></LazyPane>
                                            </div>
                                          )}
                                        </div>
                                      );
                                    });
                                  })()}
                                </div>
                              )
                            ) : bulkPushMode === "variantTracker" ? (
                              selectedBulkProducts.length === 0 ? (
                                <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                              ) : selectedBulkProducts.length === 1 ? (
                                <LazyPane label="variant tracker tab"><VariantTrackerTab
                                  sourceKey={`${auth.user?.id}:${selectedBulkProducts[0].style_number}:${selectedBulkProducts[0].vendor || ""}`}
                                  canSync={canFeature("sync_variants")}
                                  canOpenImage={canFeature("image")}
                                  product={selectedBulkProducts[0]}
                                  onRefresh={() => { loadOverview(); fetchProducts({ preserveScroll: true }); }}
                                /></LazyPane>
                              ) : (
                                <div className="flex flex-col gap-2.5 w-full py-2">
                                  <div className="mb-2 flex items-center justify-between gap-3">
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">
                                      Selected Styles Variant Tracker ({selectedBulkProducts.length} selected)
                                    </div>
                                    <div className="relative w-64">
                                      <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-dark-text3">
                                        <Search size={12} />
                                      </span>
                                      <input
                                        type="text"
                                        placeholder="Search style number..."
                                        value={bulkVariantTrackerSearch}
                                        onChange={(e) => setBulkVariantTrackerSearch(e.target.value)}
                                        className="input-field h-7 w-full rounded-md border-dark-border bg-dark-bg3 py-1 pl-8 pr-7 text-[10px]"
                                      />
                                      {bulkVariantTrackerSearch && (
                                        <button
                                          type="button"
                                          onClick={() => setBulkVariantTrackerSearch("")}
                                          className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-dark-text3 hover:text-dark-text"
                                          title="Clear search"
                                        >
                                          <X size={10} />
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                  {(() => {
                                    const query = bulkVariantTrackerSearch.trim().toLowerCase();
                                    const filteredProducts = selectedBulkProducts.filter(product => product.style_number.toLowerCase().includes(query));
                                    if (filteredProducts.length === 0) {
                                      return <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">No matching styles found.</div>;
                                    }
                                    const openStyle = activeBulkStyleNumber || filteredProducts[0]?.style_number || "";
                                    return filteredProducts.map(product => {
                                      const isOpen = openStyle === product.style_number;
                                      return (
                                        <div key={product.style_number} className={`overflow-hidden rounded-xl border ${isOpen ? "border-indigo-400/80 bg-dark-bg2" : "border-dark-border bg-dark-bg3 hover:border-indigo-500/35"}`}>
                                          <button
                                            type="button"
                                            onClick={() => selectBulkActiveStyle(isOpen ? "" : product.style_number)}
                                            className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-dark-bg2/80"
                                          >
                                            {product.first_image_url ? (
                                              <img src={product.first_image_url} alt={product.style_number} className="h-12 w-10 shrink-0 rounded-md border border-dark-border object-cover" />
                                            ) : (
                                              <div className="flex h-12 w-10 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg"><Package size={13} className="text-dark-text3" /></div>
                                            )}
                                            <span className="min-w-0 flex-1">
                                              <span className="block truncate text-sm font-black text-dark-text">{product.style_number}</span>
                                              <span className="mt-0.5 block truncate text-[10px] text-dark-text3">{product.vendor || "Master Products"}</span>
                                            </span>
                                            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${isOpen ? "border-indigo-500/50 bg-indigo-500/20 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3"}`}>
                                              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                            </span>
                                          </button>
                                          {isOpen && (
                                            <div className="border-t border-dark-border bg-dark-bg px-3 py-3">
                                              <LazyPane label="variant tracker tab"><VariantTrackerTab
                                                sourceKey={`${auth.user?.id}:${product.style_number}:${product.vendor || ""}`}
                                                canSync={canFeature("sync_variants")}
                                                canOpenImage={canFeature("image")}
                                                product={product}
                                                onRefresh={() => { loadOverview(); fetchProducts({ preserveScroll: true }); }}
                                              /></LazyPane>
                                            </div>
                                          )}
                                        </div>
                                      );
                                    });
                                  })()}
                                </div>
                              )
                            ) : bulkPushMode === "comparison" ? (
                              selectedBulkProducts.length === 0 ? (
                                <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                              ) : selectedBulkProducts.length === 1 ? (
                                <LazyPane label="product comparison tab"><ProductComparisonTab product={selectedBulkProducts[0]} /></LazyPane>
                              ) : (
                                <div className="space-y-2">
                                  {selectedBulkProducts.map((product) => {
                                    const isOpen = activeBulkStyleNumber === product.style_number;
                                    return <div key={product.style_number} className={`overflow-hidden rounded-lg border ${isOpen ? "border-indigo-400/80 bg-dark-bg2" : "border-dark-border bg-dark-bg3"}`}>
                                      <button type="button" onClick={() => selectBulkActiveStyle(isOpen ? "" : product.style_number)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-dark-bg2/80">
                                        <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-dark-text">{product.style_number}</span><span className="block truncate text-[10px] text-dark-text3">{product.vendor || "Master Products"}</span></span>
                                        {isOpen ? <ChevronDown size={14} className="text-dark-text3" /> : <ChevronRight size={14} className="text-dark-text3" />}
                                      </button>
                                      {isOpen && <div className="border-t border-dark-border bg-dark-bg px-3 py-3"><LazyPane label="product comparison tab"><ProductComparisonTab product={product} /></LazyPane></div>}
                                    </div>;
                                  })}
                                </div>
                              )
                            ) : bulkPushMode === "work" ? (
                              <div className="min-h-[220px] h-[60vh]">
                                <LazyPane label="work order kanban"><WorkOrderKanban
                                  key={`kanban-${canFeature("work_actions")}`}
                                  workOrders={selectedBulkWorkOrders}
                                  isAdmin={canFeature("work_actions")}
                                  onSelectWorkOrder={(id: number) => {
                                    selectProductWorkOrder(id, "bulk");
                                  }}
                                  onStatusChange={(id: number, status: string) => handleBulkWorkOrderStatusChange(id, status)}
                                  onPriorityChange={handleBulkWorkOrderPriorityChange}
                                  onUpdated={() => loadBulkWorkOrders()}
                                /></LazyPane>
                              </div>
                            ) : bulkPushMode === "access" ? (
                              <div className="p-2">
                                <LazyPane label="products access tab"><ProductsAccessTab /></LazyPane>
                              </div>
                            ) : bulkPushMode === "taskTracker" ? (
                              <div className="p-2">
                                {selectedBulkProducts.length === 0 ? (
                                  <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                                ) : (
                                  <LazyPane label="bulk style task tracker"><BulkStyleTaskTracker
                                    canEdit={canFeature("work_actions")}
                                    key={`tracker-${canFeature("work_actions")}`}
                                    selectedProducts={selectedBulkProducts}
                                    onSelectWorkOrder={(id: number) => selectProductWorkOrder(id, "bulk")}
                                    version={workOrdersVersion}
                                    onUpdated={() => {
                                      if (isCurrentWorkOrderSource() && workOrderScope.canTrack && workOrderScope.bulkOpen && bulkPushMode === "taskTracker") setWorkOrdersVersion(prev => prev + 1);
                                    }}
                                  /></LazyPane>
                                )}
                              </div>
                            ) : bulkPushMode === "internalTags" ? (
                              selectedBulkProducts.length === 0 ? (
                                <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                              ) : (
                                <div className="space-y-2">
                                  <div className="rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-3">
                                    <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">Tag Name</div>
                                    <div className="relative max-w-xl">
                                      <input
                                        value={bulkInternalTagDraft}
                                        onChange={e => setBulkInternalTagDraft(e.target.value)}
                                        onKeyDown={e => {
                                          if (e.key === "Enter") {
                                            e.preventDefault();
                                            if (bulkInternalTagSuggestionIndex >= 0 && bulkInternalTagSuggestionIndex < bulkInternalTagSuggestions.length) {
                                              handleSelectBulkInternalTagSuggestion(bulkInternalTagSuggestions[bulkInternalTagSuggestionIndex]);
                                            } else {
                                              handleTriggerBulkInternalTagAction("add");
                                            }
                                          } else if (e.key === "ArrowDown") {
                                            e.preventDefault();
                                            setBulkInternalTagSuggestionIndex(prev => Math.min(bulkInternalTagSuggestions.length - 1, prev + 1));
                                          } else if (e.key === "ArrowUp") {
                                            e.preventDefault();
                                            setBulkInternalTagSuggestionIndex(prev => Math.max(0, prev - 1));
                                          } else if (e.key === "Escape") {
                                            setBulkInternalTagSuggestionIndex(-1);
                                          }
                                        }}
                                        placeholder="Enter tag name..."
                                        className="input-field h-9 w-full text-xs"
                                      />
                                      {bulkInternalTagSuggestions.length > 0 && (
                                        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-40 overflow-y-auto rounded-md border border-dark-border bg-dark-bg3 p-1 shadow-2xl">
                                          {bulkInternalTagSuggestions.map((suggestion, idx) => (
                                            <div
                                              key={suggestion}
                                              onMouseDown={e => { e.preventDefault(); handleSelectBulkInternalTagSuggestion(suggestion); }}
                                              className={`cursor-pointer rounded px-2 py-1 text-[10px] text-dark-text transition-colors hover:bg-indigo-600 hover:text-white ${idx === bulkInternalTagSuggestionIndex ? "bg-indigo-600 text-white" : ""}`}
                                            >
                                              {suggestion}
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                    {canEditCurrentBulkMode && (
                                      <div className="mt-3 flex items-center gap-2">
                                        <button type="button" onClick={() => handleTriggerBulkInternalTagAction("add")} disabled={bulkPushing || !bulkInternalTagDraft.trim()} className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40">Add Tag</button>
                                        <button type="button" onClick={() => handleTriggerBulkInternalTagAction("remove")} disabled={bulkPushing || !bulkInternalTagDraft.trim()} className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs font-bold text-red-300 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40">Remove Tag</button>
                                      </div>
                                    )}
                                  </div>
                                  {selectedBulkProducts.map(product => (
                                    <div key={product.style_number} className="grid grid-cols-[auto_auto_minmax(220px,360px)_minmax(0,1fr)] items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                                      <button type="button" disabled={!canEditCurrentBulkMode} onClick={() => toggleBulkStyle(product)} title="Remove from bulk push" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-red-500/40 bg-red-500/10 text-red-300 transition-colors hover:bg-red-500/20 hover:text-red-200 disabled:opacity-40 disabled:cursor-not-allowed"><X size={14} /></button>
                                      {product.first_image_url ? <img src={product.first_image_url} alt={product.style_number} className="h-12 w-9 shrink-0 rounded object-cover" /> : <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dark-border bg-dark-bg2"><Package size={12} className="text-dark-text3" /></div>}
                                      <div className="min-w-0">
                                        <div className="flex min-w-0 items-center gap-1.5">
                                          <div className="truncate text-xs font-bold text-indigo-300">{product.style_number}</div>
                                          <button type="button" disabled={!canFeature("work_actions")} onClick={() => openAssignTaskForProduct(product)} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 transition-colors hover:bg-emerald-500/20 hover:text-emerald-200" title={`Assign task for style ${product.style_number}`}><ClipboardList size={12} /></button>
                                        </div>
                                        <div className="mt-0.5 truncate text-[10px] text-dark-text3">{product.vendor || "-"}</div>
                                      </div>
                                      <div className="min-w-0 rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-2 shadow-inner shadow-black/20">
                                        <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">Internal Tags</div>
                                        <ProductSelect
                                          value=""
                                          onChange={e => { if (e.target.value) setBulkInternalTagDraft(e.target.value); }}
                                          className="input-field h-9 w-full border-indigo-500/30 bg-dark-bg2 text-xs text-dark-text focus:border-indigo-400"
                                          title="Select an internal tag to use as Tag Name"
                                        >
                                          <option value="">Use top value{bulkInternalTagDraft ? `: ${bulkInternalTagDraft}` : ""}</option>
                                          {(product.internal_tags || []).map(tag => <option key={`current-${tag}`} value={tag}>Current: {tag}</option>)}
                                          {allInternalTags.filter(tag => !(product.internal_tags || []).some(current => tagKey(current) === tagKey(tag))).map(tag => <option key={tag} value={tag}>{tag}</option>)}
                                        </ProductSelect>
                                        <div className="mt-2 flex flex-wrap gap-1">
                                          {(product.internal_tags || []).length ? (product.internal_tags || []).map(tag => <span key={tag} className="rounded-md border border-cyan-500/25 bg-cyan-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-200">{tag}</span>) : <span className="text-[10px] italic text-dark-text3">No internal tags</span>}
                                        </div>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )
                            ) : bulkPushMode === "sheetNote" ? (
                              <div className="flex h-full min-h-0 flex-col gap-3">
                                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                                  <div className="min-w-0">
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Sheet Note</div>
                                    <div className="truncate text-xs text-dark-text2">{sheetNote?.sheet_name || "Google Sheet"}</div>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <button type="button" onClick={() => setSheetNoteAutoSync(value => !value)} className={`inline-flex h-8 items-center gap-1 rounded-md border px-2 text-[11px] font-bold ${sheetNoteAutoSync ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}>
                                      <span className={`h-1.5 w-1.5 rounded-full ${sheetNoteAutoSync ? "bg-emerald-300" : "bg-dark-text3"}`} /> Auto-Sync: {sheetNoteAutoSync ? "On" : "Off"}
                                    </button>
                                    {sheetNote?.google_sheet_url && (
                                      <a href={sheetNote.google_sheet_url} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[11px] font-bold text-dark-text2 hover:border-indigo-400/50 hover:text-indigo-200">
                                        <ExternalLink size={13} /> Open
                                      </a>
                                    )}
                                    <button aria-busy={Boolean(sheetNoteLoading)} type="button" onClick={loadSheetNote} disabled={sheetNoteLoading} className="inline-flex h-8 items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[11px] font-bold text-dark-text2 hover:border-indigo-400/50 hover:text-indigo-200 disabled:opacity-50">
                                      <RefreshCw size={13} /> {(sheetNoteLoading) ? "Refreshing…" : "Refresh"}
                                    </button>
                                  </div>
                                </div>
                                {sheetNoteError && <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">{sheetNoteError}</div>}
                                {<PageLoadingBoundary loading={Boolean(sheetNoteLoading && !sheetNote)} skeleton={<PageSkeleton name="Sheet Note" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={4} rowHeight={52} columns={["Row", "", ""].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "33.33%" }))} /></PageSkeleton>}>{(sheetNoteLoading && !sheetNote) ? null : (sheetNote ? (
                                  <div className="flex min-h-0 flex-1 flex-col overflow-auto rounded-lg border border-indigo-500/30 bg-dark-bg3 custom-scrollbar">
                                    <table className="min-w-full table-fixed border-collapse text-xs">
                                      <thead className="sticky top-0 z-10 bg-dark-bg2">
                                        <tr>
                                          <th className="w-20 border-b border-r border-indigo-500/25 px-2 py-2.5 text-left text-[10px] font-semibold uppercase tracking-widest text-dark-text3">Row</th>
                                          {sheetNote.headers.map((header, colIndex) => (
                                            <th key={colIndex} className="w-[240px] border-b border-r border-indigo-500/25 px-2 py-2.5 text-left align-middle">
                                              <div className="flex items-center gap-2">
                                                <input defaultValue={header} disabled={!canEditCurrentBulkMode} onBlur={event => renameSheetNoteHeader(colIndex, event.target.value)} className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[11px] font-bold uppercase tracking-widest text-dark-text3 outline-none transition-colors focus:text-indigo-100 disabled:opacity-60" />
                                                <button type="button" onClick={() => deleteSheetNoteColumn(colIndex)} disabled={!canEditCurrentBulkMode || sheetNote.headers.length <= 1 || !!sheetNoteSaving} title="Delete column" className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-red-500/30 bg-red-500/10 text-red-300 opacity-70 hover:bg-red-500/20 hover:opacity-100 disabled:opacity-30"><X size={11} /></button>
                                              </div>
                                            </th>
                                          ))}
                                          <th className="w-16 border-b border-indigo-500/25 px-2 py-2.5 text-center"><button type="button" onClick={openSheetNoteColumnModal} disabled={!canEditCurrentBulkMode || !!sheetNoteSaving} title="Add column" className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/70 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"><Plus size={16} /></button></th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {sheetNote.rows.length === 0 ? (<tr><td colSpan={sheetNote.headers.length + 2} className="px-4 py-8 text-center text-xs text-dark-text3">No rows yet.</td></tr>) : sheetNote.rows.map(row => (
                                          <tr key={row.sheet_row} className="border-b border-indigo-500/20 hover:bg-dark-bg3/50 h-10">
                                            <td className="border-r border-indigo-500/20 bg-dark-bg/35 px-2 py-2 align-middle text-xs font-bold text-dark-text3">{row.sheet_row}</td>
                                            {sheetNote.headers.map((_, colIndex) => {
                                              const key = `${row.sheet_row}:${colIndex}`; return (
                                                <td key={colIndex} className="w-[240px] border-r border-indigo-500/20 px-2 py-2 align-middle">
                                                  <textarea value={row.values[colIndex] || ""} disabled={!canEditCurrentBulkMode} onChange={event => setSheetNoteCellLocal(row.sheet_row, colIndex, event.target.value)} onBlur={event => saveSheetNoteCell(row.sheet_row, colIndex, event.target.value)} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") event.currentTarget.blur(); }} className="min-h-[34px] w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-xs font-semibold leading-5 text-dark-text outline-none transition-colors placeholder:text-dark-text3 focus:text-indigo-100 disabled:opacity-60" />
                                                  {sheetNoteSaving === key && <div className="mt-1 text-[9px] font-semibold text-indigo-300">Saving...</div>}
                                                </td>
                                              );
                                            })}
                                            <td className="px-2 py-2 align-middle"><button type="button" onClick={() => deleteSheetNoteRow(row.sheet_row)} disabled={!canEditCurrentBulkMode || !!sheetNoteSaving} title="Delete row" className="flex h-7 w-7 items-center justify-center rounded border border-red-500/30 bg-red-500/10 text-red-300 opacity-70 hover:bg-red-500/20 hover:opacity-100 disabled:opacity-30"><X size={12} /></button></td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                    <div className="sticky bottom-0 flex justify-center border-t border-indigo-500/25 bg-dark-bg2/95 px-3 py-2 backdrop-blur"><button type="button" onClick={addSheetNoteRow} disabled={!canEditCurrentBulkMode || !!sheetNoteSaving} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-indigo-500/60 bg-indigo-500/10 px-3 text-[11px] font-bold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"><Plus size={12} /> Add row</button></div>
                                  </div>
                                ) : (<div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Sheet Note is not loaded.</div>))}</PageLoadingBoundary>}
                              </div>
                            ) : selectedBulkProducts.length === 0 ? (
                              <div className="rounded-lg border border-dark-border bg-dark-bg3 px-4 py-8 text-center text-xs text-dark-text3">Tick styles from the Bulk Edit column first.</div>
                            ) : (
                              <div className="space-y-2">
                                {selectedBulkProducts.map(product => {
                                  const isActive = (bulkPushMode === "tags" || bulkPushMode === "publishChannels") && bulkSelectedStyle === product.style_number;
                                  return (
                                    <div
                                      key={product.style_number}
                                      onClick={() => {
                                        if (bulkPushMode === "tags" || bulkPushMode === "publishChannels") {
                                          setBulkSelectedStyle(product.style_number);
                                        }
                                      }}
                                      className={`grid grid-cols-[auto_auto_minmax(220px,360px)_minmax(0,1fr)] items-center gap-3 rounded-lg border px-3 py-2 transition-all ${bulkPushMode === "tags" || bulkPushMode === "publishChannels" ? "cursor-pointer" : ""
                                        } ${isActive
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
                                            <div className="flex min-w-0 items-center gap-1.5">
                                              <div className="truncate text-xs font-bold text-indigo-300">{product.style_number}</div>
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  openAssignTaskForProduct(product);
                                                }}
                                                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 transition-colors hover:bg-emerald-500/20 hover:text-emerald-200"
                                                title={`Assign task for style ${product.style_number}`}
                                              >
                                                <ClipboardList size={12} />
                                              </button>
                                            </div>
                                            <div className="mt-0.5 truncate text-[10px] text-dark-text3">{product.vendor || "-"}</div>
                                          </div>
                                          {bulkPushMode === "tags" && bulkTagPushTarget === "tags" && (
                                            <div className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-1.5 py-1" onClick={e => e.stopPropagation()}>
                                              <ProductSelect
                                                value={bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection}
                                                disabled={!canEditCurrentBulkMode}
                                                onChange={e => setBulkRowTagStoreSelections(prev => ({ ...prev, [product.style_number]: e.target.value as BulkTagStoreSelection }))}
                                                className="input-field h-7 w-[132px] max-w-full border-indigo-500/30 bg-dark-bg text-[11px] text-dark-text"
                                                title="Store to remove tags from for this style"
                                              >
                                                <option value="all">All stores</option>
                                                {availableShopifyStores(product).map(store => <option key={store} value={store}>{STORE_LABELS[store]}</option>)}
                                              </ProductSelect>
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
                                      <div className="min-w-0 rounded-lg border border-indigo-500/25 bg-dark-bg3 px-3 py-2 shadow-inner shadow-black/20">
                                        <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300">{bulkModeLabel()}</div>
                                        {bulkPushMode === "publishChannels" ? (
                                          <div className="space-y-2 rounded-md border border-emerald-500/35 bg-emerald-50 px-3 py-2 text-xs text-slate-900 shadow-sm">
                                            <div className="font-bold text-emerald-800">Store links: {availableShopifyStoreLabels(product).join(", ") || "none"}</div>
                                            <div className="space-y-1.5">
                                              {availableShopifyStores(product).map(store => {
                                                const selectedIds = new Set(getSelectedPublicationIds(store));
                                                const names = (bulkSalesChannels[store] || [])
                                                  .filter(channel => selectedIds.has(channel.id))
                                                  .map(channel => channel.name);
                                                return (
                                                  <div key={`${product.style_number}-${store}-channels`} className="flex flex-wrap items-center gap-1.5">
                                                    <span className="rounded-md border border-indigo-300 bg-white px-2 py-1 text-[10px] font-black uppercase text-indigo-700">{store.toUpperCase()}</span>
                                                    {names.length ? names.map(name => (
                                                      <span key={`${product.style_number}-${store}-${name}`} className="rounded-md border border-emerald-300 bg-emerald-100 px-2 py-1 text-[10px] font-bold text-emerald-900">
                                                        {name}
                                                      </span>
                                                    )) : (
                                                      <span className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-500">No channels</span>
                                                    )}
                                                  </div>
                                                );
                                              })}
                                            </div>
                                          </div>
                                        ) : bulkPushMode === "price" ? (
                                          <div className={`grid grid-cols-1 gap-2.5 ${isFerzanAdmin ? "sm:grid-cols-3" : "sm:grid-cols-2"}`} onClick={e => e.stopPropagation()}>
                                            <PriceInputWithModifiers
                                              value={bulkRowPriceDrafts[product.style_number]?.retail || ""}
                                              disabled={!canEditCurrentBulkMode}
                                              onChange={val => setBulkRowPriceDrafts(prev => ({
                                                ...prev,
                                                [product.style_number]: { ...prev[product.style_number], retail: val }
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
                                                [product.style_number]: { ...prev[product.style_number], wholesale: val }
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

                                            {isFerzanAdmin && (
                                              <PriceInputWithModifiers
                                                value={costValueForStyle(product.style_number)}
                                                disabled={!canEditCurrentBulkMode}
                                                onChange={val => updateRowCost(product, val)}
                                                placeholder={bulkPriceDraft.cost ? `Top cost: ${bulkPriceDraft.cost}` : "Cost override"}
                                                heightClass="h-8"
                                                theme="amber"
                                                pctMod={costPctMod}
                                                setPctMod={setCostPctMod}
                                                addMod={costAddMod}
                                                setAddMod={setCostAddMod}
                                                onApplyPct={() => adjustRowCost(product, "pct")}
                                                onApplyAdd={() => adjustRowCost(product, "add")}
                                              />
                                            )}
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
                                        ) : bulkPushMode === "tags" && bulkTagPushTarget === "tags" && bulkRowRemoveAllTags[product.style_number] ? (
                                          <div className="max-w-full overflow-hidden rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">
                                            Remove every current tag from {(bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection) === "all" ? "All connected stores" : STORE_LABELS[bulkRowTagStoreSelections[product.style_number] || bulkTagStoreSelection]}.
                                          </div>
                                        ) : (
                                          <>
                                            <div className={!canEditCurrentBulkMode ? "pointer-events-none" : ""} onClick={e => e.stopPropagation()}>
                                              <ProductSelect
                                                value={bulkRowValues[product.style_number] === "__custom__" ? "__custom__" : (bulkRowValues[product.style_number] || "")}
                                                onChange={e => {
                                                  const value = e.target.value;
                                                  setBulkRowValues(prev => ({ ...prev, [product.style_number]: value }));
                                                  if (bulkSelectedStyle === product.style_number && value !== "__custom__") {
                                                    setBulkPushValue(value || getBulkStyleTopValue(product));
                                                  }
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
                                                {bulkPushMode !== "status" && bulkPushMode !== "tags" && <option value="__custom__">+ Custom add</option>}
                                                {bulkPushMode === "tags" && <option value="__custom__">+ Custom add</option>}
                                                {bulkRowValues[product.style_number] && bulkRowValues[product.style_number] !== "__custom__" && !bulkPushOptions.includes(bulkRowValues[product.style_number]) && (
                                                  <option value={bulkRowValues[product.style_number]}>Custom: {bulkRowValues[product.style_number]}</option>
                                                )}
                                                {bulkPushOptions.map(option => <option key={option} value={option}>{option}</option>)}
                                              </ProductSelect>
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
                                                  placeholder={bulkPushMode === "tags" && bulkTagPushTarget === "tags" ? "Custom tag" : "Custom Google Label"}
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
                                          bulkTagPushTarget === "googleLabel" ? (
                                            <div className="mt-2">
                                              {(() => {
                                                const preview = bulkGoogleLabelPreviewForProduct(product);
                                                return (preview.add.length > 0 || preview.remove.length > 0) ? (
                                                  <div className="mb-2 space-y-1.5 rounded-md border border-dark-border bg-dark-bg2/70 px-2 py-2">
                                                    {preview.add.length > 0 && (
                                                      <div className="flex flex-wrap items-center gap-1">
                                                        <span className="text-[9px] font-black uppercase tracking-wide text-emerald-600">Will add</span>
                                                        {preview.add.map(label => (
                                                          <span key={`google-add-${product.style_number}-${label}`} className="rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">{label}</span>
                                                        ))}
                                                      </div>
                                                    )}
                                                    {preview.remove.length > 0 && (
                                                      <div className="flex flex-wrap items-center gap-1">
                                                        <span className="text-[9px] font-black uppercase tracking-wide text-red-600">Will remove</span>
                                                        {preview.remove.map(label => (
                                                          <span key={`google-remove-${product.style_number}-${label}`} className="rounded-md border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-700">{label}</span>
                                                        ))}
                                                      </div>
                                                    )}
                                                  </div>
                                                ) : null;
                                              })()}
                                              <div className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-dark-text3">Google Label</div>
                                              <div className="flex max-w-full flex-nowrap gap-1 overflow-x-auto overflow-y-hidden pb-1 pr-1 scrollbar-thin scrollbar-thumb-emerald-500/40 scrollbar-track-dark-bg2">
                                                {getRowCustomLabelDraft(product, bulkGoogleLabelKey) ? (
                                                  <span className="shrink-0 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold leading-5 text-emerald-800">
                                                    {getRowCustomLabelDraft(product, bulkGoogleLabelKey)}
                                                  </span>
                                                ) : (
                                                  <span className="shrink-0 rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] italic leading-5 text-dark-text3">No Google Label</span>
                                                )}
                                              </div>
                                            </div>
                                          ) : (
                                            <div className="mt-2">
                                              {(() => {
                                                const preview = bulkTagPreviewForProduct(product);
                                                return (preview.add.length > 0 || preview.remove.length > 0) ? (
                                                  <div className="mb-2 space-y-1.5 rounded-md border border-dark-border bg-dark-bg2/70 px-2 py-2">
                                                    {preview.add.length > 0 && (
                                                      <div className="flex flex-wrap items-center gap-1">
                                                        <span className="text-[9px] font-black uppercase tracking-wide text-emerald-400">Will add</span>
                                                        {preview.add.map(tag => (
                                                          <span key={`add-${product.style_number}-${tag}`} className="rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">{tag}</span>
                                                        ))}
                                                      </div>
                                                    )}
                                                    {preview.remove.length > 0 && (
                                                      <div className="flex flex-wrap items-center gap-1">
                                                        <span className="text-[9px] font-black uppercase tracking-wide text-red-400">Will remove</span>
                                                        {preview.removeAll ? (
                                                          <span className="rounded-md border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[10px] font-bold text-red-200">All current tags</span>
                                                        ) : preview.remove.map(tag => (
                                                          <span key={`remove-${product.style_number}-${tag}`} className="rounded-md border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-200">{tag}</span>
                                                        ))}
                                                      </div>
                                                    )}
                                                  </div>
                                                ) : (
                                                  <div className="mb-2 rounded-md border border-dark-border bg-dark-bg2/60 px-2 py-1.5 text-[10px] font-semibold text-dark-text3">No tag changes queued for this style</div>
                                                );
                                              })()}
                                              <div className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-dark-text3">Current Tags</div>
                                              <div className="flex max-w-full flex-nowrap gap-1 overflow-x-auto overflow-y-hidden pb-1 pr-1 scrollbar-thin scrollbar-thumb-indigo-500/40 scrollbar-track-dark-bg2">
                                                {parseTagList(product.current_target_tags).length ? parseTagList(product.current_target_tags).map(tag => (
                                                  <span key={tag} className="shrink-0 rounded-md border border-indigo-500/25 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold leading-5 text-indigo-100">
                                                    {tag}
                                                  </span>
                                                )) : (
                                                  <span className="shrink-0 rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 text-[10px] italic leading-5 text-dark-text3">No tags</span>
                                                )}
                                              </div>
                                            </div>
                                          )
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
                        </div>

                        {/* Work panel on the right */}
                        {canViewSheetNote && sheetNoteColumnModalOpen && (
                          <div className="tdo-dialog-scrim fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm" onClick={() => !sheetNoteSaving && setSheetNoteColumnModalOpen(false)}>
                            <form className="w-full max-w-md rounded-2xl border border-indigo-500/30 bg-dark-bg2 p-5 shadow-2xl shadow-black/50" onClick={event => event.stopPropagation()} onSubmit={event => { event.preventDefault(); if (!sheetNoteSaving) addSheetNoteColumn(); }}>
                              <div className="mb-4 flex items-start justify-between gap-4">
                                <div>
                                  <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">Sheet Note</div>
                                  <h3 className="mt-1 text-base font-black text-dark-text">Add Column</h3>
                                </div>
                                <button type="button" onClick={() => setSheetNoteColumnModalOpen(false)} disabled={!!sheetNoteSaving} className="rounded-md p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-40"><X size={16} /></button>
                              </div>
                              <label className="block text-[11px] font-bold uppercase tracking-wider text-dark-text3">Column name</label>
                              <input autoFocus value={sheetNoteColumnDraft} onChange={event => setSheetNoteColumnDraft(event.target.value)} onKeyDown={event => { if (event.key === "Escape") setSheetNoteColumnModalOpen(false); }} className="input-field mt-2 h-10 w-full border-indigo-500/40 bg-dark-bg text-sm font-semibold text-dark-text" />
                              <div className="mt-5 flex justify-end gap-2">
                                <button type="button" onClick={() => setSheetNoteColumnModalOpen(false)} disabled={!!sheetNoteSaving} className="rounded-lg border border-dark-border bg-dark-bg px-4 py-2 text-xs font-bold text-dark-text2 hover:text-dark-text disabled:opacity-40">Cancel</button>
                                <button type="submit" disabled={!!sheetNoteSaving} className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-40">{sheetNoteSaving === "col:add" ? "Adding..." : "Add Column"}</button>
                              </div>
                            </form>
                          </div>
                        )}
                        {showBulkWorkPanel && canFeature("work") && (
                          <div className="w-[400px] shrink-0 flex flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
                            <LazyPane label="work order panel"><WorkOrderPanel
                              canEdit={canFeature("work_actions")}
                              key={`work-${canFeature("work_actions")}`}
                              itemId={bulkSelectedStyle}
                              itemType="product"
                              initialDescription={bulkSelectedProduct ? buildProductTaskDescription(bulkSelectedProduct) : ""}
                              titlePrefix="Product Task: "
                              bulkStyles={selectedBulkProducts.map(p => p.style_number)}
                              onStyleChange={(style) => {
                                if (!isCurrentWorkOrderSource() || !workOrderScope.canView || !workOrderScope.bulkOpen || !showBulkWorkPanel) return;
                                setBulkSelectedStyle(style);
                                setBulkAnalyticsStyle(style);
                              }}
                              version={workOrdersVersion}
                              onUpdated={() => {
                                if (!isCurrentWorkOrderSource() || !workOrderScope.canView || !workOrderScope.bulkOpen || !showBulkWorkPanel) return;
                                loadBulkWorkOrders();
                                setWorkOrdersVersion(prev => prev + 1);
                              }}
                              onClose={() => setShowBulkWorkPanel(false)}
                            /></LazyPane>
                          </div>
                        )}
                      </div>
                    </div>
                  </>,
                  document.body,
                );
              })()}
              {selectedWorkOrderId && (canFeature("work") || canFeature("task_tracker")) && (
                <LazyPane label="work order detail"><WorkOrderDetail
                  canEdit={canFeature("work_actions")}
                  key={`detail-${canFeature("work_actions")}`}
                  workOrderId={selectedWorkOrderId}
                  isAdmin={auth.user?.role === "admin"}
                  onClose={() => setSelectedWorkOrderId(null)}
                  onUpdated={() => {
                    if (!isCurrentWorkOrderSource() || !selectedWorkOrderId || !(workOrderScope.canView || workOrderScope.canTrack)) return;
                    loadBulkWorkOrders();
                    loadSingleEditWorkOrders();
                    setWorkOrdersVersion(prev => prev + 1);
                  }}
                /></LazyPane>
              )}
              {clearSelectedGoogleLabelKey && (
                <>
                  <div
                    className="tdo-dialog-scrim fixed inset-0 z-[90] bg-slate-950/25 backdrop-blur-md"
                    onClick={() => setClearSelectedGoogleLabelKey(null)}
                  />
                  <div className="fixed inset-0 z-[100] flex items-center justify-center p-6" role="dialog" aria-modal="true" aria-labelledby="clear-google-labels-title">
                    <div className="w-full max-w-md rounded-xl border border-red-500/30 bg-dark-bg2 p-5 shadow-2xl" onClick={event => event.stopPropagation()}>
                      <div className="flex items-start gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-red-500/15 text-red-300"><Trash2 size={17} /></div>
                        <div className="min-w-0">
                          <h3 id="clear-google-labels-title" className="text-sm font-bold text-dark-text">Remove {GOOGLE_LABEL_TABLE_FIELDS.find(field => field.key === clearSelectedGoogleLabelKey)?.field.replace("google_shopping_label_", "Google Label ")}?</h3>
                          <p className="mt-1 text-xs leading-relaxed text-dark-text3">
                            This will clear only this Google Label field from {selectedBulkProducts.length} selected style{selectedBulkProducts.length === 1 ? "" : "s"} in every connected Shopify store.
                          </p>
                        </div>
                      </div>
                      <div className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                        This action pushes the removal to Shopify immediately and cannot be undone here.
                      </div>
                      <div className="mt-5 flex justify-end gap-2">
                        <button type="button" onClick={() => setClearSelectedGoogleLabelKey(null)} disabled={clearingSelectedGoogleLabels} className="btn-secondary disabled:cursor-not-allowed disabled:opacity-50">Cancel</button>
                        <button type="button" onClick={() => void clearGoogleLabelFromSelectedStyles(clearSelectedGoogleLabelKey)} disabled={clearingSelectedGoogleLabels || selectedBulkProducts.length === 0} className="inline-flex items-center gap-2 rounded-md bg-red-600 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50">
                          <Trash2 size={13} /> {clearingSelectedGoogleLabels ? "Removing..." : "Remove label"}
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}
              {showSavedCustomLabelQueue && auth.canSubEditPushViewGoogleLabel("products") && canFeature("all") && (
                <>
                  <div className="tdo-dialog-scrim fixed inset-0 z-[1000] bg-black/60" onClick={() => !customLabelPushing && setShowSavedCustomLabelQueue(false)} />
                  <div className="fixed inset-0 z-[1001] flex items-center justify-center p-6" onClick={() => !customLabelPushing && setShowSavedCustomLabelQueue(false)}>
                    <div className="w-full max-w-2xl rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
                      <div className="shrink-0 flex items-center justify-between gap-4 border-b border-dark-border px-5 py-4">
                        <div>
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Push Google Label</div>
                          <div className="mt-1 text-sm font-bold text-dark-text">{savedCustomLabelItems.length} label update{savedCustomLabelItems.length === 1 ? "" : "s"} ready</div>
                          {(() => {
                            const storeOptions = STORES.filter(store =>
                              savedCustomLabelItems.some(item => availableShopifyStores(item.product).includes(store))
                            );
                            const allSelected = storeOptions.length > 0 && storeOptions.every(store => customLabelPushStores[store]);
                            return (
                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                <span className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Push to</span>
                                <button
                                  type="button"
                                  disabled={customLabelPushing || storeOptions.length === 0}
                                  onClick={() => setCustomLabelPushStores(Object.fromEntries(storeOptions.map(store => [store, !allSelected])))}
                                  className={`h-8 rounded-md border px-2.5 text-[11px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${allSelected ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-100" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text"}`}
                                >
                                  All stores
                                </button>
                                {storeOptions.map(store => (
                                  <button
                                    key={store}
                                    type="button"
                                    disabled={customLabelPushing}
                                    onClick={() => setCustomLabelPushStores(prev => ({ ...prev, [store]: !prev[store] }))}
                                    className={`h-8 rounded-md border px-2.5 text-[11px] font-bold uppercase transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${customLabelPushStores[store] ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-100" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text"}`}
                                  >
                                    {STORE_LABELS[store]}
                                  </button>
                                ))}
                                {storeOptions.length === 0 && (
                                  <span className="text-[11px] text-dark-text3">No connected stores</span>
                                )}
                              </div>
                            );
                          })()}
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
                            No saved Google Label updates yet.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {savedCustomLabelItems.map(item => (
                              <div key={`${item.product.style_number}-${item.key || "custom_label_0"}`} className="flex items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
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
                                  <div className="text-[9px] font-semibold uppercase text-dark-text3">{(item.key || bulkGoogleLabelKey).replace("custom_label_", "google_shopping_label_")}</div>
                                  <div className="truncate text-xs font-bold text-dark-text" title={item.label || "Cleared"}>{item.label || "(cleared)"}</div>
                                </div>
                                <button
                                  onClick={() => removeSavedCustomLabel(item.product.style_number, (item.key || "custom_label_0") as GoogleLabelKey)}
                                  disabled={pushingCustomLabelStyle !== null}
                                  className="shrink-0 rounded-md border border-red-500/30 bg-red-500/10 p-1.5 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                                  title="Remove saved Google Label"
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
                          disabled={savedCustomLabelItems.length === 0 || pushingCustomLabelStyle !== null || !STORES.some(store => customLabelPushStores[store])}
                          className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-40"
                        >
                          {customLabelPushing ? "Pushing..." : "Push Google Label"}
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}
              {tagStorePrompt && createPortal(
                <div
                  className="tdo-dialog-scrim tag-store-prompt fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-6"
                  onMouseDown={event => event.stopPropagation()}
                  onClick={() => closeTagStorePrompt(null)}
                >
                  <div
                    className="w-full max-w-md rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl"
                    onClick={event => event.stopPropagation()}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="tag-store-prompt-title"
                  >
                    <div className="border-b border-dark-border px-5 py-4">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Select store</div>
                      <div id="tag-store-prompt-title" className="mt-1 text-sm font-bold text-dark-text">{tagStorePrompt.title}</div>
                      <div className="mt-1 text-[11px] text-dark-text3">Choose the Shopify store to push these tags to. You can pick more than one.</div>
                    </div>
                    <div className="space-y-2 px-5 py-4">
                      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2.5">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={tagStorePrompt.stores.every(store => tagStorePrompt.selected[store.key])}
                            onChange={() => {
                              const allOn = tagStorePrompt.stores.every(store => tagStorePrompt.selected[store.key]);
                              setTagStorePrompt(current => current ? {
                                ...current,
                                selected: Object.fromEntries(current.stores.map(store => [store.key, !allOn])),
                              } : current);
                            }}
                            className="h-4 w-4 accent-indigo-500"
                          />
                          <span className="text-xs font-bold text-indigo-100">All connected stores</span>
                        </span>
                      </label>
                      {tagStorePrompt.stores.map(store => (
                        <label key={store.key} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5">
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={Boolean(tagStorePrompt.selected[store.key])}
                              onChange={() => setTagStorePrompt(current => current ? {
                                ...current,
                                selected: { ...current.selected, [store.key]: !current.selected[store.key] },
                              } : current)}
                              className="h-4 w-4 accent-indigo-500"
                            />
                            <span className="text-xs font-bold text-dark-text">{store.label}</span>
                          </span>
                          <span className="text-[10px] font-semibold text-dark-text3">
                            {store.styleCount === store.totalStyles ? "Connected" : `${store.styleCount} of ${store.totalStyles} styles`}
                          </span>
                        </label>
                      ))}
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-dark-border px-5 py-4">
                      <button
                        type="button"
                        onClick={() => closeTagStorePrompt(null)}
                        className="rounded-md border border-dark-border bg-dark-bg3 px-3 py-2 text-xs font-semibold text-dark-text2 hover:text-dark-text"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!tagStorePrompt.stores.some(store => tagStorePrompt.selected[store.key])}
                        onClick={() => closeTagStorePrompt(tagStorePrompt.stores.filter(store => tagStorePrompt.selected[store.key]).map(store => store.key))}
                        className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Push to selected
                      </button>
                    </div>
                  </div>
                </div>,
                document.body,
              )}
              {showSavedTagQueue && auth.canSubEditPushViewTags("products") && canFeature("all") && (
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
                graphStyle && canFeature("all") && auth.canSubEditGraphs("products") && createPortal(
                  <>
                    {/* Portaled above the z-120 header/toolbar rows and sticky table header, like Push History. */}
                    <div className="tdo-dialog-scrim fixed inset-0 z-[140] bg-slate-950/55 backdrop-blur-[2px]" onClick={() => setGraphStyle(null)} />
                    <div className="product-style-popup fixed inset-0 z-[141] flex items-center justify-center p-4 sm:p-8" onClick={() => setGraphStyle(null)} role="dialog" aria-modal="true">
                      <div className="bg-dark-bg2 border border-dark-border rounded-2xl shadow-2xl w-full max-w-2xl p-5" onClick={e => e.stopPropagation()}>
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
                          <LazyPane label="product chart"><ProductMetricChart graphType={graphType} graphData={graphData} /></LazyPane>
                        ) : (
                          <div className="h-[120px] flex items-center justify-center text-dark-text3 text-xs">No data</div>
                        ))}</PageLoadingBoundary>}
                      </div>
                    </div>
                  </>,
                  document.body
                )
              }
              {
                tab === "connection" && <ProductConnections bulkTags={bulkTagReadEvidence} onRefreshTags={() => setBulkTagSourceRefresh(value => value + 1)} />
              }

              {
                tab === "ai-audit" && (
                  <LazyPane label="dead stock"><DeadStockPanel auth={auth} /></LazyPane>
                )
              }

              {/* ------- Product Drawer ------- */}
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
                                      const faireVal = formatExpectedFairePrice(num);
                                      setPlannedPrices(prev => ({
                                        ...prev,
                                        wdo: val,
                                        kos: val,
                                        im: val,
                                        faire: faireVal,
                                        faire_im: faireVal,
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
                                  <div className="text-[9px] text-dark-text3">+15% of wholesale</div>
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

              {/* Premium Toast Notification */}
              {toast && (
                <div
                  onMouseEnter={() => {
                    if (toastTimeoutRef.current) {
                      clearTimeout(toastTimeoutRef.current);
                    }
                  }}
                  onMouseLeave={() => {
                    if (toastTimeoutRef.current) {
                      clearTimeout(toastTimeoutRef.current);
                    }
                    const isDetailed = toast.message.includes("\n") || toast.type === "error" || toast.type === "warning";
                    const duration = isDetailed ? 15000 : 5000;
                    toastTimeoutRef.current = setTimeout(() => {
                      setToast(null);
                    }, duration);
                  }}
                  className="fixed top-6 left-1/2 -translate-x-1/2 z-[9999] max-w-md w-full animate-in slide-in-from-top duration-300"
                >
                  <div className="rounded-xl border border-indigo-500/20 bg-dark-bg2/95 backdrop-blur-xl p-4 shadow-2xl shadow-black/60 ring-1 ring-white/10">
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
                      <div className="flex-1 space-y-1 min-w-0">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-dark-text1">
                          {toast.title || (toast.type === "success" ? "Success" : toast.type === "error" ? "Error" : "Notification")}
                        </h4>
                        <div className="text-[11px] leading-relaxed text-dark-text2 whitespace-pre-line break-words max-h-60 overflow-y-auto pr-1">
                          {toast.message}
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
                          setToast(null);
                        }}
                        className="rounded-lg p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text1 transition-colors"
                        title="Close notification"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </PageLoadingBoundary>
    </PC.Provider>
    </ProductPinsContext.Provider>
  );
}
