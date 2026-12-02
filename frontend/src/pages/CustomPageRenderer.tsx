import { HeaderNameEditor } from "../components/table/HeaderNameEditor";
import { useHeaderNames } from "../hooks/useHeaderNames";
import { Modal } from "../components/panel/Modal";
import { FiltersColumnsDropdown } from "../components/custom-pages/Filters";
import { OrdersToolbarContext } from "../components/orders/OrdersToolbar";
import { displayPageTitle } from "../lib/customPageSections";
import ColorableTable from "../components/table/ColorableTable";
import { columnColorOptions, colorValueKey, patchColumnColors, resolveColumnColors, type ColumnColors, type ColumnColorPatch } from "../lib/columnColors";
import { PageOverlay } from "../components/ui/PageOverlay";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatTemplateDate } from "../lib/dates";
import { createPortal } from "react-dom";
import { AlertCircle, Building2, ChevronDown, ChevronLeft, Database, Download, ExternalLink, FileText, Globe2, Layers, LayoutGrid, List, Mail, MapPin, Phone, Plus, RefreshCw, Save, Search, Sheet, Shield, Tags, Trash2, Upload, UserRound, X } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { ConfigurableDataTable as CustomDataTable } from "../components/data-workspace/ConfigurableDataTable";
import { ConfigurableInfoCards, type RowModalInfoLayoutController, type RowModalInfoCardSize, type RowModalInfoCardPosition } from "../components/data-workspace/ConfigurableRowModal";
import { CustomPageRecordModal } from "../components/custom-pages/CustomPageRecordModal";
import { commerceRecordTitle } from "../components/custom-pages/recordDisplayTitle";
import { useOrderSourceTabs } from "../components/orders/useOrderSourceTabs";
import { DataWorkspaceConnections as CustomPageConnections } from "../components/data-workspace/DataWorkspaceConnections";
import { DashboardCustomizationModal } from "../components/dashboard-customization/DashboardCustomizationModal";
import { CustomPageKpiGrid } from "../components/custom-pages/CustomPageKpiGrid";
import { mergeDashboardCustomization, type ColumnColorRule, type DashboardCustomization, type DashboardCustomizationDefinition, type RowModalTabCustomization } from "../features/dashboardCustomization";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { CollectionSkeleton } from "./skeletons/OperationsSkeletons";

import { CustomDropdown } from "../components/ui/CustomDropdown";
import { ProductTablePagination } from "../components/ProductTableChrome";
import { ProductTaggingPanel } from "../components/products/ProductTaggingPanel";
import ProductStyleOverview, { type ProductOverviewMode } from "../components/products/ProductStyleOverview";
import { CompactValueBadge, type InferredColumnType } from "../components/custom-pages/CustomDataTable";
import type { Product } from "../types";
import { api } from "../lib/api";
import { SELECTABLE_CUSTOM_PAGE_TEMPLATES, getCustomPageTemplateCapabilities, resolveCustomPagePresentation, templateHidesColumn, type CustomPageTemplateType } from "../lib/customPageTemplates";
import { ConfirmDialog } from "../components/customer-master/ConfirmDialog";

import { orderCollectionColumns } from "../components/custom-pages/collectionColumnOrder";
import { compareCells } from "../components/custom-pages/cellSort";
import { EmojiLibraryPicker } from "../components/custom-pages/EmojiLibraryPicker";
import { DraggableColorPicker } from "../components/custom-pages/DraggableColorPicker";
import type { ChartSpec } from "../components/custom-pages/KlaviyoTemplateCharts";
import { AdaptiveExpandedRow, AdaptiveRecordCardGrid } from "../components/custom-pages/AdaptiveTemplateRecords";
import { OrderSourceActionDialog } from "../components/custom-pages/order-management/OrderSourceActionDialog";
import { ORDER_REFRESH_INTERVAL_MS, WORK_STATUSES, orderManagementApi, type OrderDashboard, type OrderQueue, type OrderRecord, type WorkStatus } from "../components/custom-pages/order-management/orderManagementApi";
import { OosStyleDetails } from "../components/custom-pages/OosStyleDetails";
import { OosTableSummary, type OosSummary } from "../components/custom-pages/OosTableSummary";
import { ReadOnlyRowInfoCards } from "../components/custom-pages/ReadOnlyRowInfoCards";
import { OOS_BADGE, OOS_COLUMN_LABELS, OOS_COLUMN_WIDTHS, renderOosTemplateCell } from "../components/custom-pages/oosTemplateCell";
import { calendarDateFilters, CUSTOM_TEMPLATE_DATE_WINDOWS, Filters, PinnedColumnsDropdown, useTableColumnPins } from "../components/custom-pages/Filters";
import { ShippingTemplateView } from "../components/custom-pages/ShippingTemplateView";
import { InventoryUpdateTemplateTable, InventoryUpdateTemplateSummary, type InventoryTemplateSummary } from "../components/custom-pages/inventory-update/InventoryUpdateTemplateTable";
import { InventoryUpdateTemplateView } from "../components/custom-pages/inventory-update/InventoryUpdateTemplateView";
import { InventoryWorkspace } from "../components/inventory/InventoryWorkspace";
import { SmartTemplateSummary } from "../components/custom-pages/SmartTemplateSummary";
import { CustomPageBuilderModal } from "../components/custom-pages/CustomPageBuilderModal";
import { adaptiveChartSpecs, smartTemplateProfile, type SmartTemplateProfile } from "../lib/customPagePresentationDefaults";
import { BUILT_IN_CUSTOM_PAGE_DATA_SOURCES } from "../lib/customPageDataSources";
import type { useAuth } from "../hooks/useAuth";
import { buildCustomPageNavigationTabs } from "../lib/customPageNavigation";
import { formatMoney } from "../components/ads/meta/metaKpis";
import { AdsTemplateOverview, useAdsTemplateHierarchy } from "../components/ads/AdsTemplateOverview";


const ConnectedReachoutsTab = React.lazy(() => import("../components/customer-master/ConnectedCustomerTabs").then(module => ({ default: module.ConnectedReachoutsTab })));
const ConnectedCollectionAnalyticsTab = React.lazy(() => import("../components/customer-master/ConnectedCustomerTabs").then(module => ({ default: module.ConnectedCollectionAnalyticsTab })));
const KlaviyoTemplateCharts = React.lazy(() => import("../components/custom-pages/KlaviyoTemplateCharts").then(module => ({ default: module.KlaviyoTemplateCharts })));
const ProductsAccessTab = React.lazy(() => import("../components/admin/ProductsAccessTab"));
const EMPTY_CHART_SPECS: ChartSpec[] = [];
const WorkfolioCustomTemplatePage = React.lazy(() => import("./WorkfolioCustomTemplatePage"));
const ListingCustomTemplatePage = React.lazy(() => import("./ListingCustomTemplatePage"));

const customerTabFallback = <div className="grid min-h-[320px] place-items-center rounded-md border border-dark-border bg-dark-bg2 text-xs font-semibold text-dark-text3">Loading tab…</div>;

type CustomPageData = {
  id: string;
  title: string;
  template_type: CustomPageTemplateType;
  data_source_id: string;
  source_type: "sheet" | "database";
  sheet_url: string;
  tab_name: string;
  sources: Array<{ id: string; sheet_url: string; tab_name: string; label: string }>;
  database_config: { columns: Array<{ name: string; type: "text" | "number" | "date" | "url" | "boolean"; ui_type?: CustomColumnType; options?: string[]; required: boolean; filterable: boolean }>; default_filters: Record<string, string> } | null;
  filter_config: { columns: string[]; default_filters: Record<string, string> };
  active_source_id: string | null;
  headers: string[];
  columns: Array<{ name: string; type: InferredColumnType; confidence: number; sample_count: number; unique_count: number }>;
  column_types: Record<string, InferredColumnType>;
  column_metadata?: Record<string, { name: string; type: InferredColumnType; ui_type?: CustomColumnType; options?: string[]; source_key?: string }>;
  rows: Array<Record<string, string>>;
  filter_options: Record<string, string[]>;
  source_total_rows: number;
  total_rows: number;
  page: number;
  limit: number;
  total_pages: number;
  tools_config: { search: boolean; filter: boolean; table: boolean; columns: boolean; sorting: boolean; pagination: boolean };
  reach_out_users: Array<{ id: number; name: string }>;
  analytics_window: 7 | 14 | 30 | 60 | 90 | 365 | null;
  date_filter_column: string | null;
  updated_at: string | null;
  warning?: string | null;
  last_successful_refresh?: string | null;
  sync_history?: OrderDashboard["sync_history"];
  initial_sync_pending?: boolean;
  order_lookup_pending?: boolean;
  read_only_source?: boolean;
  source_notice?: string;
  queue_counts?: Record<string, { pending: number; completed: number; total: number }>;
  inventory_summary?: InventoryTemplateSummary | null;
  oos_summary?: OosSummary | null;
  oos_status_counts?: { all: number; out_of_stock: number; low_stock: number; back_in_stock: number } | null;
};

type CustomPageShell = Pick<CustomPageData, "title" | "template_type" | "data_source_id" | "source_type" | "headers" | "date_filter_column" | "updated_at"> & {
  tabs: Array<{ id: string; label: string }>;
  show_analytics: boolean;
};

function readCustomPageShell(pageId?: string): CustomPageShell | null {
  if (!pageId) return null;
  try { return JSON.parse(sessionStorage.getItem(`custom-page:${pageId}:shell`) || "null") as CustomPageShell | null; }
  catch { return null; }
}

type DetailSection = "overview" | "contact" | "web" | "other";
type CustomColumnType = "dropdown" | "text" | "number" | "boolean" | "emoji" | "color" | "date" | "url";
const CUSTOM_COLUMN_TYPE_OPTIONS = [
  { value: "dropdown", label: "Dropdown" },
  { value: "text", label: "Text / long notes" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "Checkbox (✓)" },
  { value: "emoji", label: "Emoji" },
  { value: "color", label: "Color" },
  { value: "url", label: "URL" },
  { value: "date", label: "Date" },
];

function CustomPageAddColumnModal({
  canEdit,
  onCreated,
  onClose,
  targetControls,
}: {
  canEdit: boolean;
  onCreated: (name: string, type: CustomColumnType, options: string[], initialValue: string) => Promise<void>;
  onClose: () => void;
  targetControls?: React.ReactNode;
}) {
  const [label, setLabel] = useState("");
  const [type, setType] = useState<CustomColumnType>("dropdown");
  const [optionText, setOptionText] = useState("");
  const [initialValue, setInitialValue] = useState("");
  const [emojiLibraryOpen, setEmojiLibraryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dropdownOptions = Array.from(new Set(optionText.split(/[,\n]/).map(value => value.trim()).filter(Boolean))).slice(0, 100);

  const resetForm = () => {
    setLabel(""); setType("dropdown"); setOptionText(""); setInitialValue(""); setEmojiLibraryOpen(false); setError("");
  };

  const closeDialog = () => {
    if (busy) return;
    setError("");
    onClose();
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) closeDialog();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy]);

  const create = async () => {
    if (!canEdit || busy || !label.trim()) return;
    const values = type === "dropdown" ? dropdownOptions : [];
    const defaultValue = type === "dropdown" && !values.includes(initialValue) ? "" : initialValue;
    setBusy(true); setError("");
    try {
      await onCreated(label.trim(), type, values, defaultValue);
      resetForm();
      onClose();
    } catch (reason: any) {
      setError(reason?.message || "Could not create column.");
    } finally { setBusy(false); }
  };

  return createPortal(
    <div className="fixed inset-0 z-[140] flex items-center justify-center p-4 sm:p-6" role="dialog" aria-modal="true" aria-label="Add custom column">
      <div className="tdo-dialog-scrim fixed inset-0 bg-slate-900/40 backdrop-blur-md transition-opacity" onMouseDown={closeDialog} />
      <div
        className="relative z-10 flex w-full max-w-lg flex-col max-h-[min(760px,calc(100vh-48px))] rounded-2xl border border-slate-200/80 bg-white/95 shadow-2xl shadow-slate-950/30 backdrop-blur-xl dark:border-dark-border dark:bg-dark-bg2/95 dark:shadow-black/60"
        onMouseDown={event => event.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-dark-border px-5 py-4">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Table Customization</div>
            <h2 className="mt-0.5 text-xs font-bold text-dark-text">Add Custom Column</h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={closeDialog}
            className="rounded-lg p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-40"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Form Body with Smooth Scrolling */}
        <form
          id="add-custom-column-form"
          aria-label="Add custom page column"
          onSubmit={event => { event.preventDefault(); void create(); }}
          className="flex-1 overflow-y-auto p-5 space-y-4"
        >
          {targetControls}
          <label className="block text-xs font-semibold text-dark-text2">
            Column name
            <input
              autoFocus
              required
              maxLength={100}
              value={label}
              disabled={busy}
              onChange={event => setLabel(event.target.value)}
              placeholder="e.g. Ready or Notes"
              className="input-field mt-1.5 h-9 w-full"
            />
          </label>

          <div>
            <span className="block text-xs font-semibold text-dark-text2">Type</span>
            <CustomDropdown
              value={type}
              disabled={busy}
              onChange={value => { setType(value as CustomColumnType); setInitialValue(""); setEmojiLibraryOpen(false); }}
              options={CUSTOM_COLUMN_TYPE_OPTIONS}
              className="mt-1.5 w-full [&>div:first-child]:h-10 [&>div:first-child]:rounded-md [&>div:first-child]:px-3 [&>div:first-child]:text-xs"
            />
          </div>

          {type === "dropdown" && (
            <div className="space-y-3 rounded-xl border border-dark-border bg-dark-bg p-3">
              <label className="block text-xs font-semibold text-dark-text2">
                Dropdown values
                <textarea
                  value={optionText}
                  disabled={busy}
                  maxLength={20000}
                  onChange={event => setOptionText(event.target.value)}
                  placeholder={"Open, In review, Complete\nor enter one value per line"}
                  className="input-field mt-1.5 min-h-24 w-full resize-y py-2 text-xs"
                />
              </label>
              {!!dropdownOptions.length && (
                <div>
                  <span className="block text-xs font-semibold text-dark-text2">Apply to all existing rows</span>
                  <CustomDropdown
                    value={initialValue}
                    disabled={busy}
                    onChange={setInitialValue}
                    options={[{ value: "", label: "Leave cells empty" }, ...dropdownOptions.map(value => ({ value, label: value }))]}
                    className="mt-1.5 w-full [&>div:first-child]:h-10 [&>div:first-child]:rounded-md [&>div:first-child]:px-3 [&>div:first-child]:text-xs"
                  />
                </div>
              )}
              {(optionText || initialValue) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => { setOptionText(""); setInitialValue(""); }}
                  className="h-8 w-full rounded-md border border-dark-border text-[10px] font-bold text-dark-text3 hover:bg-dark-bg3 disabled:opacity-40"
                >
                  Reset values
                </button>
              )}
            </div>
          )}

          {type === "text" && (
            <div className="space-y-2 rounded-xl border border-dark-border bg-dark-bg p-3">
              <label className="block text-xs font-semibold text-dark-text2">
                Apply to all existing rows
                <textarea
                  value={initialValue}
                  disabled={busy}
                  maxLength={10000}
                  onChange={event => setInitialValue(event.target.value)}
                  placeholder="Optional initial note"
                  className="input-field mt-1.5 min-h-20 w-full resize-y py-2 text-xs"
                />
              </label>
              {initialValue && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setInitialValue("")}
                  className="h-8 w-full rounded-md border border-dark-border text-[10px] font-bold text-dark-text3 hover:bg-dark-bg3"
                >
                  Reset value
                </button>
              )}
            </div>
          )}

          {type === "boolean" && (
            <div className="space-y-2 rounded-xl border border-dark-border bg-dark-bg p-3">
              <span className="block text-xs font-semibold text-dark-text2">Apply to all existing rows</span>
              <div className="grid grid-cols-3 gap-2">
                {[["", "Leave empty"], ["true", "Checked"], ["false", "Unchecked"]].map(([value, text]) => (
                  <button
                    key={text}
                    type="button"
                    disabled={busy}
                    onClick={() => setInitialValue(value)}
                    className={`h-9 rounded-md border text-xs font-bold transition-colors ${initialValue === value ? "border-indigo-500 bg-indigo-500/15 text-indigo-300" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:bg-dark-bg3"}`}
                  >
                    {text}
                  </button>
                ))}
              </div>
              {initialValue && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setInitialValue("")}
                  className="h-8 w-full rounded-md border border-dark-border text-[10px] font-bold text-dark-text3 hover:bg-dark-bg3"
                >
                  Reset value
                </button>
              )}
            </div>
          )}

          {type === "url" && (
            <div className="space-y-2 rounded-xl border border-dark-border bg-dark-bg p-3">
              <label className="block text-xs font-semibold text-dark-text2">
                Apply to all existing rows
                <input
                  type="url"
                  value={initialValue}
                  disabled={busy}
                  maxLength={2000}
                  onChange={event => setInitialValue(event.target.value)}
                  placeholder="https://example.com"
                  className="input-field mt-1.5 h-10 w-full"
                />
              </label>
              {initialValue && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setInitialValue("")}
                  className="h-8 w-full rounded-md border border-dark-border text-[10px] font-bold text-dark-text3 hover:bg-dark-bg3"
                >
                  Reset value
                </button>
              )}
            </div>
          )}

          {type === "date" && (
            <div className="space-y-2 rounded-xl border border-dark-border bg-dark-bg p-3">
              <label className="block text-xs font-semibold text-dark-text2">
                Apply to all existing rows
                <input
                  type="date"
                  value={initialValue}
                  disabled={busy}
                  onChange={event => setInitialValue(event.target.value)}
                  className="input-field mt-1.5 h-10 w-full"
                />
              </label>
              {initialValue && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setInitialValue("")}
                  className="h-8 w-full rounded-md border border-dark-border text-[10px] font-bold text-dark-text3 hover:bg-dark-bg3"
                >
                  Reset value
                </button>
              )}
            </div>
          )}

          {type === "emoji" && (
            <div className="space-y-3 rounded-xl border border-dark-border bg-dark-bg p-3">
              <span className="block text-xs font-semibold text-dark-text2">Emoji Selection</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEmojiLibraryOpen(value => !value)}
                  className="input-field flex h-10 flex-1 items-center justify-between px-3 text-left text-xs"
                >
                  <span>
                    {initialValue ? (
                      <>
                        <span className="mr-2 text-xs">{initialValue}</span>
                        Apply {initialValue} to whole column
                      </>
                    ) : (
                      "Choose emoji for whole column"
                    )}
                  </span>
                  <ChevronDown size={14} className={`transition-transform duration-200 ${emojiLibraryOpen ? "rotate-180" : ""}`} />
                </button>
                {initialValue && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { setInitialValue(""); setEmojiLibraryOpen(false); }}
                    className="h-10 rounded-md border border-dark-border px-3 text-xs font-bold text-dark-text3 hover:bg-dark-bg3 disabled:opacity-40"
                  >
                    Reset
                  </button>
                )}
              </div>
              {emojiLibraryOpen && (
                <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-2 shadow-inner">
                  <EmojiLibraryPicker
                    height={240}
                    onSelect={emoji => {
                      setInitialValue(emoji);
                      setEmojiLibraryOpen(false);
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {type === "color" && (
            <div className="space-y-2 rounded-xl border border-dark-border bg-dark-bg p-3">
              <span className="block text-xs font-semibold text-dark-text2">Apply to all existing rows</span>
              <label className="flex cursor-pointer items-center gap-3 rounded-md border border-dark-border bg-dark-bg2 px-3 py-2">
                <input
                  type="color"
                  value={/^#[0-9a-f]{6}$/i.test(initialValue) ? initialValue : "#6366F1"}
                  disabled={busy}
                  onChange={event => setInitialValue(event.target.value.toUpperCase())}
                  className="h-8 w-11 cursor-pointer rounded border-0 bg-transparent p-0"
                  aria-label="Choose default color"
                />
                <span className="text-xs font-semibold tabular-nums text-dark-text2">{initialValue || "Choose a default color"}</span>
              </label>
              {initialValue && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setInitialValue("")}
                  className="h-8 w-full rounded-md border border-dark-border text-[10px] font-bold text-dark-text3 hover:bg-dark-bg3"
                >
                  Reset value
                </button>
              )}
            </div>
          )}

          {error && <p role="alert" className="text-xs font-medium text-rose-400">{error}</p>}
        </form>

        {/* Modal Footer */}
        <div className="flex shrink-0 items-center justify-end gap-3 border-t border-dark-border px-5 py-4">
          <button
            type="button"
            disabled={busy}
            onClick={closeDialog}
            className="btn-secondary"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="add-custom-column-form"
            disabled={busy || !label.trim()}
            className="btn-primary"
          >
            {busy ? "Creating…" : "Create column"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

const detailSectionForHeader = (header: string): DetailSection => {
  const key = header.toLowerCase();
  if (/email|phone|address|contact/.test(key) && !/url/.test(key)) return "contact";
  if (/url|website|instagram|facebook|linkedin|tiktok|pinterest|youtube|twitter|\bx\b/.test(key)) return "web";
  if (/store|customer|company|business name|country|status|research|name/.test(key)) return "overview";
  return "other";
};

const DetailFieldIcon = ({ header }: { header: string }) => {
  const key = header.toLowerCase();
  const Icon = /email/.test(key) ? Mail : /phone/.test(key) ? Phone : /address|country/.test(key) ? MapPin : /url|website|instagram|facebook|linkedin|tiktok|pinterest|youtube|twitter/.test(key) ? Globe2 : /customer|name/.test(key) ? UserRound : /company|store|business/.test(key) ? Building2 : FileText;
  return <Icon size={13} />;
};

const DEFAULT_TOOLS = { search: true, filter: true, table: true, columns: true, sorting: true, pagination: true };
const localDateValue = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};
const quickDateRange = (days: number) => {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - Math.max(0, days - 1));
  return { start: localDateValue(start), end: localDateValue(end) };
};
const formatUpdatedAt = (value: string | null | undefined) => {
  if (!value) return "";
  const normalized = /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};
const replaceColumnReference = (value: unknown, oldName: string, newName: string): unknown => {
  if (typeof value === "string") return value === oldName ? newName : value;
  if (Array.isArray(value)) return value.map(item => replaceColumnReference(item, oldName, newName));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key === oldName ? newName : key, replaceColumnReference(item, oldName, newName)]));
};
const PRODUCT_STORE_OPTIONS = [
  { value: "all", label: "All stores" }, { value: "tdo", label: "TDO" },
  { value: "wdo", label: "WDO" }, { value: "kos", label: "KOS" },
  { value: "im", label: "IM" }, { value: "faire", label: "Faire" },
  { value: "faire_im", label: "Faire IM" },
];
const OOS_STATUS_TABS = [
  { id: "all", label: "All", status: "", count: "all" },
  { id: "out_of_stock", label: "Out of stock", status: "Out of stock", count: "out_of_stock" },
  { id: "low_stock", label: "Low stock", status: "Low stock", count: "low_stock" },
  { id: "back_in_stock", label: "Back in stock", status: "Back in stock", count: "back_in_stock" },
] as const;
const OOS_STATUS_BY_TAB = Object.fromEntries(OOS_STATUS_TABS.map(tab => [tab.id, tab.status])) as Record<string, string>;
const OOS_TAB_BY_STATUS = Object.fromEntries(OOS_STATUS_TABS.map(tab => [tab.status.toLocaleLowerCase(), tab.id])) as Record<string, string>;
const CUSTOM_PAGE_PROVIDER_SYNC_EVENT = "custom-page:provider-sync-complete";

// Browser storage is only a convenience cache. The workspace saved by the API
// remains authoritative, so a full/disabled localStorage must never interrupt
// a column mutation after the backend has already completed it.
function persistLocalPreference(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    try { localStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
  }
}

function normalizeColumnOrder(preferred: string[], headers: string[]) {
  const allowed = new Set(headers);
  const seen = new Set<string>();
  return [...preferred, ...headers].filter(header => {
    if (!allowed.has(header) || seen.has(header)) return false;
    seen.add(header);
    return true;
  });
}

type SyncGroup = "shopify" | "ga4" | "sheet" | "other";
type ProviderConnection = { id: string; name: string; kind: "sheet" | "api" | "webhook"; enabled: boolean; config: Record<string, any> };

type CustomPageWorkspace = {
  tabs_by_source: Record<string, RowModalTabCustomization[]>;
  color_rules_by_source: Record<string, Record<string, ColumnColorRule[]>>;
  modal_fields_by_source: Record<string, string[]>;
  modal_field_sizes_by_source: Record<string, Record<string, RowModalInfoCardSize>>;
  modal_field_positions_by_source?: Record<string, Record<string, RowModalInfoCardPosition>>;
  modal_kpis_by_source: Record<string, string[]>;
  product_tabs?: Array<{ id: string; label: string; columns: string[] }>;
  reach_out_user_ids: number[];
  column_order_by_tab?: Record<string, string[]>;
  dropdown_options_by_column?: Record<string, string[]>;
  dashboard?: Partial<DashboardCustomization>;
  charts?: ChartSpec[];
  sop_view_by_tab?: Record<string, "table" | "cards">;
  column_overrides?: Record<string, ColumnColors>;
  tab_order?: string[];
  kpi_cards?: { enabled: boolean; columns: string[] };
};

const ORDER_PAGE_CACHE_VERSION = 3;
const normalizeOrderWorkStatus = (value: string): string => value.trim().replace(/\s+/g, " ");

type OrderPageDataCache = {
  version: number;
  data: CustomPageData;
};

type OrderPageWorkspaceCache = {
  version: number;
  workspace: CustomPageWorkspace;
};

const emptyCustomPageWorkspace = (): CustomPageWorkspace => ({
  tabs_by_source: {},
  color_rules_by_source: {},
  modal_fields_by_source: {},
  modal_field_sizes_by_source: {},
  modal_field_positions_by_source: {},
  modal_kpis_by_source: {},
  reach_out_user_ids: [],
  column_overrides: {},
  kpi_cards: { enabled: false, columns: [] },
});

function customPageCacheUserScope(explicitUserId?: number | string | null): string {
  if (explicitUserId !== undefined && explicitUserId !== null && String(explicitUserId)) return String(explicitUserId);
  try {
    const stored = JSON.parse(localStorage.getItem("tdo_user") || "null") as { id?: number | string } | null;
    return stored?.id !== undefined && stored?.id !== null ? String(stored.id) : "";
  } catch {
    return "";
  }
}

function orderPageCacheKey(pageId: string, userScope: string, kind: "data" | "workspace"): string {
  return `custom-page:${encodeURIComponent(userScope)}:${pageId}:order-${kind}:v${ORDER_PAGE_CACHE_VERSION}`;
}

function readInitialCustomPageTab(pageId?: string, connectionOnly = false): string {
  if (connectionOnly) return "connection";
  try {
    return new URLSearchParams(window.location.search).get("source_id")
      || (pageId && sessionStorage.getItem(`custom-page:${pageId}:active-tab`))
      || "all";
  } catch {
    return "all";
  }
}

function readOrderPageDataCache(pageId: string | undefined, userScope: string, activeTab: string): CustomPageData | null {
  if (!pageId || !userScope) return null;
  try {
    const cached = JSON.parse(sessionStorage.getItem(orderPageCacheKey(pageId, userScope, "data")) || "null") as OrderPageDataCache | null;
    const value = cached?.version === ORDER_PAGE_CACHE_VERSION ? cached.data : null;
    if (!value || value.id !== pageId || (value.data_source_id !== "order" && value.template_type !== "order")) return null;
    if (!Array.isArray(value.headers) || !Array.isArray(value.rows) || !Array.isArray(value.sources)) return null;
    const expectedSourceId = ["all", "connection", "sync"].includes(activeTab) ? null : activeTab;
    return (value.active_source_id || null) === expectedSourceId ? value : null;
  } catch {
    return null;
  }
}

function writeOrderPageDataCache(pageId: string | undefined, userScope: string, value: CustomPageData): void {
  if (!pageId || !userScope || (value.data_source_id !== "order" && value.template_type !== "order")) return;
  try {
    sessionStorage.setItem(orderPageCacheKey(pageId, userScope, "data"), JSON.stringify({ version: ORDER_PAGE_CACHE_VERSION, data: value } satisfies OrderPageDataCache));
  } catch { /* A full or unavailable browser cache must not affect the live page. */ }
}

function readOrderPageWorkspaceCache(pageId: string | undefined, userScope: string): CustomPageWorkspace | null {
  if (!pageId || !userScope) return null;
  try {
    const cached = JSON.parse(sessionStorage.getItem(orderPageCacheKey(pageId, userScope, "workspace")) || "null") as OrderPageWorkspaceCache | null;
    return cached?.version === ORDER_PAGE_CACHE_VERSION && cached.workspace ? cached.workspace : null;
  } catch {
    return null;
  }
}

function writeOrderPageWorkspaceCache(pageId: string | undefined, userScope: string, workspace: CustomPageWorkspace): void {
  if (!pageId || !userScope) return;
  try {
    sessionStorage.setItem(orderPageCacheKey(pageId, userScope, "workspace"), JSON.stringify({ version: ORDER_PAGE_CACHE_VERSION, workspace } satisfies OrderPageWorkspaceCache));
  } catch { /* A full or unavailable browser cache must not affect the live page. */ }
}

function clearOrderPageCache(pageId: string | undefined, userScope: string): void {
  if (!pageId || !userScope) return;
  try {
    sessionStorage.removeItem(orderPageCacheKey(pageId, userScope, "data"));
    sessionStorage.removeItem(orderPageCacheKey(pageId, userScope, "workspace"));
  } catch { /* Browser storage is optional. */ }
}

type CollectionPresetColumn = { name: string; type: "text" | "number" | "date" | "url" | "boolean"; required: boolean; filterable: boolean };
type ProductTab = { id: string; label: string; columns: string[] };

const ADS_TEMPLATE_TABS: ProductTab[] = [
  { id: "overview", label: "Ads", columns: ["Campaign", "Status", "Spend", "Purchase Amt", "Purchases", "ROAS", "CPA", "CTR"] },
  { id: "conversions", label: "Conversions", columns: ["Source System", "Source", "Paid Rows", "Spend", "Purchases", "Orders", "Purchase Value", "ROAS", "CPA"] },
  { id: "order-tracking", label: "Order Tracking", columns: ["Order", "1st Visit Page", "Last Visit Page", "Order Value", "No. of Items", "Conversion Window"] },
];

const normalizeAdsTabs = (tabs: ProductTab[] | undefined): ProductTab[] => {
  const current = tabs || [];
  const isLegacy = !current.some(tab => tab.id === "conversions" || tab.id === "order-tracking");
  if (isLegacy) return ADS_TEMPLATE_TABS.map(tab => ({ ...tab, columns: [...tab.columns] }));
  return ADS_TEMPLATE_TABS.map(required => {
    const saved = current.find(tab => tab.id === required.id);
    if (!saved) return { ...required, columns: [...required.columns] };
    const columns = saved.columns.map(column => column === "Level" ? "Type" : column);
    if (required.id === "overview") {
      for (const column of ["Campaign"]) {
        if (!columns.includes(column)) columns.push(column);
      }
    }
    return { ...saved, label: required.label, columns: Array.from(new Set(columns)) };
  });
};

const normalizeProductTabs = (tabs: ProductTab[] | undefined): ProductTab[] => {
  const genericColumn = (column: string) => {
    if (/^GA4 Views (?:30d|60d|90d|12m)$/.test(column)) return "Views";
    if (/^Sold (?:30d|60d|90d|12m)$/.test(column)) return "Sold";
    if (/^Retail Sold (?:30d|60d|90d|12m)$/.test(column)) return "Retail Sold";
    if (/^Returned (?:30d|60d|90d|12m)$/.test(column)) return "Return No";
    if (/^Return Rate (?:30d|60d|90d|12m)$/.test(column)) return "Return";
    if (/^Best Color (?:30d|60d|90d|12m)$/.test(column)) return "Best Color";
    if (/^Best Size (?:30d|60d|90d|12m)$/.test(column)) return "Best Size";
    return column;
  };
  const clean = (tabs || []).map(tab => ({ ...tab, columns: Array.from(new Set((tab.columns || []).map(genericColumn))) }));
  const legacyIds = new Set(["catalog", "performance", "seo_reviews", "gmc"]);
  if (clean.length && clean.every(tab => legacyIds.has(tab.id))) {
    return [{ id: "overview", label: "Overview", columns: Array.from(new Set(clean.flatMap(tab => tab.columns))) }];
  }
  const overview = clean.find(tab => tab.id === "overview");
  const remaining = clean.filter(tab => tab.id !== "overview");
  return [{ ...(overview || { id: "overview", columns: [] }), label: "Overview" }, ...remaining];
};

const normalizeSopTabs = (tabs: ProductTab[] | undefined): ProductTab[] => {
  const outerPageTabs = new Set(["overview", "new-overview", "connection-sheet"]);
  return (tabs || [])
    .filter(tab => !outerPageTabs.has(tab.id))
    .map(tab => ({ ...tab, columns: Array.from(new Set(tab.columns || [])) }));
};

const normalizeManagedTabs = (templateType: string | undefined, tabs: ProductTab[] | undefined): ProductTab[] => (
  templateType === "ads" ? normalizeAdsTabs(tabs)
    : templateType === "sop" ? normalizeSopTabs(tabs)
      : normalizeProductTabs(tabs)
);

function ProductTabsModal({ tabs, columns, sharedKey, saving, onClose, onSave }: {
  tabs: ProductTab[];
  columns: string[];
  sharedKey?: string;
  saving: boolean;
  onClose: () => void;
  onSave: (tabs: Array<{ id: string; label: string; columns: string[] }>) => Promise<void>;
}) {
  const [drafts, setDrafts] = useState(() => normalizeProductTabs(tabs));
  const [error, setError] = useState("");
  const [columnSearch, setColumnSearch] = useState("");
  const selectableColumns = columns
    .filter(column => (!sharedKey || column !== sharedKey) && !column.startsWith("_Product "))
    .filter(column => !columnSearch.trim() || column.toLocaleLowerCase().includes(columnSearch.trim().toLocaleLowerCase()))
    .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: "base" }));
  const save = async () => {
    if (!drafts.length || drafts[0].id !== "overview") return setError("The Overview tab is required.");
    if (drafts.some((tab, index) => !tab.label.trim() || (index > 0 && !tab.columns.length))) return setError("Every additional tab needs a name and at least one column.");
    const assigned = drafts.flatMap(tab => tab.columns);
    if (new Set(assigned).size !== assigned.length) return setError("A column can belong to only one tab.");
    setError("");
    await onSave(drafts.map((tab, index) => ({ ...tab, id: index === 0 ? "overview" : tab.id, label: index === 0 ? "Overview" : tab.label.trim() })));
  };
  return <><PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[140] bg-slate-950/70 backdrop-blur-sm" onMouseDown={() => !saving && onClose()} /></PageOverlay><PageOverlay><div className="fixed inset-0 z-[141] grid place-items-center p-6" onMouseDown={() => !saving && onClose()}><div className="flex max-h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onMouseDown={event => event.stopPropagation()}><div className="flex items-center justify-between border-b border-dark-border px-5 py-4"><div><div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-400">Page layout</div><h2 className="mt-1 text-xs font-bold text-dark-text">Manage tabs and columns</h2><p className="mt-1 text-[10px] text-dark-text3">Overview is always first. Create other tabs only when needed. Each selectable column can belong to one tab{sharedKey ? `; ${sharedKey} appears in every tab` : ""}.</p></div><button type="button" onClick={onClose} disabled={saving} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3"><X size={17} /></button></div><div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">{error && <div className="rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-400">{error}</div>}<label className="relative block"><Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input value={columnSearch} onChange={event => setColumnSearch(event.target.value)} placeholder="Search columns" className="input-field h-9 w-full pl-8" aria-label="Search page columns" /></label>{drafts.map((tab, index) => { const assignedElsewhere = new Set(drafts.filter(item => item.id !== tab.id).flatMap(item => item.columns)); return <div key={tab.id} className="rounded-xl border border-dark-border bg-dark-bg p-4"><div className="flex gap-2"><input value={index === 0 ? "Overview" : tab.label} disabled={index === 0} onChange={event => setDrafts(current => current.map(item => item.id === tab.id ? { ...item, label: event.target.value } : item))} className="input-field h-9 flex-1 disabled:cursor-not-allowed disabled:opacity-80" aria-label={`Tab ${index + 1} name`} /><button type="button" disabled={index === 0} onClick={() => setDrafts(current => current.filter(item => item.id !== tab.id))} className="grid h-9 w-9 place-items-center rounded-lg text-dark-text3 hover:bg-red-500/10 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-30" title={index === 0 ? "Overview cannot be removed" : "Remove tab"}><Trash2 size={14} /></button></div><div className="mt-3 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">{sharedKey && <span className="rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2 py-1 text-[9px] font-semibold text-indigo-300">{sharedKey} · always shown</span>}{selectableColumns.map(column => { const selected = tab.columns.includes(column); const unavailable = assignedElsewhere.has(column); return <button key={column} type="button" disabled={unavailable} onClick={() => setDrafts(current => current.map(item => item.id === tab.id ? { ...item, columns: selected ? item.columns.filter(name => name !== column) : [...item.columns, column] } : item))} className={`rounded-md border px-2 py-1 text-[9px] font-semibold ${selected ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300" : unavailable ? "cursor-not-allowed border-dark-border bg-dark-bg2 text-dark-text3 opacity-35" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-emerald-500/40"}`}>{column}</button>; })}{!selectableColumns.length && <span className="px-2 py-1 text-[10px] text-dark-text3">No columns match your search.</span>}</div><div className="mt-2 text-[9px] text-dark-text3">{sharedKey ? `${sharedKey} + ` : ""}{tab.columns.length} selected column{tab.columns.length === 1 ? "" : "s"}</div></div>; })}<button type="button" onClick={() => setDrafts(current => [...current, { id: `tab-${Date.now().toString(36)}`, label: `Tab ${current.length + 1}`, columns: [] }])} className="btn-secondary"><Plus size={12} />Create new tab</button></div><div className="flex justify-end gap-3 border-t border-dark-border px-5 py-4"><button type="button" onClick={onClose} disabled={saving} className="btn-secondary">Cancel</button><button type="button" onClick={() => void save()} disabled={saving} className="btn-primary"><Save size={12} />{saving ? "Saving..." : "Save tabs"}</button></div></div></div></PageOverlay></>;
}

const customizationDefinition = (data: CustomPageData | null): DashboardCustomizationDefinition => ({
  dashboardId: data ? `custom_page_${data.id}` : "custom_page",
  defaultConfig: {
    version: 1,
    general: { display_name: data?.title || "Custom Section", description: "Custom data workspace", default_tab: "all", refresh_seconds: 0 },
    tools: { ...(data?.tools_config || DEFAULT_TOOLS), show_sync: true, show_export: true },
    tools_by_tab: {}, tabs: [], metrics: [], sections: [], tables: {},
    default_filters: { period: "", channel: "", exception: "", search: "" }, filter_columns: [], visible_columns_by_tab: {}, pinned_columns_by_tab: {},
    tab_labels: {}, hidden_tabs: [], display: { variance_warning: 10, variance_danger: 25, empty_value: "—" }, saved_views: [],
    row_modal: { tabs_by_sheet: {}, enabled_by_sheet: {}, column_color_rules_by_sheet: {} },
  },
  savedViewFields: [],
});

function RowDetailValue({ header, value }: { header: string; value: string }) {
  if (!value) return <span className="text-dark-text3">—</span>;
  const isUrl = /^(https?:\/\/|www\.)/i.test(value);
  const href = value.startsWith("www.") ? `https://${value}` : value;
  if (isUrl && (/image|photo|thumbnail|picture/i.test(header) || /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(href))) {
    return <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex"><img src={href} alt="" className="max-h-48 max-w-full rounded-lg border border-dark-border object-contain" /></a>;
  }
  if (isUrl) return <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all text-indigo-400 hover:text-indigo-300 hover:underline">{value}<ExternalLink size={11} className="shrink-0" /></a>;
  return <span className="whitespace-pre-wrap break-words text-dark-text2">{value}</span>;
}

const collectionImageUrl = (value: string) => value.trim().startsWith("www.") ? `https://${value.trim()}` : value.trim();

function CollectionImagePreview({ imageUrl, collectionName, onClose }: { imageUrl: string; collectionName: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const src = collectionImageUrl(imageUrl);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    window.dispatchEvent(new Event("tdo:dialog-open"));
    const handleKeyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", handleKeyboard);
    return () => { window.removeEventListener("keydown", handleKeyboard); window.dispatchEvent(new Event("tdo:dialog-close")); };
  }, []);
  return createPortal(<div className="fixed inset-0 z-[11000] grid place-items-center bg-slate-950/20 p-6 backdrop-blur-md" role="dialog" aria-modal="true" aria-label={`${collectionName} image preview`} onMouseDown={onClose}>
    <div className="relative inline-flex max-h-[82vh] max-w-[86vw] items-center justify-center overflow-hidden rounded-xl bg-white/10 shadow-2xl" onMouseDown={event => event.stopPropagation()}>
      <img src={src} alt={collectionName} draggable={false} onWheel={event => { event.preventDefault(); event.stopPropagation(); setZoom(value => Math.min(4, Math.max(1, value + (event.deltaY < 0 ? 0.2 : -0.2)))); }} style={{ transform: `scale(${zoom})` }} className="block max-h-[82vh] max-w-[86vw] select-none object-contain transition-transform duration-100" />
      <div className="absolute right-2 top-2 flex items-center gap-1.5"><a href={src} target="_blank" rel="noopener noreferrer" onClick={event => event.stopPropagation()} className="grid h-9 w-9 place-items-center rounded-full border border-white bg-white/95 text-slate-900 shadow-lg transition-colors hover:bg-indigo-50 hover:text-indigo-700" title="Open original image" aria-label="Open original image"><ExternalLink size={15} /></a><button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full border border-white bg-white/95 text-slate-900 shadow-lg transition-colors hover:bg-red-50 hover:text-red-600" title="Close image" aria-label="Close image preview"><X size={16} /></button></div>
      <div className="absolute bottom-2 left-1/2 max-w-[70%] -translate-x-1/2 truncate rounded-full border border-white bg-white/95 px-3 py-1 text-[10px] font-semibold text-slate-900 shadow-lg" title={collectionName}>{collectionName}</div>
    </div>
  </div>, document.body);
}

function CollectionImageCell({ imageUrl, collectionName, onOpen, portrait = false }: { imageUrl: string; collectionName: string; onOpen: (imageUrl: string, collectionName: string) => void; portrait?: boolean }) {
  if (!imageUrl.trim()) return <span className="text-dark-text3">—</span>;
  const src = collectionImageUrl(imageUrl);
  return <button type="button" onClick={event => { event.stopPropagation(); onOpen(src, collectionName); }} className={`group/image relative block overflow-hidden rounded-md border border-emerald-500/25 bg-dark-bg3 ${portrait ? "h-[50px] w-[34px] shrink-0" : "mx-auto h-11 w-11"}`} title={`Open ${collectionName} image`} aria-label={`Open ${collectionName} image preview`}>
    <img src={src} alt={collectionName} loading="lazy" className="h-full w-full object-cover transition-transform group-hover/image:scale-105" />
  </button>;
}

function CollectionImageAltCell({ altText, imageUrl, collectionName, onOpen }: { altText: string; imageUrl: string; collectionName: string; onOpen: (imageUrl: string, collectionName: string) => void }) {
  if (!altText.trim()) return <span className="text-dark-text3">No</span>;
  const src = collectionImageUrl(imageUrl);
  return <div className="flex min-h-12 min-w-0 items-center gap-2 py-0.5 text-left" title={altText}>
    {src && <button type="button" onClick={event => { event.stopPropagation(); onOpen(src, collectionName); }} className="block h-8 w-8 shrink-0 overflow-hidden rounded border border-emerald-500/25 bg-dark-bg3" title={`Open ${collectionName} image`} aria-label={`Open ${collectionName} image preview`}>
      <img src={src} alt={altText || collectionName} loading="lazy" className="h-full w-full object-cover" />
    </button>}
    <div className="min-w-0 flex-1">
      <span className="mb-1 inline-flex rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold leading-none text-emerald-300">Yes</span>
      <div className="line-clamp-2 text-xs leading-4 text-dark-text">{altText}</div>
    </div>
  </div>;
}

function formatCollectionSyncedAtUtc(value: string) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const iso = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function renderCollectionTemplateCell(value: string, header: string, row: Record<string, string>, onOpen: (imageUrl: string, collectionName: string) => void) {
  if (header.trim().toLocaleLowerCase() === "image") {
    return <CollectionImageCell imageUrl={value} collectionName={row.Collection || "Collection"} onOpen={onOpen} />;
  }
  if (header.trim().toLocaleLowerCase() === "collection") {
    const fromUrl = (row["Collection URL"] || "").match(/\/collections\/([^/?#]+)/i)?.[1] || "";
    const slug = (row.Handle || fromUrl).trim().toLocaleLowerCase();
    return <div className="min-w-0 py-0.5 text-left">
      <div className="truncate text-xs font-semibold text-dark-text" title={value}>{value || "â€”"}</div>{slug && <div className="mt-0.5 truncate text-xs text-dark-text3" title={slug}>{slug}</div>}
    </div>;
  }
  if (header.trim().toLocaleLowerCase() === "image alt") {
    return <CollectionImageAltCell altText={value} imageUrl={row.Image || ""} collectionName={row.Collection || "Collection image"} onOpen={onOpen} />;
  }
  if (/(?:synced|updated)\s+at$/i.test(header.trim())) {
    const formatted = formatCollectionSyncedAtUtc(value);
    return formatted ? <span className="whitespace-nowrap tabular-nums text-dark-text2" title={value}>{formatted}</span> : <span className="text-dark-text3">—</span>;
  }
  if (/^GA4 (?:Ranking|Rank Change)$/i.test(header.trim()) && value.trim()) {
    return <span className="cursor-pointer font-bold text-indigo-600 underline decoration-indigo-400/40 underline-offset-2 hover:text-indigo-500 dark:text-indigo-300 dark:hover:text-indigo-200" title="Open this collection's analytics">{value}</span>;
  }
  return undefined;
}

function renderProductTemplateCell(value: string, header: string, row: Record<string, string>, onOpenImage: (imageUrl: string, productName: string) => void, centerCells = false) {
  const text = value.trim();
  if (header.trim().toLocaleLowerCase() === "style number") {
    return <div className={`flex min-w-0 items-center gap-2 ${centerCells ? "text-center" : "text-left"}`}>
      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-dark-text" title={text}>{text || "—"}</span>
    </div>;
  }
  if (/^(?:Approval|GMC Approval)$/i.test(header)) {
    const status = text.toLowerCase();
    const label = !status || status === "unknown" ? "No GMC Data" : text;
    const colors = status === "approved"
      ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
      : status === "partial" || status === "pending"
        ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
        : status === "disapproved"
          ? "border-red-500/30 bg-red-500/10 text-red-300"
          : "border-dark-accent bg-dark-accent text-white";
    return <span className={`inline-flex max-w-full items-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${colors}`}><span className="truncate">{label}</span></span>;
  }
  if (/^(?:Retail|Wholesale|Cost)$/i.test(header)) {
    return <span className={`box-border inline-flex h-8 w-[80px] max-w-full items-center justify-center rounded-lg border border-solid border-[rgb(var(--input-border))] bg-[rgb(var(--input))] px-1 text-center text-[11px] font-medium tabular-nums ${text ? "text-dark-text" : "text-dark-text3"}`}>{text || "—"}</span>;
  }
  return undefined;
}

function renderKlaviyoTemplateCell(value: string, header: string, row: Record<string, string>, onOpenImage: (imageUrl: string, messageName: string) => void, resolveImage: (name: string) => string | null) {
  const text = value.trim();
  const normalizedHeader = header.trim().toLocaleLowerCase();
  if (normalizedHeader === "preview") {
    const messageName = row.Message || row["Message Name"] || row.Attribute || "Email preview";
    return <CollectionImageCell imageUrl={text || resolveImage(messageName) || ""} collectionName={messageName} onOpen={onOpenImage} portrait />;
  }
  if (normalizedHeader === "attribute") {
    const messageName = row.Message || row["Message Name"] || text || "Email preview";
    const imageUrl = row.Preview || resolveImage(messageName) || resolveImage(text) || "";
    return <div className="flex min-w-0 items-center gap-2 text-left"><CollectionImageCell imageUrl={imageUrl} collectionName={messageName} onOpen={onOpenImage} portrait /><span className="min-w-0 truncate font-semibold text-dark-text" title={text}>{text || "—"}</span></div>;
  }
  if (normalizedHeader === "message" || normalizedHeader === "message name") {
    return <div className="min-w-0 py-0.5 text-left"><div className="truncate text-xs font-semibold text-dark-text" title={text}>{text || "—"}</div>{row.Subject && <div className="mt-0.5 truncate text-xs text-dark-text3" title={row.Subject}>{row.Subject}</div>}</div>;
  }
  if (normalizedHeader === "type" || normalizedHeader === "status") {
    const positive = /active|sent|flow/i.test(text);
    const warning = /draft|paused|disabled|cancelled/i.test(text);
    return <CompactValueBadge value={text} tone={positive ? "emerald" : warning ? "amber" : "indigo"} />;
  }
  if (/%$/.test(header.trim()) || /^(?:open rate|click rate|unsub)$/i.test(header.trim())) {
    const number = Number(text);
    return <span className="whitespace-nowrap tabular-nums">{Number.isFinite(number) ? `${number.toLocaleString(undefined, { maximumFractionDigits: 2 })}%` : text || "—"}</span>;
  }
  if (/^revenue(?: per delivered)?$/i.test(header.trim())) {
    const number = Number(text);
    return <span className="whitespace-nowrap font-semibold tabular-nums text-emerald-400">{Number.isFinite(number) ? number.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 }) : text || "—"}</span>;
  }
  if (/^(?:sent date|last activity)$/i.test(header.trim())) {
    const formatted = formatCollectionSyncedAtUtc(text);
    return formatted ? <span className="whitespace-nowrap tabular-nums text-dark-text2" title={text}>{formatted}</span> : <span className="text-dark-text3">—</span>;
  }
  return undefined;
}

function renderAuditTemplateCell(value: string, header: string) {
  const text = value.trim();
  if (header.trim().toLocaleLowerCase() === "priority") {
    const priority = text.toLocaleLowerCase();
    const tone = priority.includes("critical") ? "red" : priority.includes("high") ? "amber" : priority.includes("low") ? "emerald" : "indigo";
    return <CompactValueBadge value={text} tone={tone} />;
  }
  if (header.trim().toLocaleLowerCase() === "id") {
    return <span className="whitespace-nowrap font-bold tabular-nums text-indigo-300">{text || "—"}</span>;
  }
  // Audit instructions are prose, not statuses. Returning the text here keeps
  // sentences such as "No unresolved warnings" from the generic status parser.
  return <span className="whitespace-pre-wrap break-words text-dark-text2">{text || "—"}</span>;
}

function renderAdsTemplateCell(value: string, header: string, row: Record<string, string>) {
  const text = String(value ?? "").trim();
  const number = text ? Number(text.replace(/,/g, "")) : NaN;
  if (/^type$/i.test(header)) {
    const tone = /retarget/i.test(value) ? "amber" : /asc/i.test(value) ? "emerald" : "indigo";
    return <CompactValueBadge value={value || "Prospecting (Manual)"} tone={tone} />;
  }
  if (/^status$/i.test(header)) {
    const active = /active|in_process/i.test(value);
    return <span className={`inline-flex rounded-md border px-2 py-1 text-[10px] font-bold ${active ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-amber-500/30 bg-amber-500/10 text-amber-300"}`}>{value || "Unknown"}</span>;
  }
  if (/^(spend|purchase (?:value|amt)|order value|daily budget|lifetime budget|budget remaining|cpa|cpc|cpm)$/i.test(header)) {
    const amount = /^cpa$/i.test(header) && !(Number(row.Purchases) > 0) ? null : number;
    return <span className="whitespace-nowrap font-semibold tabular-nums">{formatMoney(amount, true, row["_Ads Currency"] || null)}</span>;
  }
  if (/^(ctr)$/i.test(header) && Number.isFinite(number)) return <span className="tabular-nums">{number.toLocaleString(undefined, { maximumFractionDigits: 2 })}%</span>;
  if (/^(roas)$/i.test(header) && Number.isFinite(number)) return <span className="font-semibold tabular-nums text-emerald-400">{number.toLocaleString(undefined, { maximumFractionDigits: 2 })}x</span>;
  return undefined;
}

function renderSmartTemplateCell(value: string, header: string, row: Record<string, string>, profile: SmartTemplateProfile, onOpen: (imageUrl: string, recordName: string) => void) {
  const text = value.trim();
  if (header === profile.imageColumn && /^(?:https?:\/\/|www\.)/i.test(text)) {
    return <CollectionImageCell imageUrl={text} collectionName={row[profile.primaryColumn] || "Record"} onOpen={onOpen} />;
  }
  if (header === profile.primaryColumn) {
    return <div className="min-w-0 py-0.5 text-left"><div className="truncate text-xs font-semibold text-dark-text" title={text}>{text || "—"}</div></div>;
  }
  if (/status|state|stage|priority|approval/i.test(header) && text) {
    const normalizedValue = text.toLocaleLowerCase();
    const tone = /fail|error|cancel|reject|blocked|overdue/.test(normalizedValue) ? "red"
      : /complete|success|active|approved|delivered|resolved|pass/.test(normalizedValue) ? "emerald"
        : /pending|review|hold|waiting|warning|medium/.test(normalizedValue) ? "amber"
          : "indigo";
    return <CompactValueBadge value={text} tone={tone} />;
  }
  return undefined;
}

function renderSopTemplateCell(value: string, header: string) {
  const text = String(value || "").trim();
  const normalized = header.trim().toLocaleLowerCase();
  if (normalized === "task") return <span className="block max-w-[420px] truncate text-xs font-semibold text-dark-text" title={text}>{text || "—"}</span>;
  if (normalized === "level") return <CompactValueBadge value={text || "Task"} tone={text.toLocaleLowerCase() === "subtask" ? "amber" : "indigo"} />;
  if (normalized === "today") {
    const tone = text === "done" ? "emerald" : text === "in_progress" || text === "on_hold" ? "amber" : "indigo";
    return <CompactValueBadge value={(text || "open").replaceAll("_", " ")} tone={tone} />;
  }
  if (normalized === "priority") {
    const tone = /urgent|critical|high/i.test(text) ? "red" : /low/i.test(text) ? "emerald" : "amber";
    return <CompactValueBadge value={text || "medium"} tone={tone} />;
  }
  if (normalized === "frequency") return <CompactValueBadge value={text || "As Needed"} tone={/daily/i.test(text) ? "emerald" : /weekly/i.test(text) ? "indigo" : "amber"} />;
  if (normalized === "synced at" || normalized === "activity date") {
    const formatted = formatCollectionSyncedAtUtc(text);
    return formatted ? <span className="whitespace-nowrap tabular-nums text-dark-text2" title={text}>{formatted}</span> : <span className="text-dark-text3">—</span>;
  }
  return undefined;
}

function renderOrderTemplateCell(value: string, header: string, row: Record<string, string>) {
  const text = String(value || "").trim();
  const normalized = header.trim().toLocaleLowerCase();
  if (normalized === "work status") {
    const tone = text === "Complete" ? "text-emerald-600 dark:text-emerald-300" : text === "In progress" ? "text-amber-600 dark:text-amber-300" : "text-indigo-600 dark:text-indigo-300";
    return <span className={`font-semibold ${tone}`}>{text || "Open"}</span>;
  }
  if (normalized === "conflict") return text ? <span className="inline-flex max-w-48 items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1 text-[10px] font-bold text-red-300" title={text}><AlertCircle size={10} /><span className="truncate">Source changed</span></span> : <span className="text-dark-text3">—</span>;
  const sheetStatusColumn = normalized.includes("status");
  if (normalized === "risk level" || sheetStatusColumn
    || normalized.endsWith(": risk level") || normalized.endsWith(": review status")
    || normalized.endsWith(": status") || normalized.endsWith(": final status")) {
    if (!text || ["-", "—", "n/a", "na", "none"].includes(text.toLocaleLowerCase())) return sheetStatusColumn ? <span className="font-semibold text-indigo-600 dark:text-indigo-300">Not Started</span> : <span className="text-dark-text3">—</span>;
    const negative = /cancel|\boos\b|out of stock|not shipped|unshipped|not complete|incomplete|not done|not ready|not approved|not received|not clear|unresolved|no confirmation|declin|reject|denied|fraud|\bhigh\b|critical|block|failed|failure|error|missing|pending|waiting|hold/i.test(text);
    const positive = /done|complete|shipped|resolved|approved|cleared|\bclear\b|received|ready|success/i.test(text);
    const tone = negative ? "text-red-600 dark:text-red-300" : positive ? "text-emerald-600 dark:text-emerald-300" : "text-indigo-600 dark:text-indigo-300";
    return text ? <span className={`font-semibold ${tone}`}>{text}</span> : <span className="text-dark-text3">—</span>;
  }
  if (normalized === "source row") return row._source_url ? <a href={row._source_url} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()} className="inline-flex items-center gap-1 font-semibold text-indigo-300 hover:text-indigo-200">Row {text}<ExternalLink size={10} /></a> : <span>{text || "—"}</span>;
  if (normalized === "order #") return <span className="whitespace-nowrap font-bold tabular-nums text-indigo-300">{text || "—"}</span>;
  if (normalized === "assignee") return text ? <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><UserRound size={11} className="text-dark-text3" />{text}</span> : <span className="text-dark-text3">Unassigned</span>;
  // "NO" is a literal source value in the Orders workbook, not a generic
  // failure flag. Bypass the shared table's cross-template red-status rule.
  if (text.toLocaleLowerCase() === "no") return <span className="text-dark-text2">{text}</span>;
  if (/^#[0-9a-f]{6}$/i.test(text)) {
    return <span data-interactive-cell="true" onClick={event => event.stopPropagation()} className="inline-flex items-center"><span className="h-6 w-6 shrink-0 rounded-md border border-black/15 shadow-sm" style={{ backgroundColor: text.toUpperCase() }} title={text.toUpperCase()} /></span>;
  }
  // Order Sheet values are literal cell content. Always render the full text
  // instead of turning commas into a collapsed "+ more" control.
  return <span className="whitespace-pre-wrap break-words text-dark-text2">{text || "—"}</span>;
}

function OrderRowInfoPanel({ headers, row, layout, editableHeaders, columnTypes = {}, dropdownOptions = {}, onSave }: {
  headers: string[];
  row: Record<string, string>;
  layout: RowModalInfoLayoutController;
  editableHeaders?: Set<string>;
  columnTypes?: Record<string, InferredColumnType>;
  dropdownOptions?: Record<string, string[]>;
  onSave?: (header: string, value: string) => Promise<void>;
}) {
  const [editingHeader, setEditingHeader] = useState("");
  const [draftValue, setDraftValue] = useState("");
  const [savingHeader, setSavingHeader] = useState("");
  const [editError, setEditError] = useState("");
  const cancelBlurRef = useRef(false);

  useEffect(() => {
    setEditingHeader("");
    setDraftValue("");
    setEditError("");
  }, [row._row_id]);

  const canEdit = (header: string) => Boolean(onSave && editableHeaders?.has(header));
  const beginEdit = (header: string, value: string) => {
    if (!canEdit(header) || savingHeader || editingHeader === header) return;
    cancelBlurRef.current = false;
    setDraftValue(value);
    setEditError("");
    setEditingHeader(header);
  };
  const finishEdit = async (header: string, nextValue = draftValue) => {
    if (savingHeader === header) return;
    if (cancelBlurRef.current) {
      cancelBlurRef.current = false;
      setEditingHeader(current => current === header ? "" : current);
      return;
    }
    if (!onSave || nextValue === String(row[header] || "")) {
      setEditingHeader(current => current === header ? "" : current);
      return;
    }
    setSavingHeader(header);
    setEditError("");
    try {
      await onSave(header, nextValue);
      setEditingHeader(current => current === header ? "" : current);
    } catch (reason: any) {
      setEditError(reason?.message || `Could not update ${header}.`);
    } finally {
      setSavingHeader("");
    }
  };
  const editorKeyDown = (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>, multiline = false) => {
    if (event.key === "Escape") {
      cancelBlurRef.current = true;
      event.currentTarget.blur();
      return;
    }
    if (event.key === "Enter" && (!multiline || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };
  const renderEditor = (header: string, narrative = false) => {
    const options = Array.from(new Set(dropdownOptions[header] || []));
    const inputClass = "w-full rounded-md border border-indigo-400 bg-white px-2.5 text-[12px] font-semibold text-slate-800 outline-none ring-2 ring-indigo-500/15 disabled:opacity-60 dark:border-indigo-500/60 dark:bg-dark-bg dark:text-dark-text";
    if (options.length || columnTypes[header] === "dropdown") return <select autoFocus value={draftValue} disabled={savingHeader === header} onChange={event => { setDraftValue(event.target.value); void finishEdit(header, event.target.value); }} onBlur={() => void finishEdit(header)} onKeyDown={editorKeyDown} className={`${inputClass} h-9`}>
      {!/^(work status|assignee)$/i.test(header) && !options.includes("") && <option value="">Clear value</option>}
      {options.map(option => <option key={option} value={option}>{option}</option>)}
    </select>;
    if (narrative) return <textarea autoFocus value={draftValue} disabled={savingHeader === header} onChange={event => setDraftValue(event.target.value)} onBlur={() => void finishEdit(header)} onKeyDown={event => editorKeyDown(event, true)} className={`${inputClass} min-h-24 resize-y py-2 leading-5`} />;
    if (columnTypes[header] === "color" || /^#[0-9a-f]{6}$/i.test(draftValue)) {
      const colorVal = /^#[0-9a-f]{6}$/i.test(draftValue) ? draftValue.toUpperCase() : "#6366F1";
      return <div className="flex items-center gap-2">
        <label className="flex h-8 w-10 cursor-pointer items-center justify-center rounded-md border border-dark-border bg-dark-bg p-1 hover:bg-dark-bg3" title={draftValue || "Pick color"}>
          <input autoFocus type="color" value={colorVal} disabled={savingHeader === header} onChange={event => { const hex = event.target.value.toUpperCase(); setDraftValue(hex); void finishEdit(header, hex); }} className="h-6 w-8 cursor-pointer border-0 bg-transparent p-0" />
        </label>
        {draftValue && <button type="button" disabled={savingHeader === header} onClick={() => { setDraftValue(""); void finishEdit(header, ""); }} className="text-[9px] font-semibold text-dark-text3 hover:text-dark-text">Reset</button>}
      </div>;
    }
    const dateValue = /^\d{4}-\d{2}-\d{2}$/.test(draftValue);
    return <input autoFocus type={columnTypes[header] === "date" && dateValue ? "date" : "text"} value={draftValue} disabled={savingHeader === header} onChange={event => setDraftValue(event.target.value)} onBlur={() => void finishEdit(header)} onKeyDown={editorKeyDown} className={`${inputClass} h-9`} />;
  };

  const fields = headers
    .filter(header => header && header !== "Source Sheet" && !header.startsWith("_"))
    .map(header => {
      const rawValue = String(row[header] || "");
      const value = rawValue.trim();
      const isNarrative = (value.length > 18 || /[\r\n]/.test(value))
        && !/status|risk level|date|order\s*#|assignee|sku|style|vendor|store|channel/i.test(header);
      return { header, value, rawValue, isNarrative };
    });
  // Same card language as the W List customer popup: chip label, bold value,
  // one click (or Enter) to edit, dropdowns save as soon as a value is picked.
  const fieldIcon = (header: string) => /order\s*#|number|\bno\b/i.test(header) ? Database
    : /date|time/i.test(header) ? Layers
    : /store|channel|vendor/i.test(header) ? Building2
    : /assignee|owner|customer/i.test(header) ? UserRound
    : /status|risk/i.test(header) ? Shield
    : /sku|style/i.test(header) ? Tags
    : FileText;
  const computeSnugCardSize = (header: string, value: string, isPicker: boolean, isNarrative: boolean): RowModalInfoCardSize => {
    // Header pill: icon(9px) + gap(4px) + pill padding(12px) + card padding(16px) + extra breathing room(18px) = 59px
    // Each uppercase bold tracking-wider character is ~8.2px - 8.6px
    const headerWidthNeeded = Math.ceil(header.length * 8.6) + 58;

    if (isNarrative) {
      const textLen = value.length;
      const lines = Math.max(2, Math.ceil(textLen / 36));
      const valueWidth = Math.min(480, Math.max(240, textLen * 6.8 + 36));
      return {
        width: Math.max(headerWidthNeeded, valueWidth),
        height: Math.min(180, Math.max(80, 42 + lines * 18)),
      };
    }
    if (isPicker) {
      const valueLen = value.length;
      const valueWidth = Math.ceil(valueLen * 8.0) + 52; // dropdown arrow + padding
      const width = Math.max(headerWidthNeeded, valueWidth, 140);
      return { width, height: 72 };
    }
    const valueLen = value.length;
    const valueWidth = Math.ceil(valueLen * 8.0) + 36;
    const width = Math.max(headerWidthNeeded, valueWidth, 115);
    const height = value.length > 28 ? 72 : 64;
    return { width, height };
  };

  const effectiveSizes = useMemo(() => {
    const result: Record<string, RowModalInfoCardSize> = {};
    for (const field of fields) {
      const isPicker = Boolean(canEdit(field.header) && ((dropdownOptions[field.header]?.length || 0) > 0 || columnTypes[field.header] === "dropdown"));
      const snug = computeSnugCardSize(field.header, field.value, isPicker, field.isNarrative);
      const saved = layout.sizes[field.header];
      if (saved) {
        // Upgrade any legacy saved heights that are smaller than snug so text/dropdowns are never trimmed
        let height = Math.max(saved.height, snug.height);
        if (!field.isNarrative && height > 88) {
          height = snug.height;
        }
        // Never allow saved width to be smaller than what the header needs
        const width = Math.max(snug.width, !field.isNarrative && saved.width > (snug.width + 60) ? snug.width : saved.width);
        result[field.header] = { width, height };
      } else {
        result[field.header] = snug;
      }
    }
    return result;
  }, [fields, layout.sizes, dropdownOptions, columnTypes, onSave, editableHeaders]);

  const renderField = ({ header, value, rawValue, isNarrative }: typeof fields[number]) => {
    const editable = canEdit(header);
    const editing = editingHeader === header;
    const Icon = fieldIcon(header);
    const options = Array.from(new Set(dropdownOptions[header] || []));
    // Dropdown fields are always a real menu: one click opens it, picking saves.
    const picker = editable && (options.length > 0 || columnTypes[header] === "dropdown");
    return <div className={`group relative flex h-full min-w-0 flex-col justify-between overflow-visible rounded-lg border bg-white p-2 shadow-2xs transition-all dark:bg-dark-bg2 ${editing ? "border-indigo-400 ring-2 ring-indigo-500/20 dark:border-indigo-500/60" : editable ? "border-slate-200/90 hover:border-indigo-300 hover:shadow-sm dark:border-dark-border dark:hover:border-indigo-500/50" : "border-slate-200/90 hover:shadow-sm dark:border-dark-border"}`}>
      <div className="mb-1.5 flex cursor-grab select-none items-center justify-between gap-1 active:cursor-grabbing" data-card-drag-handle="true" title="Drag by header to move card">
        <span className="pointer-events-none inline-flex min-w-0 max-w-full items-center gap-1 rounded border border-indigo-200/90 bg-indigo-50/80 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300"><Icon size={9} className="shrink-0 text-indigo-600 dark:text-indigo-400" /><span className="whitespace-nowrap">{header}</span></span>
        {savingHeader === header ? <span className="shrink-0 text-[8px] font-semibold text-indigo-500 dark:text-indigo-300">Saving…</span>
          : editable && !editing && <span className="shrink-0 text-[8px] font-medium text-slate-400 opacity-0 transition-opacity group-hover:opacity-100 dark:text-dark-text3">Edit</span>}
      </div>
      {picker ? <div data-prevent-card-drag="true" className="w-full">
        <CustomDropdown
          value={rawValue}
          onChange={next => void finishEdit(header, next)}
          options={[...(!/^(work status|assignee)$/i.test(header) && !options.includes("") ? [{ value: "", label: "Clear value" }] : []), ...options.map(option => ({ value: option, label: option }))]}
          placeholder="Not set"
          searchable={options.length > 8}
          searchPlaceholder={`Search ${header.toLocaleLowerCase()}…`}
          disabled={savingHeader === header}
          ariaLabel={header}
          className="w-full [&>div:first-child]:h-7 [&>div:first-child]:text-[10px] [&>div:first-child]:font-semibold"
        />
      </div> : (columnTypes[header] === "color" || /^#[0-9a-f]{6}$/i.test(rawValue)) && editable ? <div data-prevent-card-drag="true" className="flex items-center gap-2">
        <label className="flex h-7 w-9 cursor-pointer items-center justify-center rounded-md border border-dark-border bg-dark-bg p-1 hover:bg-dark-bg3" title={rawValue || "Choose color"}>
          <input type="color" value={/^#[0-9a-f]{6}$/i.test(rawValue) ? rawValue.toUpperCase() : "#6366F1"} disabled={savingHeader === header} onChange={event => void finishEdit(header, event.target.value.toUpperCase())} className="h-5 w-7 cursor-pointer border-0 bg-transparent p-0" />
        </label>
        {rawValue && <button type="button" disabled={savingHeader === header} onClick={() => void finishEdit(header, "")} className="text-[9px] font-semibold text-dark-text3 hover:text-dark-text">Reset</button>}
      </div> : <div data-prevent-card-drag="true" role={editable && !editing ? "button" : undefined} tabIndex={editable && !editing ? 0 : undefined} onClick={() => beginEdit(header, rawValue)} onKeyDown={event => { if (editable && !editing && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); beginEdit(header, rawValue); } }}
        className={`min-w-0 break-words text-[10px] font-semibold leading-tight text-slate-800 outline-none dark:text-dark-text ${editable && !editing ? "cursor-text rounded focus-visible:ring-2 focus-visible:ring-indigo-400/40" : ""}`}>
        {editing ? renderEditor(header, isNarrative)
          : !value && !/status/i.test(header) ? <span className="font-normal text-slate-400 dark:text-dark-text3">Not set</span>
          : isNarrative ? <span className="line-clamp-3 whitespace-pre-wrap" title={value}>{value}</span>
          : renderOrderTemplateCell(/date/i.test(header) || columnTypes[header] === "date" ? formatTemplateDate(value) : value, header, row)}
      </div>}
    </div>;
  };

  return <section className="space-y-3">
    <div className="flex items-center gap-3">
      <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"><Database size={11} />Order details</span>
      {row._source_url && <a href={row._source_url} target="_blank" rel="noopener noreferrer" title="Open this order's row in Google Sheets" className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"><Sheet size={11} />Open in sheet<ExternalLink size={10} /></a>}
      <span className="h-px flex-1 bg-slate-200 dark:bg-dark-border" />
      <span className="shrink-0 text-[10px] font-medium text-slate-400 dark:text-dark-text3">{fields.length} fields{editableHeaders?.size ? " · click a value to edit" : ""}</span>
    </div>
    <ConfigurableInfoCards
      items={fields.map(field => {
        const isPicker = Boolean(canEdit(field.header) && ((dropdownOptions[field.header]?.length || 0) > 0 || columnTypes[field.header] === "dropdown"));
        return {
          id: field.header,
          label: field.header,
          content: renderField(field),
          defaultSize: computeSnugCardSize(field.header, field.value, isPicker, field.isNarrative),
        };
      })}
      layout={{
        ...layout,
        sizes: effectiveSizes,
      }}
      freeform
      canvasMinHeight={220}
      className="p-3 bg-slate-50/50 dark:bg-dark-bg/40"
    />
    {editError && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[10px] font-semibold text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{editError}</p>}
  </section>;
}

const normalizedOrderSourceHeader = (header: string) => header.trim().replace(/\s+/g, " ").toLocaleLowerCase();
const ORDER_RISK_HOLD_SOURCE_TABS = new Set(["RISKEY + RF Hold Orders", "RISKEY", "RF Hold Orders"]);

const adsNumber = (value: unknown) => {
  const parsed = Number(String(value ?? "").replace(/[$,%\s,]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
};
const adsMoney = (value: unknown, currency: string | null = null) => formatMoney(
  value == null || String(value).trim() === "" ? null : Number(String(value).replace(/[$,%\s,]/g, "")), true, currency,
);

function AdsConversionsSummary({ rows }: { rows: Array<Record<string, string>> }) {
  const systems = [
    { key: "META", label: "META PAID", tone: "border-blue-500/30 bg-blue-500/10 text-blue-200" },
    { key: "SHOPIFY", label: "SHOPIFY PAID", tone: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200" },
    { key: "GA4", label: "GA4 PAID", tone: "border-amber-500/30 bg-amber-500/10 text-amber-200" },
  ];
  const metric = (items: Array<Record<string, string>>, name: string) => items.reduce((sum, item) => sum + adsNumber(item[name]), 0);
  return <div className="mb-4 grid gap-3 xl:grid-cols-3">
    {systems.map(system => {
      const sourceRows = rows.filter(row => row["Source System"].toUpperCase() === system.key);
      const paidRows = metric(sourceRows, "Paid Rows");
      const spend = metric(sourceRows, "Spend");
      const purchases = metric(sourceRows, "Purchases");
      const orders = metric(sourceRows, "Orders") || purchases;
      const value = metric(sourceRows, "Purchase Value");
      const sourceSplit = [...sourceRows].sort((left, right) => adsNumber(right["Purchase Value"]) - adsNumber(left["Purchase Value"]));
      const facebookAttribution = rows.filter(row => ["SHOPIFY", "GA4"].includes(row["Source System"].toUpperCase()) && row.Source.toLowerCase() === "facebook");
      return <section key={system.key} className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2 p-4">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><span className={`rounded-lg border px-3 py-1.5 text-xs font-bold tracking-widest ${system.tone}`}>{system.label}</span><span className="text-[10px] font-bold uppercase text-dark-text3">{paidRows.toLocaleString()} Paid Rows</span></div>
        <div className={`grid gap-2 ${system.key === "META" ? "grid-cols-2" : "grid-cols-3"}`}>
          {(system.key === "META" ? [["Spend", adsMoney(spend)], ["Purchases", purchases.toLocaleString()], ["Orders", orders.toLocaleString()], ["Purchase Value", adsMoney(value)], ["ROAS", spend ? (value / spend).toFixed(2) : "-"], ["CPA", purchases ? adsMoney(spend / purchases) : "-"]] : [["Purchases", purchases.toLocaleString()], ["Orders", orders.toLocaleString()], ["Purchase Value", adsMoney(value)]]).map(([label, display]) => <div key={label} className="min-w-0 break-words rounded-lg border border-dark-border bg-dark-bg3/70 px-3 py-2.5"><div className="text-[9px] font-bold uppercase text-dark-text3">{label}</div><div className="mt-1 text-xs font-bold text-dark-text">{display}</div></div>)}
        </div>
        <div className="mt-3 rounded-lg border border-dark-border bg-dark-bg3/35 p-3">
          <div className="mb-2 text-[9px] font-bold uppercase text-dark-text3">{system.key === "META" ? "Facebook Attribution" : "Source Split"}</div>
          <ColorableTable id="CustomPageRenderer-1" className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="border-b-2 border-dark-border text-[10px] uppercase text-dark-text3"><th className="py-2.5 text-left">Source</th><th className="py-2.5 text-right">Purchases</th>{system.key === "META" && <th className="py-2.5 text-right">Orders</th>}<th className="py-2.5 text-right">Value</th>{system.key !== "META" && <th className="py-2.5 text-right">%</th>}</tr></thead><tbody>
            {(system.key === "META" ? facebookAttribution : sourceSplit.slice(0, 6)).map(item => { const itemValue = adsNumber(item["Purchase Value"]); return <tr key={`${item["Source System"]}:${item.Source}`} className="border-b border-dark-border/50 last:border-0 h-10"><td className="py-2 capitalize text-dark-text2">{system.key === "META" ? `${item["Source System"].toLowerCase()} facebook` : item.Source}</td><td className="py-2 text-right text-indigo-200">{adsNumber(item.Purchases).toLocaleString()}</td>{system.key === "META" && <td className="py-2 text-right text-indigo-200">{adsNumber(item.Orders).toLocaleString()}</td>}<td className="py-2 text-right text-emerald-300">{adsMoney(itemValue)}</td>{system.key !== "META" && <td className="py-2 text-right text-dark-text3">{value ? Math.round(itemValue / value * 100) : 0}%</td>}</tr>; })}
          </tbody></table></ColorableTable>
        </div>
      </section>;
    })}
  </div>;
}

function SopExpandedRow({ row, onOpenDetails, onOpenTags }: { row: Record<string, string>; onOpenDetails: () => void; onOpenTags: () => void }) {
  let children: Array<Record<string, string>> = [];
  try { children = JSON.parse(row["_SOP Children"] || "[]"); } catch { children = []; }
  const isLibraryProcedure = row.Level === "Procedure" || Boolean(row["Procedure ID"]);
  return <div className="border-l-2 border-indigo-500/50 bg-dark-bg px-5 py-4" onClick={event => event.stopPropagation()}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><div className="text-xs font-bold text-dark-text">{row.Task || "SOP task"}</div><div className="mt-1 text-[10px] text-dark-text3">{children.length ? `${children.length} linked subtask${children.length === 1 ? "" : "s"}` : "No subtasks are attached to this task."}</div></div>
      <div className="flex items-center gap-2"><button type="button" onClick={onOpenTags} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/15"><Tags size={11} />Tags</button><button type="button" onClick={onOpenDetails} className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-[10px] font-bold text-indigo-300 hover:bg-indigo-500/15">Open workspace<ExternalLink size={11} /></button></div>
    </div>
    {row.Description && <div className="mt-3 rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2 text-xs leading-5 text-dark-text2">{row.Description}</div>}
    {isLibraryProcedure && <div className="mt-3 grid gap-3 lg:grid-cols-2">
      {[['Systems', row.Systems], ['Inputs', row.Inputs], ['Validation', row.Validation], ['Approval gate', row['Approval Gate']], ['Stop conditions', row['Stop Conditions']]].filter(([, value]) => value).map(([label, value]) => <section key={label} className={`rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2 ${label === 'Stop conditions' ? 'lg:col-span-2' : ''}`}><div className="text-[9px] font-bold text-dark-text3">{label}</div><div className="mt-1 whitespace-pre-wrap text-[11px] leading-5 text-dark-text2">{value}</div></section>)}
      {row['Procedure Steps'] && <section className="rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2 lg:col-span-2"><div className="text-[9px] font-bold text-dark-text3">Procedure</div><div className="mt-1 whitespace-pre-wrap text-[11px] leading-5 text-dark-text2">{row['Procedure Steps']}</div></section>}
    </div>}
    {!!children.length && <div className="mt-4 overflow-x-auto rounded-lg border border-dark-border"><ColorableTable id="CustomPageRenderer-3"><table className="min-w-[1100px] w-full text-xs"><thead className="bg-dark-bg2 text-dark-text3"><tr>{["Task", "Description", "Owner", "Spot Checker", "Frequency", "Length", "Recommended Next Step", "Today", "Priority"].map(label => <th key={label} className="whitespace-nowrap px-2 py-2.5 text-left font-semibold uppercase">{label}</th>)}</tr></thead><tbody>{children.map((child, index) => <tr key={`${child["SOP Row Key"] || child.Task}:${index}`} className="border-t border-dark-border/50 h-10"><td className="px-2 py-2 font-semibold text-dark-text">{child.Task || "—"}</td><td className="max-w-80 px-2 py-2 text-dark-text2">{child.Description || "—"}</td><td className="px-2 py-2 text-dark-text2">{child.Owner || "—"}</td><td className="px-2 py-2 text-dark-text2">{child["Spot Checker"] || "—"}</td><td className="px-2 py-2">{renderSopTemplateCell(child.Frequency || "", "Frequency")}</td><td className="px-2 py-2 text-dark-text2">{child.Length || "—"}</td><td className="max-w-80 px-2 py-2 text-dark-text2">{child["Recommended Next Step"] || "—"}</td><td className="px-2 py-2">{renderSopTemplateCell(child.Today || "", "Today")}</td><td className="px-2 py-2">{renderSopTemplateCell(child.Priority || "", "Priority")}</td></tr>)}</tbody></table></ColorableTable></div>}
  </div>;
}

function SopOverviewInfoTab({ row, openTab }: { row: Record<string, string>; openTab: (tabId: string) => void }) {
  let children: Array<Record<string, string>> = [];
  try { children = JSON.parse(row["_SOP Children"] || "[]"); } catch { children = []; }
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const activeDays = days.filter(day => String(row[day] || "").trim());
  const detailFields = [
    ["Owner", row.Owner], ["Doer", row.Doer || row.Assignees], ["Spot checker", row["Spot Checker"]],
    ["Frequency", row.Frequency], ["Length", row.Length], ["Today", row.Today || row.Status], ["Priority", row.Priority],
  ].filter(([, value]) => String(value || "").trim());
  const sourceFields = [
    ["Source", row["_SOP Source"]], ["Source tab", row["Source Tab"]], ["Sheet row", row["Sheet Row"]],
    ["Activity date", row["Activity Date"]], ["Last synchronized", row["Synced At"]], ["Level", row.Level],
  ].filter(([, value]) => String(value || "").trim());
  const supportingFields = [
    ["Recommended next step", row["Recommended Next Step"]], ["Access requirements", row["Access Requirements"]],
    ["Videos", row.Videos], ["Notes", row.Notes], ["Changes required", row["Changes Required"]], ["Links", row.Links],
  ].filter(([, value]) => String(value || "").trim());
  const statusValue = row.Today || row.Status || "Open";
  const renderValue = (value: string, label: string) => renderSopTemplateCell(value, label) || <span className="text-dark-text2">{value || "—"}</span>;
  return <div className="space-y-4">
    <section className="rounded-xl border border-dark-border bg-dark-bg2 p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="rounded-md border border-indigo-500/25 bg-indigo-500/10 px-2 py-1 text-[10px] font-bold text-indigo-300">{row.Department || row["_SOP Source"] || "SOP"}</span>{row.Level && <span className="text-[10px] font-semibold text-dark-text3">{row.Level}</span>}</div><h3 className="mt-3 text-xs font-bold text-dark-text">{row.Task || row.Subtask || "Untitled SOP task"}</h3>{row["Parent Task"] && row["Parent Task"] !== row.Task && <p className="mt-1 text-[10px] text-dark-text3">Part of {row["Parent Task"]}</p>}{row.Description && <p className="mt-3 max-w-4xl whitespace-pre-wrap text-[11px] leading-5 text-dark-text2">{row.Description}</p>}</div>
        <div className="flex flex-wrap gap-2"><button type="button" onClick={() => openTab("builtin-tags")} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/15"><Tags size={12} />Tags</button><button type="button" onClick={() => openTab("connected-reachouts")} className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-[10px] font-bold text-indigo-300 hover:bg-indigo-500/15"><UserRound size={12} />Reachouts</button></div>
      </div>
    </section>

    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0 space-y-4">
        <section className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2"><div className="border-b border-dark-border px-4 py-3 text-[11px] font-bold text-dark-text">Responsibility and current work</div><dl className="grid sm:grid-cols-2 lg:grid-cols-3">{detailFields.map(([label, value]) => <div key={label} className="min-w-0 border-b border-dark-border/60 px-4 py-3 sm:border-r"><dt className="text-[9px] font-semibold text-dark-text3">{label}</dt><dd className="mt-1.5 min-w-0 text-[11px] font-semibold text-dark-text2">{renderValue(String(value || ""), label)}</dd></div>)}</dl></section>

        {activeDays.length > 0 && <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><div className="flex items-center justify-between gap-3"><h4 className="text-[11px] font-bold text-dark-text">Weekly activity</h4>{row["Completion Total"] && <span className="text-[10px] font-semibold text-indigo-300">{row["Completion Total"]} total</span>}</div><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">{activeDays.map(day => { const value = String(row[day] || ""); const completed = /^(true|1|yes|done|complete|completed|checked|x)$/i.test(value); return <div key={day} className={`rounded-lg border px-3 py-2 ${completed ? "border-emerald-500/30 bg-emerald-500/10" : "border-dark-border bg-dark-bg3/50"}`}><div className="text-[9px] text-dark-text3">{day.slice(0, 3)}</div><div className={`mt-1 text-[10px] font-bold ${completed ? "text-emerald-300" : "text-dark-text2"}`}>{completed ? "Done" : value || "Open"}</div></div>; })}</div></section>}

        {supportingFields.length > 0 && <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><h4 className="text-[11px] font-bold text-dark-text">Execution details</h4><div className="mt-3 grid gap-3 md:grid-cols-2">{supportingFields.map(([label, value]) => <div key={label} className={`rounded-lg border border-dark-border bg-dark-bg3/40 p-3 ${label === "Notes" || label === "Recommended next step" ? "md:col-span-2" : ""}`}><div className="text-[9px] font-semibold text-dark-text3">{label}</div><div className="mt-1 whitespace-pre-wrap break-words text-[10px] leading-5 text-dark-text2">{value}</div></div>)}</div></section>}

        {children.length > 0 && <section className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2"><div className="flex items-center justify-between border-b border-dark-border px-4 py-3"><h4 className="text-[11px] font-bold text-dark-text">Task steps</h4><span className="text-[10px] text-dark-text3">{children.length} subtask{children.length === 1 ? "" : "s"}</span></div><div className="overflow-x-auto"><ColorableTable id="CustomPageRenderer-4"><table className="w-full min-w-[900px] text-xs"><thead className="bg-dark-bg2 text-dark-text3"><tr>{["Task", "Description", "Owner", "Spot checker", "Frequency", "Today", "Priority"].map(label => <th key={label} className="px-2 py-2.5 text-left font-semibold">{label}</th>)}</tr></thead><tbody>{children.map((child, index) => <tr key={`${child["SOP Row Key"] || child.Task}:${index}`} className="border-t border-dark-border/50 h-10"><td className="px-2 py-2 font-semibold text-dark-text">{child.Task || child.Subtask || `Step ${index + 1}`}</td><td className="max-w-80 whitespace-pre-wrap px-2 py-2 leading-5 text-dark-text2">{child.Description || "—"}</td><td className="px-2 py-2 text-dark-text2">{child.Owner || "—"}</td><td className="px-2 py-2 text-dark-text2">{child["Spot Checker"] || "—"}</td><td className="px-2 py-2">{renderValue(child.Frequency || "", "Frequency")}</td><td className="px-2 py-2">{renderValue(child.Today || child.Status || "Open", "Today")}</td><td className="px-2 py-2">{renderValue(child.Priority || "medium", "Priority")}</td></tr>)}</tbody></table></ColorableTable></div></section>}
      </div>

      <aside className="h-fit space-y-4"><section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><div className="text-[10px] font-bold text-dark-text3">Current state</div><div className="mt-3">{renderValue(statusValue, "Today")}</div><p className="mt-3 text-[10px] leading-5 text-dark-text3">Dashboard work, tags and reachouts are stored centrally and remain separate from the synchronized source status.</p></section><section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><div className="text-[10px] font-bold text-dark-text3">Source record</div><dl className="mt-2">{sourceFields.map(([label, value]) => <div key={label} className="flex justify-between gap-3 border-b border-dark-border py-2 text-[10px] last:border-0"><dt className="text-dark-text3">{label}</dt><dd className="max-w-[150px] break-words text-right font-semibold text-dark-text2">{value}</dd></div>)}</dl></section></aside>
    </div>
  </div>;
}

function SopCardGrid({ rows, headers, onOpenDetails, onOpenTags, columnOverrides }: {
  rows: Array<Record<string, string>>;
  headers: string[];
  onOpenDetails: (row: Record<string, string>) => void;
  onOpenTags: (row: Record<string, string>) => void;
  columnOverrides?: Record<string, { emoji?: string; color?: string }>;
}) {
  const primary = new Set(["Task", "Procedure ID", "Department", "Description", "Owner", "Spot Checker", "Frequency", "Level"]);
  const hidden = new Set(["SOP Row Key", "_SOP Source", "_SOP Tab", "_SOP Children"]);
  return <div className="grid grid-cols-1 gap-3 p-3 lg:grid-cols-2 lg:p-4">
    {rows.map(row => {
      const key = row._row_id || row["SOP Row Key"] || `${row.Task}:${row.Department}`;
      const metadata = headers.filter(header => !primary.has(header) && !hidden.has(header) && row[header]?.trim()).slice(0, 6);
      return <article key={key} className="group flex min-h-56 flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg transition-colors hover:border-indigo-500/35">
        <button type="button" onClick={() => onOpenDetails(row)} className="flex flex-1 flex-col p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0"><div className="flex flex-wrap items-center gap-2">{row["Procedure ID"] && <span className="rounded-md border border-indigo-500/25 bg-indigo-500/10 px-2 py-0.5 text-[9px] font-bold text-indigo-300">{row["Procedure ID"]}</span>}<span className="text-[10px] font-semibold text-dark-text3">{row.Department || row.Level || "SOP"}</span></div><h3 className="mt-2 line-clamp-2 text-xs font-bold leading-5 text-dark-text">{row.Task || "Untitled SOP"}</h3></div>
            {row.Frequency && <span className="shrink-0">{renderSopTemplateCell(row.Frequency, "Frequency")}</span>}
          </div>
          {row.Description && <p className="mt-3 line-clamp-3 text-[11px] leading-5 text-dark-text2">{row.Description}</p>}
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-dark-border/70 pt-3">
            {row.Owner && <div><dt className="text-[9px] text-dark-text3">Owner</dt><dd className="mt-0.5 truncate text-[10px] font-semibold text-dark-text2">{row.Owner}</dd></div>}
            {row["Spot Checker"] && <div><dt className="text-[9px] text-dark-text3">Spot checker</dt><dd className="mt-0.5 truncate text-[10px] font-semibold text-dark-text2">{row["Spot Checker"]}</dd></div>}
            {metadata.map(header => {
              const colOverride = columnOverrides?.[header];
              return <div key={header}>
                <dt className="truncate text-[9px] text-dark-text3 flex items-center gap-1" title={header}>
                  {colOverride?.emoji && <span className="select-none leading-none shrink-0">{colOverride.emoji}</span>}
                  <span className="truncate">{header}</span>
                </dt>
                <dd className={`mt-0.5 line-clamp-2 text-[10px] font-semibold ${colOverride?.color ? "rounded px-1.5 py-0.5 text-slate-900 dark:text-dark-text" : "text-dark-text2"}`} style={colOverride?.color ? { backgroundColor: `${colOverride.color}45`, border: `1px solid ${colOverride.color}80` } : undefined}>{row[header]}</dd>
              </div>;
            })}
          </dl>
        </button>
        <div className="flex items-center justify-between border-t border-dark-border/70 px-4 py-2.5"><span className="text-[9px] text-dark-text3">Open for full procedure</span><button type="button" onClick={() => onOpenTags(row)} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/10"><Tags size={11} />Tags</button></div>
      </article>;
    })}
    {!rows.length && <div className="col-span-full grid min-h-48 place-items-center rounded-xl border border-dashed border-dark-border text-xs text-dark-text3">No SOP records match the current filters.</div>}
  </div>;
}

type SopLibraryProcedure = {
  id?: string;
  department?: string;
  title?: string;
  description?: string;
  owner?: string;
  checker?: string;
  frequency?: string;
  systems?: string;
  inputs?: string;
  steps?: string[];
  stepTitles?: string[];
  quickSteps?: Array<{ app?: string; path?: string; brief?: string }>;
  subtasks?: Array<{ name?: string; description?: string; row?: number; owner?: string; checker?: string; frequency?: string; workflowSteps?: number[] }>;
  validate?: string;
  stop?: string;
  gate?: string;
  source?: { row?: number; owner?: string; checker?: string };
  guideCount?: number;
  libraryStats?: { procedures?: number; departments?: number; sourceTabs?: number };
};

type SopMainResource = {
  kind?: string;
  values?: string[];
  libraryStats?: { procedures?: number; departments?: number; sourceTabs?: number };
  relatedProcedures?: string[];
  brand?: string;
  path?: string;
  action?: string;
  route?: string;
};

function sopMainResource(row: Record<string, string>): SopMainResource {
  try { return JSON.parse(row["_SOP Resource"] || "{}") as SopMainResource; }
  catch { return {}; }
}

function sopLibraryProcedure(row: Record<string, string>): SopLibraryProcedure {
  try {
    const parsed = JSON.parse(row["_SOP Procedure"] || "{}") as SopLibraryProcedure;
    if (parsed.steps?.length) return parsed;
  } catch { /* Older synchronized rows use the flattened fallback below. */ }
  const stepBlocks = String(row["Procedure Steps"] || "").split(/\n(?=\d+\.\s)/).map(value => value.trim()).filter(Boolean);
  const quickLines = String(row["Quick Steps"] || "").split("\n").map(value => value.trim()).filter(Boolean);
  let subtasks: SopLibraryProcedure["subtasks"] = [];
  try {
    subtasks = (JSON.parse(row["_SOP Children"] || "[]") as Array<Record<string, string>>).map(child => ({
      name: child.Task,
      description: child.Description,
      owner: child.Owner,
      checker: child["Spot Checker"],
      frequency: child.Frequency,
      workflowSteps: String(child["Workflow Steps"] || "").split(",").map(Number).filter(Number.isFinite),
    }));
  } catch { subtasks = []; }
  return {
    id: row["Procedure ID"], department: row.Department, title: row.Task, description: row.Description,
    owner: row.Owner, checker: row["Spot Checker"], frequency: row.Frequency, systems: row.Systems,
    inputs: row.Inputs, validate: row.Validation, stop: row["Stop Conditions"], gate: row["Approval Gate"],
    stepTitles: stepBlocks.map(block => block.split("\n")[0].replace(/^\d+\.\s*/, "")),
    steps: stepBlocks.map(block => block.split("\n").slice(1).join("\n").trim() || block.replace(/^\d+\.\s*/, "")),
    quickSteps: quickLines.map(line => { const [app = "", path = "", ...brief] = line.split(/\s+(?:Â·|·|→|â†’)\s+/); return { app, path, brief: brief.join(" · ") }; }),
    subtasks,
    source: { row: Number(row["Sheet Row"] || 0), owner: row.Owner, checker: row["Spot Checker"] },
  };
}

function SopNewOverviewSummary({ rows }: { rows: Array<Record<string, string>> }) {
  const procedures = rows.map(sopLibraryProcedure);
  const steps = procedures.reduce((total, procedure) => total + (procedure.steps?.length || 0), 0);
  const subtasks = procedures.reduce((total, procedure) => total + (procedure.subtasks?.length || 0), 0);
  const owners = new Set(procedures.map(procedure => procedure.owner || procedure.source?.owner || "").filter(Boolean)).size;
  return <div className="mb-4 grid grid-cols-2 overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 lg:grid-cols-4">
    {[["Procedures", rows.length], ["Workflow steps", steps], ["Subtasks", subtasks], ["Oversight owners", owners]].map(([label, value], index) => <div key={label} className={`px-4 py-3 ${index ? "border-l border-dark-border" : ""}`}><div className="text-xl font-bold tabular-nums text-dark-text">{value}</div><div className="mt-0.5 text-[10px] text-dark-text3">{label}</div></div>)}
  </div>;
}

function SopMainSummary({ rows }: { rows: Array<Record<string, string>> }) {
  const firstProcedure = rows.find(row => row["_SOP Procedure"]);
  const firstResource = rows.find(row => row["_SOP Resource"]);
  const stats = firstProcedure ? sopLibraryProcedure(firstProcedure).libraryStats : firstResource ? sopMainResource(firstResource).libraryStats : undefined;
  const procedures = stats?.procedures || rows.filter(row => row.Level === "Procedure").length;
  const departments = stats?.departments || new Set(rows.map(row => row.Department).filter(Boolean)).size;
  return <div className="mb-4 grid grid-cols-2 overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 lg:grid-cols-4">
    {[[procedures, "Operating procedures"], [departments, "Operational departments"], [stats?.sourceTabs || 6, "Source tabs reviewed"], ["AI + Human", "Execution & oversight"]].map(([value, label], index) => <div key={label} className={`flex items-center gap-3 px-5 py-4 ${index ? "border-l border-dark-border" : ""}`}><strong className="text-xl font-bold text-dark-text">{value}</strong><span className="text-[10px] leading-4 text-dark-text3">{label}</span></div>)}
  </div>;
}

function SopMainProcedureLibrary({ rows, onOpenDetails, onOpenTags }: { rows: Array<Record<string, string>>; onOpenDetails: (row: Record<string, string>) => void; onOpenTags: (row: Record<string, string>) => void }) {
  const departments = Array.from(new Set(rows.map(row => row.Department).filter(Boolean)));
  return <div className="space-y-5 p-3 lg:p-4">
    <div><h2 className="text-base font-bold text-dark-text">Browse the SOP library</h2><p className="mt-1 text-[11px] text-dark-text3">{rows.length} procedure{rows.length === 1 ? "" : "s"} · Select a process to explore its workflow</p></div>
    {departments.map(department => {
      const items = rows.filter(row => row.Department === department);
      return <section key={department}><div className="flex items-center gap-3 px-1"><span className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-500/10 text-indigo-300"><FileText size={14} /></span><h3 className="text-xs font-bold text-dark-text">{department}</h3><span className="h-px flex-1 bg-dark-border" /><span className="text-[9px] text-dark-text3">{items.length} PROCEDURES</span></div><SopNewOverviewCardGrid rows={items} onOpenDetails={onOpenDetails} onOpenTags={onOpenTags} /></section>;
    })}
    {!rows.length && <div className="grid min-h-48 place-items-center rounded-xl border border-dashed border-dark-border text-xs text-dark-text3">No procedures match the current filters.</div>}
  </div>;
}

function SopMainResourceGrid({ rows }: { rows: Array<Record<string, string>> }) {
  return <div className="grid grid-cols-1 gap-3 p-3 md:grid-cols-2 xl:grid-cols-3 lg:p-4">{rows.map(row => {
    const resource = sopMainResource(row);
    const values = resource.values || [];
    const link = String(row.Links || "").trim();
    const status = row.Status || (resource.kind === "readiness" ? "Needs confirmation" : "");
    return <article key={row._row_id || row["SOP Row Key"]} className="flex min-h-52 flex-col rounded-xl border border-dark-border bg-dark-bg p-5">
      <div className="flex items-start justify-between gap-3"><span className="grid h-9 w-9 place-items-center rounded-lg bg-indigo-500/10 text-indigo-300">{resource.kind === "person" ? <UserRound size={16} /> : resource.kind === "screenshot" ? <LayoutGrid size={16} /> : resource.kind === "readiness" ? <Shield size={16} /> : <FileText size={16} />}</span>{status && <span className="rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-[9px] font-semibold text-amber-300">{status}</span>}</div>
      <h3 className="mt-4 text-xs font-bold leading-5 text-dark-text">{row.Task || "Untitled resource"}</h3>
      {row.Department && <p className="mt-1 text-[9px] font-semibold text-indigo-300">{row.Department}</p>}
      {row.Description && <p className="mt-3 whitespace-pre-wrap text-[10px] leading-5 text-dark-text3">{row.Description}</p>}
      {resource.kind === "person" && values.slice(2).map((value, index) => <p key={index} className="mt-2 text-[10px] leading-5 text-dark-text3">{value}</p>)}
      {resource.relatedProcedures?.length ? <div className="mt-3 flex flex-wrap gap-1">{resource.relatedProcedures.map(id => <span key={id} className="rounded-md bg-indigo-500/10 px-2 py-1 text-[9px] font-bold text-indigo-300">{id}</span>)}</div> : null}
      {(resource.path || resource.route || resource.action) && <div className="mt-3 rounded-lg border border-dark-border bg-dark-bg2 p-3 text-[10px] leading-5 text-dark-text2">{resource.path || resource.route || resource.action}</div>}
      <div className="mt-auto flex items-center justify-between border-t border-dark-border pt-4"><span className="truncate text-[9px] text-dark-text3">{row.Owner ? `Oversight: ${row.Owner}` : row["Source Library"] || "Main library"}</span>{link && <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-300 hover:text-indigo-200">Open source<ExternalLink size={10} /></a>}</div>
    </article>;
  })}{!rows.length && <div className="col-span-full grid min-h-48 place-items-center rounded-xl border border-dashed border-dark-border text-xs text-dark-text3">No library resources match the current filters.</div>}</div>;
}

function SopNewOverviewCardGrid({ rows, onOpenDetails, onOpenTags }: {
  rows: Array<Record<string, string>>;
  onOpenDetails: (row: Record<string, string>) => void;
  onOpenTags: (row: Record<string, string>) => void;
}) {
  return <div className="grid grid-cols-1 gap-3 p-3 md:grid-cols-2 xl:grid-cols-3 lg:p-4">
    {rows.map(row => {
      const procedure = sopLibraryProcedure(row);
      const key = row._row_id || row["SOP Row Key"] || `${row.Task}:${row.Department}`;
      const stepCount = procedure.steps?.length || 0;
      const subtaskCount = procedure.subtasks?.length || 0;
      const owner = procedure.owner || procedure.source?.owner || row.Owner || "Unassigned";
      return <article key={key} className="group flex min-h-56 flex-col rounded-xl border border-dark-border bg-dark-bg2 transition-colors hover:border-indigo-500/40">
        <button type="button" onClick={() => onOpenDetails(row)} className="flex flex-1 flex-col p-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">
          <div className="flex items-start justify-between gap-3"><span className="text-[10px] font-bold text-indigo-400">{procedure.id || row["Procedure ID"]}</span>{(procedure.frequency || row.Frequency) && <span>{renderSopTemplateCell(procedure.frequency || row.Frequency, "Frequency")}</span>}</div>
          <h3 className="mt-5 line-clamp-2 text-base font-bold leading-6 text-dark-text">{procedure.title || row.Task || "Untitled procedure"}</h3>
          {(procedure.description || row.Description) && <p className="mt-2 line-clamp-2 text-[11px] leading-5 text-dark-text3">{procedure.description || row.Description}</p>}
          <div className="mt-3 text-[10px] font-medium text-dark-text2">{stepCount} workflow step{stepCount === 1 ? "" : "s"} · {subtaskCount} subtask{subtaskCount === 1 ? "" : "s"}</div>
          <div className="mt-auto flex items-center gap-2 border-t border-dark-border pt-4"><span className="grid h-7 w-7 place-items-center rounded-full bg-indigo-500/10 text-[9px] font-bold uppercase text-indigo-300">{owner.slice(0, 1)}</span><span className="min-w-0 flex-1 truncate text-[10px] text-dark-text3">Overseen by <strong className="text-dark-text2">{owner}</strong></span><span className="grid h-7 w-7 place-items-center rounded-full bg-indigo-500/10 text-indigo-300">→</span></div>
        </button>
        <div className="flex justify-end border-t border-dark-border px-4 py-2"><button type="button" onClick={() => onOpenTags(row)} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/10"><Tags size={11} />Tags</button></div>
      </article>;
    })}
    {!rows.length && <div className="col-span-full grid min-h-48 place-items-center rounded-xl border border-dashed border-dark-border text-xs text-dark-text3">No procedures match the current filters.</div>}
  </div>;
}

function SopProcedureSidebar({ row, onOpenTab }: { row: Record<string, string>; onOpenTab: (tabId: string) => void }) {
  const procedure = sopLibraryProcedure(row);
  const steps = procedure.steps || [];
  const owner = procedure.owner || procedure.source?.owner || row.Owner || "Unassigned";
  const checker = procedure.checker || procedure.source?.checker || row["Spot Checker"] || "No supporting reviewer listed";
  const agent = /wholesale/i.test(procedure.department || row.Department) ? "Wholesale operations agent" : "Retail support agent";
  return <aside className="h-fit space-y-4">
    <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
      <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-dark-text3">Who does the work</div>
      <div className="mt-3 rounded-lg bg-indigo-500/10 px-3 py-2 text-[11px] font-semibold text-indigo-300">{agent}</div>
      <p className="mt-3 text-[10px] leading-5 text-dark-text3">Prepares and executes digital steps within approved rules.</p>
      <div className="mt-4 border-t border-dark-border pt-4">
        <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-dark-text3">Accountable oversight</div>
        <div className="mt-3 flex items-center gap-2"><span className="grid h-8 w-8 place-items-center rounded-full bg-indigo-500/10 text-[10px] font-bold uppercase text-indigo-300">{owner.slice(0, 1)}</span><div><div className="text-xs font-bold text-dark-text">{owner}</div><div className="text-[9px] text-dark-text3">Recommended process owner</div></div></div>
        <p className="mt-3 text-[10px] leading-5 text-dark-text3">{checker}</p>
        <p className="mt-1 text-[9px] text-dark-text3">Validation &amp; supporting review</p>
        <div className="mt-4 grid gap-2"><button type="button" onClick={() => onOpenTab("builtin-work")} className="rounded-lg border border-indigo-500 px-3 py-2 text-[10px] font-bold text-indigo-300 hover:bg-indigo-500/10">Edit assignments</button><button type="button" onClick={() => onOpenTab("sop-source-notes")} className="rounded-lg border border-dark-border px-3 py-2 text-[10px] font-semibold text-dark-text2 hover:border-indigo-500/40 hover:text-indigo-300">Policies &amp; source links &#8599;</button></div>
      </div>
    </section>
    <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><div className="text-[10px] font-bold uppercase tracking-[0.12em] text-dark-text3">At a glance</div>{[["Cadence", procedure.frequency || row.Frequency || "Not provided"], ["Workflow", `${steps.length} steps`], ["Subtasks", String(procedure.subtasks?.length || 0)], ["SOP ID", procedure.id || row["Procedure ID"] || "Not provided"]].map(([label, value]) => <div key={label} className="flex justify-between gap-3 border-b border-dark-border py-2 text-[10px] last:border-0"><span className="text-dark-text3">{label}</span><span className="text-right font-semibold text-dark-text2">{value}</span></div>)}</section>
    <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><div className="text-[10px] font-bold uppercase tracking-[0.12em] text-dark-text3">Human handoff</div><p className="mt-2 text-[10px] leading-5 text-dark-text3">Physical work and live calls remain human tasks. Money, inventory, publication and campaigns require the approved authorization gate.</p></section>
  </aside>;
}

function SopProcedureTabShell({ row, onOpenTab, children }: { row: Record<string, string>; onOpenTab: (tabId: string) => void; children: React.ReactNode }) {
  return <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_280px]"><div className="min-w-0">{children}</div><SopProcedureSidebar row={row} onOpenTab={onOpenTab} /></div>;
}

function SopProcedureWorkflow({ row }: { row: Record<string, string> }) {
  const procedure = sopLibraryProcedure(row);
  const steps = procedure.steps || [];
  const titles = procedure.stepTitles || [];
  const quickSteps = procedure.quickSteps || [];
  const owner = procedure.owner || procedure.source?.owner || row.Owner || "Unassigned";
  const [mode, setMode] = useState<"quick" | "visual">("quick");
  const actorFor = (step: string) => /call|phone|physic|warehouse|pick|pack|inspect|count/i.test(step) ? "Human-led" : "AI-led";
  return <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border bg-dark-bg2 px-4 py-3 text-[11px] text-dark-text2"><div><strong className="text-dark-text">{steps.length} steps.</strong> {owner} oversees the process.<div className="mt-1 text-[10px] text-dark-text3">{procedure.checker || row["Spot Checker"] || "No validator listed"} · validation / supporting review</div></div><span className="rounded-lg bg-indigo-500/10 px-3 py-2 text-[10px] font-semibold text-indigo-300">{procedure.guideCount ? `${procedure.guideCount} screen guides` : "Visual routes available"}</span></div>
      <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-[11px] font-bold text-indigo-400">How to complete this SOP</h3><div className="inline-flex rounded-lg border border-dark-border bg-dark-bg2 p-1"><button type="button" onClick={() => setMode("quick")} className={`rounded-md px-3 py-1.5 text-[10px] font-bold ${mode === "quick" ? "bg-indigo-500/15 text-indigo-300" : "text-dark-text3"}`}>Quick steps</button><button type="button" onClick={() => setMode("visual")} className={`rounded-md px-3 py-1.5 text-[10px] font-bold ${mode === "visual" ? "bg-indigo-500/15 text-indigo-300" : "text-dark-text3"}`}>Visual guide</button></div></div>
      <ol className="space-y-4">{steps.map((step, index) => {
        const quick = quickSteps[index];
        return <li key={`${index}:${titles[index] || step}`} className="grid grid-cols-[32px_minmax(0,1fr)] gap-3"><span className="grid h-8 w-8 place-items-center rounded-full bg-indigo-500/10 text-[11px] font-bold text-indigo-300">{index + 1}</span><article className="min-w-0 border-b border-dark-border pb-4"><div className="flex flex-wrap items-start justify-between gap-2"><h4 className="text-xs font-bold text-dark-text">{titles[index] || `Step ${index + 1}`}</h4><span className="rounded-md bg-indigo-500/10 px-2 py-1 text-[9px] font-semibold text-indigo-300">{actorFor(step)}</span></div>{quick && <div className="mt-2 flex flex-wrap items-center gap-2"><span className="rounded-md border border-dark-border bg-dark-bg2 px-2 py-1 text-[9px] font-semibold text-dark-text2">{quick.app}</span><span className="text-[9px] text-dark-text3">{quick.path}</span></div>}<p className="mt-3 whitespace-pre-wrap text-[11px] leading-5 text-dark-text2">{mode === "quick" && quick?.brief ? quick.brief : step}</p>{mode === "visual" && <div className="mt-3 rounded-lg border border-dashed border-indigo-500/30 bg-indigo-500/[0.04] p-3 text-[10px] leading-5 text-dark-text3">{quick?.app && quick?.path ? `Open ${quick.app}, then follow ${quick.path}.` : "Follow the documented route for this step."}</div>}<details className="mt-3 text-[10px]"><summary className="cursor-pointer font-semibold text-dark-text3 hover:text-dark-text2">Full instructions & checks</summary><p className="mt-2 whitespace-pre-wrap leading-5 text-dark-text2">{step}</p></details></article></li>;
      })}</ol>
      <details className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><summary className="cursor-pointer text-[11px] font-bold text-dark-text">Required inputs & service setup</summary><p className="mt-3 text-[11px] leading-5 text-dark-text2">{procedure.inputs || "No required inputs are recorded."}</p><div className="mt-3 rounded-lg bg-dark-bg3 p-3"><strong className="text-[10px] text-dark-text">Services / workspace</strong><p className="mt-1 text-[10px] leading-5 text-dark-text3">{procedure.systems || "No services are recorded."}</p></div></details>
      <div className="flex gap-3 rounded-xl border border-indigo-500/25 bg-indigo-500/[0.06] p-4"><Shield size={17} className="shrink-0 text-indigo-400" /><div><h4 className="text-[11px] font-bold text-dark-text">Verify the result before closing.</h4><p className="mt-1 text-[10px] leading-5 text-dark-text3">Keep the approval, system receipt and reviewer’s pass/fail result.</p></div></div>
  </div>;
}

function SopProcedureSubtasks({ row }: { row: Record<string, string> }) {
  const procedure = sopLibraryProcedure(row);
  const subtasks = procedure.subtasks || [];
  return <div><h3 className="text-[11px] font-bold text-indigo-400">The subtask outline</h3><p className="mt-2 text-[10px] leading-5 text-dark-text3">Expand a subtask to see its source description and the workflow steps that explain how to complete it.</p><div className="mt-4 space-y-2">{subtasks.map((subtask, index) => <details key={`${subtask.name}:${index}`} className="rounded-xl border border-dark-border bg-dark-bg2"><summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3"><span className="text-[10px] font-bold text-indigo-400">{String(index + 1).padStart(2, "0")}</span><span className="flex-1 text-[11px] font-bold text-dark-text">{subtask.name || `Subtask ${index + 1}`}</span>{subtask.frequency && <span>{renderSopTemplateCell(subtask.frequency, "Frequency")}</span>}</summary><div className="border-t border-dark-border px-4 py-4"><p className="text-[11px] leading-5 text-dark-text2">{subtask.description || "The source names this subtask without detailed instructions. Use the linked workflow steps below."}</p><div className="mt-4 text-[10px] font-bold text-dark-text3">How to complete it</div><ol className="mt-2 space-y-2">{(subtask.workflowSteps || []).map(stepIndex => { const quick = procedure.quickSteps?.[stepIndex]; const full = procedure.steps?.[stepIndex]; return <li key={stepIndex} className="rounded-lg bg-dark-bg3 p-3 text-[10px] leading-5 text-dark-text2"><strong>Workflow step {stepIndex + 1}:</strong> {[quick?.app, quick?.path, quick?.brief].filter(Boolean).join(" → ") || procedure.stepTitles?.[stepIndex] || "See workflow"}{full && <details className="mt-2"><summary className="cursor-pointer font-semibold text-indigo-300">Full instructions</summary><p className="mt-2 whitespace-pre-wrap text-dark-text3">{full}</p></details>}</li>; })}</ol><div className="mt-4 rounded-lg border border-dark-border bg-dark-bg p-3 text-[10px] leading-5 text-dark-text3"><strong className="text-dark-text2">Accountable oversight:</strong> {procedure.owner || row.Owner}<br /><strong className="text-dark-text2">Validation / supporting review:</strong> {procedure.checker || row["Spot Checker"]}<br /><strong className="text-dark-text2">Subtask point person:</strong> {subtask.owner || procedure.owner || row.Owner}<br /><strong className="text-dark-text2">Subtask reviewer:</strong> {subtask.checker || procedure.checker || row["Spot Checker"]}</div></div></details>)}{!subtasks.length && <div className="rounded-xl border border-dashed border-dark-border p-8 text-center text-xs text-dark-text3">No separate source subtasks. The workflow provides the full execution sequence.</div>}</div></div>;
}

function SopProcedureApproval({ row }: { row: Record<string, string> }) {
  const procedure = sopLibraryProcedure(row);
  const owner = procedure.owner || row.Owner || "Unassigned";
  const checker = procedure.checker || row["Spot Checker"] || "Unassigned";
  return <div><h3 className="text-[11px] font-bold text-indigo-400">Authorization → execution → validation</h3><div className="mt-4 space-y-3"><section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><h4 className="flex items-center gap-2 text-[11px] font-bold text-dark-text"><UserRound size={14} className="text-indigo-400" />Who authorizes the work?</h4><p className="mt-3 text-[11px] text-dark-text2"><strong>Accountable owner: {owner}</strong></p><ul className="mt-3 list-disc space-y-2 pl-5 text-[10px] leading-5 text-dark-text3"><li>{procedure.gate || row["Approval Gate"] || "Approval requirements are not recorded."}</li><li>No approval by silence. If the approver is unavailable, use the confirmed backup; otherwise keep the affected action on hold.</li></ul></section><section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><h4 className="flex items-center gap-2 text-[11px] font-bold text-dark-text"><Shield size={14} className="text-indigo-400" />What must the reviewer check?</h4><p className="mt-3 text-[11px] text-dark-text2"><strong>Validator / supporting review: {checker}</strong></p><p className="mt-3 whitespace-pre-wrap text-[10px] leading-5 text-dark-text3">{procedure.validate || row.Validation || "No validation guidance is recorded."}</p><p className="mt-2 text-[10px] leading-5 text-dark-text3">Check source-system records and receipts, not only the summary. Keep human or physical confirmations attached where relevant.</p></section><section className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-4"><h4 className="text-[11px] font-bold text-amber-300">When should the AI stop?</h4><p className="mt-3 whitespace-pre-wrap text-[10px] leading-5 text-dark-text2">{procedure.stop || row["Stop Conditions"] || "No stop conditions are recorded."}</p><p className="mt-2 text-[10px] leading-5 text-dark-text3">Keep affected work blocked with a named owner and next review time. Do not repeat uncertain payments, labels, orders or messages.</p></section><section className="rounded-xl border border-dark-border bg-dark-bg2 p-4"><h4 className="text-[11px] font-bold text-dark-text">Evidence to keep</h4><ul className="mt-3 list-disc space-y-2 pl-5 text-[10px] leading-5 text-dark-text3"><li>Run ID, SOP/version, original record and source timestamps.</li><li>Policy used, proposed and actual values, approval scope and time.</li><li>System receipt, transaction, import or message ID and physical evidence.</li><li>Validator, pass/fail result, unresolved issue and next action owner.</li></ul></section></div></div>;
}

function SopProcedureSourceNotes({ row }: { row: Record<string, string> }) {
  const procedure = sopLibraryProcedure(row);
  const subtasks = procedure.subtasks || [];
  return <div><h3 className="text-[11px] font-bold text-indigo-400">Workbook context</h3><p className="mt-2 text-[10px] leading-5 text-dark-text3">Workbook context reflects the current staffing source. Dashboard work notes remain separate from the original source.</p><section className="mt-4 rounded-xl border border-dark-border bg-dark-bg2 p-4 text-[10px] leading-5 text-dark-text2"><strong>Tab:</strong> {procedure.department || row.Department || "Not provided"}<br /><strong>Main process row:</strong> {procedure.source?.row || row["Sheet Row"] || "Not provided"}<br /><strong>Workbook owner:</strong> {procedure.source?.owner || procedure.owner || row.Owner || "Not assigned"}<br /><strong>Workbook checker:</strong> {procedure.source?.checker || procedure.checker || row["Spot Checker"] || "Not assigned"}<br /><strong>Source cadence:</strong> {procedure.frequency || row.Frequency || "Not provided"}</section>{subtasks.length > 0 && <div className="mt-4 overflow-x-auto rounded-xl border border-dark-border"><ColorableTable id="CustomPageRenderer-5"><table className="w-full min-w-[620px] text-xs"><thead className="bg-dark-bg2 text-dark-text3"><tr><th className="px-2 py-2.5 text-left">Subtask / row</th><th className="px-2 py-2.5 text-left">Owner</th><th className="px-2 py-2.5 text-left">Checker</th></tr></thead><tbody>{subtasks.map((subtask, index) => <tr key={`${subtask.name}:${index}`} className="border-t border-dark-border/50 h-10"><td className="px-2 py-2 text-dark-text2"><strong>{subtask.name || `Subtask ${index + 1}`}</strong>{subtask.row && <div className="text-dark-text3">Row {subtask.row}</div>}</td><td className="px-2 py-2 text-dark-text2">{subtask.owner || "Not specified"}</td><td className="px-2 py-2 text-dark-text2">{subtask.checker || "Not specified"}</td></tr>)}</tbody></table></ColorableTable></div>}<section className="mt-4 rounded-xl border border-dark-border bg-dark-bg2 p-4"><h4 className="text-[11px] font-bold text-dark-text">Configuration comes before autonomy.</h4><p className="mt-2 text-[10px] leading-5 text-dark-text3">Confirm tenant URLs, menu availability, permissions, provider configuration and policy limits. The workbook does not establish verified authority limits.</p></section><details className="mt-4 rounded-xl border border-dark-border bg-dark-bg2 p-4"><summary className="cursor-pointer text-[11px] font-bold text-dark-text">Systems and required inputs</summary><div className="mt-3 grid gap-3 md:grid-cols-2"><div><div className="text-[10px] font-bold text-dark-text3">Systems</div><p className="mt-1 whitespace-pre-wrap text-[10px] leading-5 text-dark-text2">{procedure.systems || row.Systems || "Not provided"}</p></div><div><div className="text-[10px] font-bold text-dark-text3">Required inputs</div><p className="mt-1 whitespace-pre-wrap text-[10px] leading-5 text-dark-text2">{procedure.inputs || row.Inputs || "Not provided"}</p></div></div></details></div>;
}

function SopStatusSummary({ rows }: { rows: Array<Record<string, string>> }) {
  const children = rows.flatMap(row => {
    try { return JSON.parse(row["_SOP Children"] || "[]") as Array<Record<string, string>>; } catch { return []; }
  });
  const allRows = [...rows, ...children];
  const count = (status: string) => allRows.filter(row => String(row.Today || "open").toLocaleLowerCase() === status).length;
  const cards = [
    ["Daily today", allRows.length, "border-indigo-500/30 bg-indigo-500/10 text-indigo-200"],
    ["In Progress", count("in_progress"), "border-amber-500/30 bg-amber-500/10 text-amber-200"],
    ["Done", count("done"), "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"],
    ["Pending", count("open") + count("on_hold"), "border-slate-500/30 bg-slate-500/10 text-slate-200"],
  ] as const;
  return <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">{cards.map(([label, value, tone]) => <div key={label} className={`rounded-xl border px-4 py-3 ${tone}`}><div className="text-[9px] font-bold uppercase tracking-wide opacity-80">{label}</div><div className="mt-1 text-xl font-bold tabular-nums">{value.toLocaleString()}</div></div>)}</div>;
}

const klaviyoNumber = (value: string | undefined) => {
  const parsed = Number(String(value || "").replace(/[$,%\s]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
};

function klaviyoHierarchy(rows: Array<Record<string, string>>, expandedGroups: Set<string>) {
  const groups = new Map<string, Array<Record<string, string>>>();
  rows.forEach(row => {
    const label = (row.Parent || row.Attribute || "").trim();
    const key = label.toLocaleLowerCase();
    if (!key) return;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  });
  const emitted = new Set<string>();
  const result: Array<Record<string, string>> = [];
  rows.forEach(row => {
    const label = (row.Parent || row.Attribute || "").trim();
    const key = label.toLocaleLowerCase();
    const children = key ? groups.get(key) || [] : [];
    if (children.length < 2) {
      result.push(row);
      return;
    }
    if (emitted.has(key)) return;
    emitted.add(key);
    const sum = (header: string) => children.reduce((total, child) => total + klaviyoNumber(child[header]), 0);
    const delivered = sum("Delivered");
    const rate = (countHeader: string, fallbackHeader: string) => {
      const count = sum(countHeader);
      if (delivered > 0 && count > 0) return String(count / delivered * 100);
      return String(children.reduce((total, child) => total + klaviyoNumber(child[fallbackHeader]), 0) / children.length);
    };
    const commonValue = (header: string) => {
      const values = Array.from(new Set(children.map(child => child[header]).filter(Boolean)));
      return values.length === 1 ? values[0] : "Mixed";
    };
    const groupId = `klaviyo-group:${key}`;
    result.push({
      ...children[0],
      _row_id: groupId,
      _klaviyo_group: "true",
      _klaviyo_group_key: key,
      Attribute: label,
      Message: `${children.length} messages`,
      Type: commonValue("Type"),
      Status: commonValue("Status"),
      "Sent Date": children.map(child => child["Sent Date"] || "").sort().at(-1) || "",
      Delivered: String(delivered),
      "Open Rate": rate("Opened", "Open Rate"),
      "Click Rate": rate("Clicked", "Click Rate"),
      Unsub: rate("Unsubscribed", "Unsub"),
      Revenue: String(sum("Revenue")),
      Bounced: String(sum("Bounced")),
      Spam: String(sum("Spam")),
      Skipped: String(sum("Skipped")),
    });
    if (expandedGroups.has(key)) result.push(...children.map(child => ({ ...child, _klaviyo_depth: "1", _klaviyo_group_key: key })));
  });
  return result;
}

function productFromTemplateRow(row: Record<string, string>): Product {
  const numberValue = (name: string) => {
    const parsed = Number(String(row[name] || "").replace(/[$,%]/g, ""));
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const product: Record<string, unknown> = {
    style_number: row["Style Number"] || "",
    vendor: row.Vendor || "",
    image_url: row.Image || "",
    first_image_url: row.Image || "",
    current_target_tags: row.Tags || "",
    other_tags: "",
    listing_notes: row["Listing Notes"] || row.Notes || "",
    total_inventory: numberValue("Stock") || numberValue("TDO Inventory"),
    tdo_price: numberValue("TDO Price") || numberValue("Retail"),
    units_sold_30d: numberValue("Sold"),
    merch_sold_30: numberValue("Retail Sold"),
    pageviews_30d: numberValue("Views"),
    return_rate_30d: numberValue("Return"),
    returns_30d: numberValue("Return No"),
    google_shopping_label_0: row["Google Label 0"] || "",
    custom_google_label: row["Google Label 0"] || "",
  };
  (["TDO", "WDO", "KOS", "IM"] as const).forEach(label => {
    const key = label.toLocaleLowerCase();
    product[`${key}_product_id`] = row[`${label} Product ID`] || "";
    product[`${key}_store_link`] = row[`${label} Product URL`] || "";
    product[`${key}_admin_link`] = row[`${label} Admin URL`] || "";
    product[`${key}_status`] = row[`${label} Status`] || "";
    product[`${key}_price`] = numberValue(`${label} Price`);
    product[`${key}_compare_at`] = numberValue(`${label} Compare At`);
    product[`${key}_inventory`] = numberValue(`${label} Inventory`);
  });
  (["Faire", "Faire IM"] as const).forEach(label => {
    const key = label === "Faire" ? "faire" : "faire_im";
    product[`${key}_status`] = row[`${label} Status`] || "";
    product[`${key}_price`] = numberValue(`${label} Price`);
    product[`${key}_compare_at`] = numberValue(`${label} Compare At`);
    product[`${key}_inventory`] = numberValue(`${label} Inventory`);
  });
  return product as unknown as Product;
}

export type CustomPageRendererProps = { pageId?: string; embedded?: boolean; titleOverride?: string; connectionOnly?: boolean; connectionKinds?: Array<"sheet" | "api" | "webhook">; auth?: ReturnType<typeof useAuth> };

export const CustomPageRenderer: React.FC<CustomPageRendererProps> = props => {
  const { id: routeId } = useParams<{ id: string }>();
  // Each page owns its tabs, filters, drafts and in-flight requests.
  return <GenericCustomPageRenderer key={props.pageId || routeId} {...props} />;
};

const GenericCustomPageRenderer: React.FC<CustomPageRendererProps> = ({ pageId, embedded = false, titleOverride, connectionOnly = false, connectionKinds, auth }) => {
  const { id: routeId } = useParams<{ id: string }>();
  const id = pageId || routeId;
  const activeTabStorageKey = id ? `custom-page:${id}:active-tab` : "";
  const navigate = useNavigate();
  const cacheUserScope = customPageCacheUserScope(auth?.user?.id);
  const [initialCache] = useState(() => {
    const activeTab = readInitialCustomPageTab(id, connectionOnly);
    const data = connectionOnly ? null : readOrderPageDataCache(id, cacheUserScope, activeTab);
    return {
      activeTab,
      data,
      workspace: data ? readOrderPageWorkspaceCache(id, cacheUserScope) : null,
    };
  });
  const initialCachePendingRef = useRef(true);
  const lastCachedOrderDataRef = useRef<CustomPageData | null>(initialCache.data);
  const lastCachedOrderWorkspaceRef = useRef<CustomPageWorkspace | null>(initialCache.workspace);
  const [data, setData] = useState<CustomPageData | null>(initialCache.data);
  const [pageShell, setPageShell] = useState<CustomPageShell | null>(() => readCustomPageShell(id));
  const [loading, setLoading] = useState(!initialCache.data);
  const [error, setError] = useState("");
  const [syncNotice, setSyncNotice] = useState("");
  const [refreshWarning, setRefreshWarning] = useState(initialCache.data?.warning ? "Refresh failed · showing the last successful data." : "");

  const [providerConnections, setProviderConnections] = useState<ProviderConnection[]>([]);
  const [syncState, setSyncState] = useState<Record<SyncGroup, { running: boolean; rows: number; error: string }>>({
    shopify: { running: false, rows: 0, error: "" }, ga4: { running: false, rows: 0, error: "" },
    sheet: { running: false, rows: 0, error: "" }, other: { running: false, rows: 0, error: "" },
  });
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(() => initialCache.data?.last_successful_refresh ? new Date(initialCache.data.last_successful_refresh) : null);
  const [activeTab, setActiveTab] = useState(initialCache.activeTab);
  const [oosStatusTab, setOosStatusTab] = useState("all");
  const [searchInput, setSearchInput] = useState(() => new URLSearchParams(window.location.search).get("search") || "");
  const ordersLayout = React.useContext(OrdersToolbarContext)?.productLayout;
  const [tableFiltersTarget, setTableFiltersTarget] = useState<HTMLDivElement | null>(null);
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get("search") || "");
  const [columnFilters, setColumnFilters] = useState<Record<string, string>>({});
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>({});
  const [columnMenuOrder, setColumnMenuOrder] = useState<string[]>([]);
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [expandedKlaviyoGroups, setExpandedKlaviyoGroups] = useState<Set<string>>(() => new Set());
  const [expandedAdsRows, setExpandedAdsRows] = useState<Set<string>>(() => new Set());
  const klaviyoImageResolver = useRef<(name: string) => string | null>(() => null);
  const [klaviyoImageVersion, setKlaviyoImageVersion] = useState(0);
  const [detailRow, setDetailRow] = useState<Record<string, string> | null>(null);
  const [adsParents, setAdsParents] = useState<Array<Record<string, string>>>([]);
  const [collectionImagePreview, setCollectionImagePreview] = useState<{ imageUrl: string; collectionName: string } | null>(null);
  const detailRowRef = useRef<Record<string, string> | null>(null);
  const { names: headerNames, rename: renameHeader } = useHeaderNames(`custom-page:${id}:${activeTab}`);
  const [workspace, setWorkspace] = useState<CustomPageWorkspace>(() => initialCache.workspace || emptyCustomPageWorkspace());
  const displayColumnOverrides = useMemo(() => Object.fromEntries(
    [...new Set([...Object.keys(workspace.column_overrides || {}), ...Object.keys(headerNames)])].map(column => [column, { ...workspace.column_overrides?.[column], headerLabel: headerNames[column] }]),
  ), [workspace.column_overrides, headerNames]);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(Boolean(initialCache.workspace));
  const workspaceCacheAvailableRef = useRef(Boolean(initialCache.workspace));
  const [reachOutUsers, setReachOutUsers] = useState<Array<{ id: number; name: string; email: string }>>([]);
  const [reachOutUsersLoaded, setReachOutUsersLoaded] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [dataSourceEditorOpen, setDataSourceEditorOpen] = useState(false);
  const [configurationVersion, setConfigurationVersion] = useState(0);
  const [deletePageOpen, setDeletePageOpen] = useState(false);
  const [deletePageBusy, setDeletePageBusy] = useState(false);
  const [deletePageError, setDeletePageError] = useState("");
  const [deleteColumnBusy, setDeleteColumnBusy] = useState(false);
  const [columnsMenuDeleteTargets, setColumnsMenuDeleteTargets] = useState<string[]>([]);
  const [columnsMenuDeleteOpen, setColumnsMenuDeleteOpen] = useState(false);
  const [columnEditor, setColumnEditor] = useState<{ originalName: string; name: string; type: CustomColumnType; options: string; required: boolean; filterable: boolean } | null>(null);
  const [columnEditorSaving, setColumnEditorSaving] = useState(false);
  const [columnEditorError, setColumnEditorError] = useState("");
  const [columnsByTab, setColumnsByTab] = useState<Record<string, string[]>>({});
  const [collectionPresetColumns, setCollectionPresetColumns] = useState<CollectionPresetColumn[]>([]);
  const [hasCollectionAnalytics, setHasCollectionAnalytics] = useState(false);
  const [hasProductAnalytics, setHasProductAnalytics] = useState(false);
  const [analyticsWindow, setAnalyticsWindow] = useState<7 | 14 | 30 | 60 | 90 | 365>(30);
  const [customizationSaving, setCustomizationSaving] = useState(false);
  const [customizationOpening, setCustomizationOpening] = useState(false);
  const [rowEditor, setRowEditor] = useState<{ rowId?: string; values: Record<string, string> } | null>(null);
  const [rowSaving, setRowSaving] = useState(false);
  const [rowError, setRowError] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importSheetUrl, setImportSheetUrl] = useState("");
  const [importTabName, setImportTabName] = useState("Sheet1");
  const [importTabs, setImportTabs] = useState<string[]>([]);
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState("");
  const [importResult, setImportResult] = useState("");
  const [exporting, setExporting] = useState(false);
  const [skipImportDuplicates, setSkipImportDuplicates] = useState(true);
  const [inlineDrafts, setInlineDrafts] = useState<Record<string, Record<string, string>>>({});
  const [inlineSaving, setInlineSaving] = useState(false);
  const [inlineError, setInlineError] = useState("");
  const [detailTab, setDetailTab] = useState("overview");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [addColumnOpen, setAddColumnOpen] = useState(false);
  const [columnColorValue, setColumnColorValue] = useState<string | null>(null);
  const [columnColorTarget, setColumnColorTarget] = useState<"color" | "pillColor" | "textColor">("pillColor");
  const [activeColumnPicker, setActiveColumnPicker] = useState<{ column: string; type: "color" } | null>(null);
  const [productStore, setProductStore] = useState("all");
  const [sortCol, setSortCol] = useState<string>();
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const auditClientSort = (data?.data_source_id || pageShell?.data_source_id || data?.template_type || pageShell?.template_type) === "audit";
  const requestSortCol = auditClientSort ? undefined : sortCol;
  const requestSortDir = auditClientSort ? "asc" : sortDir;
  const requestAnalyticsWindow = analyticsWindow;
  const defaultsAppliedFor = useRef<string | null>(null);
  const skipNextFetch = useRef(false);
  const sourceTypeRef = useRef<CustomPageData["source_type"] | null>(initialCache.data?.source_type || null);
  const knownSourceType = sourceTypeRef.current || data?.source_type || pageShell?.source_type;
  const sourceQueryTab = activeTab === "connection" || activeTab === "sync"
    ? (knownSourceType === "sheet" ? "all" : "database")
    : knownSourceType === "sheet" || activeTab.startsWith("connection-") ? activeTab : "database";
  const orderSourceActive = (data?.data_source_id || pageShell?.data_source_id || data?.template_type || pageShell?.template_type) === "order";
  const columnMenuOrderRef = useRef<string[]>([]);

  useEffect(() => { columnMenuOrderRef.current = columnMenuOrder; }, [columnMenuOrder]);
  useEffect(() => {
    if ((data?.data_source_id || pageShell?.data_source_id || data?.template_type || pageShell?.template_type) !== "klaviyo") return;
    let cancelled = false;
    void import("../lib/campaignImages").then(module => {
      if (cancelled) return;
      klaviyoImageResolver.current = name => module.getCampaignImage("klaviyo", name);
      setKlaviyoImageVersion(current => current + 1);
    });
    return () => { cancelled = true; };
  }, [data?.data_source_id, data?.template_type, pageShell?.data_source_id, pageShell?.template_type]);

  const dataRequestRevision = useRef(0);
  useEffect(() => () => { dataRequestRevision.current += 1; }, []);
  const fetchData = useCallback(async (forceRefresh = false, silent = false) => {
    if (!id) return;
    const requestRevision = ++dataRequestRevision.current;
    if (!silent) { setLoading(true); setError(""); setSyncNotice(""); }
    try {
      const sourceId = sourceQueryTab !== "database" && sourceQueryTab !== "all" && sourceQueryTab !== "connection" ? sourceQueryTab : undefined;
      const savedFilters = defaultsAppliedFor.current === id ? columnFilters : undefined;
      const activeSourceId = data?.data_source_id || pageShell?.data_source_id || data?.template_type || pageShell?.template_type;
      const oosStatus = activeSourceId === "oos" && !["sync", "connection"].includes(activeTab) ? OOS_STATUS_BY_TAB[oosStatusTab] : "";
      const sourceFilters = oosStatus ? { ...(savedFilters || {}), Status: oosStatus } : savedFilters;
      const useLocalOrderQuery = activeSourceId === "order";
      const adsRecordType = activeSourceId === "ads"
        ? ({ overview: "ads", conversions: "conversions", "order-tracking": "order-tracking" } as Record<string, string>)[activeTab]
        : undefined;
      const sopSourceFilter: Record<string, string> | undefined = activeSourceId === "sop"
        ? activeTab === "all_departments"
          ? { "_SOP Source": "Departments" }
          : activeTab === "main_all"
            ? { "_SOP Source": "Main", "Level": "Procedure" }
          : activeTab === "first_overview"
            ? undefined
            : ["listings", "wholesale_cs", "custom_tasks"].includes(activeTab) || activeTab.startsWith("dept_") || activeTab.startsWith("new_overview_") || activeTab.startsWith("main_")
              ? { "_SOP Tab": activeTab }
              : undefined
        : undefined;
      const requestFilters = adsRecordType
        ? { ...(sourceFilters || {}), "_Ads Record Type": adsRecordType }
        : sopSourceFilter
          ? { ...(sourceFilters || {}), ...sopSourceFilter }
          : sourceFilters;
      const response = await api.customPages.getData(id, {
        source_id: sourceId,
        search: useLocalOrderQuery ? undefined : search,
        page: useLocalOrderQuery ? 1 : page,
        limit: useLocalOrderQuery ? 500 : pageSize,
        sort_col: useLocalOrderQuery ? undefined : requestSortCol,
        sort_dir: useLocalOrderQuery ? undefined : requestSortDir,
        filters: useLocalOrderQuery ? undefined : requestFilters,
        date_from: useLocalOrderQuery ? undefined : dateFrom || undefined,
        date_to: useLocalOrderQuery ? undefined : dateTo || undefined,
        product_store: useLocalOrderQuery ? "all" : productStore,
        analytics_window: useLocalOrderQuery ? undefined : requestAnalyticsWindow,
        refresh: forceRefresh,
      });
      if (requestRevision !== dataRequestRevision.current) return;
      sourceTypeRef.current = response.source_type;
      if (activeTab === "all" && response.source_type === "sheet" && response.data_source_id !== "order" && response.sources.length) {
        try { sessionStorage.setItem(`custom-page:${id}:active-tab`, response.sources[0].id); } catch { /* Browser storage is optional. */ }
        setActiveTab(response.sources[0].id);
        setPage(1);
        return;
      }
      const orderedResponse = getCustomPageTemplateCapabilities(response.data_source_id || response.template_type).cellRenderer === "collection"
        ? {
            ...response,
            headers: orderCollectionColumns(response.headers),
            database_config: response.database_config ? {
              ...response.database_config,
              columns: orderCollectionColumns(response.database_config.columns, column => column.name),
            } : null,
          }
        : response;
      setData(orderedResponse);
      if (response.data_source_id === "order") setRefreshWarning(response.warning ? "Refresh failed · showing the last successful data." : "");
      if (defaultsAppliedFor.current !== id) {
        defaultsAppliedFor.current = id;
        const defaults = response.filter_config?.default_filters || {};
        if (Object.keys(defaults).length) {
          skipNextFetch.current = true;
          setColumnFilters(defaults);
        }
      }
      setLastRefreshed(response.data_source_id === "order" ? (response.last_successful_refresh ? new Date(response.last_successful_refresh) : null) : new Date());
      setVisibleColumns(previous => Object.fromEntries(orderedResponse.headers.map(header => [header, previous[header] ?? true])));
      setColumnMenuOrder(previous => [...previous.filter(header => orderedResponse.headers.includes(header)), ...orderedResponse.headers.filter(header => !previous.includes(header))]);
    } catch (requestError: any) {
      if (requestRevision !== dataRequestRevision.current) return;
      if (!embedded && requestError?.status === 404 && requestError?.message === "Custom page not found") {
        try { sessionStorage.removeItem(`custom-page:${id}:shell`); } catch { /* Browser storage is optional. */ }
        clearOrderPageCache(id, cacheUserScope);
        try {
          const remainingPages = (await api.customPages.list()).filter(page => page.id !== id);
          navigate(remainingPages[0] ? `/custom-page/${remainingPages[0].id}` : "/", { replace: true });
        } catch {
          navigate("/", { replace: true });
        }
        return;
      }
      const failedOrderRefresh = (data?.data_source_id || pageShell?.data_source_id || data?.template_type || pageShell?.template_type) === "order" && Boolean(data);
      if (failedOrderRefresh) setRefreshWarning("Refresh failed · showing the last successful data.");
      else if (!silent) setError(requestError?.message || "Failed to load page data.");
    } finally {
      if (requestRevision === dataRequestRevision.current) setLoading(false);
    }
  }, [activeTab, cacheUserScope, configurationVersion, data?.data_source_id, data?.template_type, embedded, id, navigate, oosStatusTab, sourceQueryTab, search, page, pageSize, requestSortCol, requestSortDir, columnFilters, dateFrom, dateTo, productStore, requestAnalyticsWindow, pageShell?.data_source_id, pageShell?.template_type]);

  const connectionGroup = useCallback((connection: ProviderConnection): SyncGroup => {
    const providerId = String(connection.config?.provider_id || "");
    if (providerId.startsWith("shopify.")) return "shopify";
    if (providerId.startsWith("ga4.")) return "ga4";
    if (connection.kind === "sheet" || providerId.startsWith("google_sheets.")) return "sheet";
    return "other";
  }, []);
  const syncProviderGroup = useCallback(async (group: SyncGroup) => {
    if (!id) return;
    if (data?.source_type !== "database") { await fetchData(true); return; }
    setSyncState(current => ({ ...current, [group]: { running: true, rows: 0, error: "" } }));
    let completedRows = 0;
    try {
      const latestConnections = await api.customPages.listConnections(id) as ProviderConnection[];
      setProviderConnections(latestConnections);
      const connections = latestConnections.filter(connection => connection.enabled && connectionGroup(connection) === group);
      if (!connections.length) throw new Error("No enabled connection is available for this source.");
      for (const connection of connections) {
        const started = await api.customPages.startConnectionSync(id, connection.id);
        let lastRows = -1;
        while (true) {
          const run = await api.customPages.getConnectionRun(id, connection.id, started.id);
          const rows = Number(run.rows_read || 0);
          if (rows !== lastRows) {
            lastRows = rows;
            setSyncState(current => ({ ...current, [group]: { running: true, rows: completedRows + rows, error: "" } }));
            if (rows > 0) await fetchData(false, true);
          }
          if (run.status === "failed") throw new Error(run.error_message || `${connection.name} sync failed`);
          if (run.status === "success") { completedRows += rows; break; }
          await new Promise(resolve => window.setTimeout(resolve, 800));
        }
      }
      await fetchData(false, true);
      setSyncState(current => ({ ...current, [group]: { running: false, rows: completedRows, error: "" } }));
      setSyncNotice(`${group === "sheet" ? "Sheet" : group === "ga4" ? "GA4" : group === "shopify" ? "Shopify" : data?.data_source_id === "sop" ? "SOP" : "Other"} data synced.`);
    } catch (reason: any) {
      setSyncState(current => ({ ...current, [group]: { running: false, rows: completedRows, error: reason?.message || "Sync failed" } }));
    }
  }, [connectionGroup, data?.source_type, data?.template_type, fetchData, id]);

  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;
  const orderFetchKeyRef = useRef("");
  useEffect(() => {
    if (orderSourceActive) {
      const key = `${id || ""}:${sourceQueryTab}:${configurationVersion}`;
      const responseMatchesTab = data?.data_source_id === "order"
        && (["all", "connection", "sync"].includes(activeTab) ? !data.active_source_id : data.active_source_id === activeTab);
      if (!orderFetchKeyRef.current && responseMatchesTab) {
        orderFetchKeyRef.current = key;
        // Paint the session cache immediately, then validate it against the
        // server's last-good snapshot without triggering a Google Sheet sync.
        void fetchDataRef.current(false, true);
        return;
      }
      if (orderFetchKeyRef.current === key) return;
      orderFetchKeyRef.current = key;
      void fetchDataRef.current();
      return;
    }
    orderFetchKeyRef.current = "";
    if (skipNextFetch.current) { skipNextFetch.current = false; return; }
    void fetchData();
  }, [activeTab, configurationVersion, data?.active_source_id, data?.data_source_id, fetchData, id, orderSourceActive, sourceQueryTab]);
  useEffect(() => {
    if (!data?.id) return;
    try {
      const warningKey = `custom-page:${data.id}:creation-warning`;
      const warning = sessionStorage.getItem(warningKey);
      if (warning) {
        sessionStorage.removeItem(warningKey);
        setSyncNotice(`Page created. Initial sync needs attention: ${warning}`);
      }
    } catch { /* Browser storage is optional. */ }
  }, [data?.id]);
  useEffect(() => {
    const refreshAfterProviderSync = (event: Event) => {
      if ((event as CustomEvent<{ pageId?: string }>).detail?.pageId === id) void fetchData(false, true);
    };
    window.addEventListener(CUSTOM_PAGE_PROVIDER_SYNC_EVENT, refreshAfterProviderSync);
    return () => window.removeEventListener(CUSTOM_PAGE_PROVIDER_SYNC_EVENT, refreshAfterProviderSync);
  }, [fetchData, id]);
  useEffect(() => {
    if (!orderSourceActive || !data?.initial_sync_pending || deletePageBusy) return;
    let polling = false;
    const timer = window.setInterval(() => {
      if (polling || document.visibilityState !== "visible") return;
      polling = true;
      void fetchDataRef.current(false, true).finally(() => { polling = false; });
    }, 1_500);
    return () => window.clearInterval(timer);
  }, [data?.initial_sync_pending, deletePageBusy, id, orderSourceActive]);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput), 400);
    return () => window.clearTimeout(timer);
  }, [searchInput]);
  useEffect(() => {
    const useInitialCache = initialCachePendingRef.current;
    initialCachePendingRef.current = false;
    const restoredTab = useInitialCache ? initialCache.activeTab : readInitialCustomPageTab(id, connectionOnly);
    const restoredData = useInitialCache ? initialCache.data : connectionOnly ? null : readOrderPageDataCache(id, cacheUserScope, restoredTab);
    const restoredWorkspace = restoredData
      ? (useInitialCache ? initialCache.workspace : readOrderPageWorkspaceCache(id, cacheUserScope))
      : null;
    setData(restoredData);
    setPageShell(readCustomPageShell(id));
    setLoading(!restoredData);
    const initialOverrides = (() => {
      try {
        return JSON.parse(localStorage.getItem(`custom-page:${id}:column-overrides`) || "{}");
      } catch {
        return {};
      }
    })();
    setWorkspace(restoredWorkspace ? {
      ...emptyCustomPageWorkspace(),
      ...restoredWorkspace,
      column_overrides: restoredWorkspace.column_overrides && Object.keys(restoredWorkspace.column_overrides).length ? restoredWorkspace.column_overrides : initialOverrides,
      modal_field_sizes_by_source: restoredWorkspace.modal_field_sizes_by_source || {},
    } : {
      ...emptyCustomPageWorkspace(),
      column_overrides: initialOverrides,
    });
    setWorkspaceLoaded(Boolean(restoredWorkspace));
    workspaceCacheAvailableRef.current = Boolean(restoredWorkspace);
    lastCachedOrderDataRef.current = restoredData;
    lastCachedOrderWorkspaceRef.current = restoredWorkspace;
    const linkedSearch = new URLSearchParams(window.location.search).get("search") || "";
    setSearchInput(linkedSearch); setSearch(linkedSearch); setColumnFilters(restoredData?.filter_config?.default_filters || {}); setVisibleColumns({}); setColumnMenuOrder([]); setSelectedRowIds([]); setExpandedKlaviyoGroups(new Set());
    setPage(1); setPageSize(50); setDateFrom(""); setDateTo(""); setDatePickerOpen(false); setActiveColumnPicker(null); setColumnsMenuDeleteTargets([]); setColumnsMenuDeleteOpen(false); setProductStore("all"); setSortCol(undefined); setSortDir("asc"); setActiveTab(restoredTab); setLastRefreshed(restoredData?.last_successful_refresh ? new Date(restoredData.last_successful_refresh) : null); setDetailRow(null); setRefreshWarning(restoredData?.warning ? "Refresh failed · showing the last successful data." : ""); setRowEditor(null); setImportOpen(false); setInlineDrafts({}); setInlineError(""); setCustomizeOpen(false); setDeleteColumnBusy(false); setColumnsByTab({}); setHasCollectionAnalytics(false); setHasProductAnalytics(false); setAnalyticsWindow(30); setProviderConnections([]); setSyncState({ shopify: { running: false, rows: 0, error: "" }, ga4: { running: false, rows: 0, error: "" }, sheet: { running: false, rows: 0, error: "" }, other: { running: false, rows: 0, error: "" } }); setReachOutUsers([]); setReachOutUsersLoaded(false); defaultsAppliedFor.current = restoredData ? id || null : null; sourceTypeRef.current = restoredData?.source_type || null;
  }, [cacheUserScope, connectionOnly, id, initialCache]);
  useEffect(() => {
    if (!data) return;
    const storageKey = `custom-page:${data.id}:${activeTab}`;
    try {
      const remote = workspace.column_order_by_tab?.[activeTab];
      const saved: string[] = Array.isArray(remote) ? remote : JSON.parse(localStorage.getItem(`${storageKey}:column-order`) || "[]");
      const nextOrder = normalizeColumnOrder(saved, data.headers);
      setColumnMenuOrder(nextOrder);
      persistLocalPreference(`${storageKey}:column-order`, nextOrder);
      window.dispatchEvent(new CustomEvent("custom-page-column-order", { detail: { storageKey, order: nextOrder } }));
    } catch {
      setColumnMenuOrder(data.headers);
    }
    const syncOrder = (event: Event) => {
      const detail = (event as CustomEvent<{ storageKey: string; order: string[] }>).detail;
      if (detail?.storageKey === storageKey) setColumnMenuOrder(normalizeColumnOrder(detail.order, data.headers));
    };
    window.addEventListener("custom-page-column-order", syncOrder);
    return () => window.removeEventListener("custom-page-column-order", syncOrder);
  }, [activeTab, data?.id, data?.headers, workspace.column_order_by_tab]);
  const sourceSignature = (data?.sources || []).map(source => `${source.id}:${source.sheet_url}:${source.tab_name}`).join("|");
  useEffect(() => {
    if (!customizeOpen || !id || data?.source_type !== "sheet" || !data.sources.length) return;
    let cancelled = false;
    void Promise.all(data.sources.map(async source => {
      const preview = await api.customPages.previewSheetColumns([source]);
      return [source.id, preview.headers || []] as const;
    })).then(entries => {
      if (cancelled) return;
      const next = Object.fromEntries(entries);
      next.all = Array.from(new Set(entries.flatMap(([, headers]) => headers)));
      setColumnsByTab(next);
    }).catch(() => { /* The active tab remains usable while background preloading retries on the next page load. */ });
    return () => { cancelled = true; };
  }, [customizeOpen, id, sourceSignature]);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    if (!workspaceCacheAvailableRef.current) setWorkspaceLoaded(false);
    api.customPages.getWorkspace(id).then(response => {
      if (cancelled) return;
      const config = response.config || {};
      // Workspace tab/column schemas belong to the data source. The selected
      // template may change the visual layout, but must never rewrite fields.
      const workspaceTemplate = data?.data_source_id || pageShell?.data_source_id || data?.template_type || pageShell?.template_type;
      const savedProductTabs = Array.isArray(config.product_tabs) ? config.product_tabs as ProductTab[] : undefined;
      const legacyAdsWorkspace = workspaceTemplate === "ads" && !savedProductTabs?.some(tab => tab.id === "conversions" || tab.id === "order-tracking");
      const savedDashboard = config.dashboard && typeof config.dashboard === "object" ? config.dashboard : undefined;
      const normalizedDashboard = workspaceTemplate === "ads" && savedDashboard ? (() => {
        const normalizeColumns = (columns: unknown) => Array.isArray(columns)
          ? Array.from(new Set(columns.map(column => column === "Level" ? "Type" : String(column))))
          : [];
        const visibleColumnsByTab: Record<string, string[]> = legacyAdsWorkspace
          ? Object.fromEntries(Object.entries(savedDashboard.visible_columns_by_tab || {}).filter(([tabId]) => !["overview", "conversions", "order-tracking"].includes(tabId)).map(([tabId, columns]) => [tabId, normalizeColumns(columns)]))
          : Object.fromEntries(Object.entries(savedDashboard.visible_columns_by_tab || {}).map(([tabId, columns]) => [tabId, normalizeColumns(columns)]));
        if (!legacyAdsWorkspace && visibleColumnsByTab.overview) {
          visibleColumnsByTab.overview = Array.from(new Set(["Campaign", "Type", "Ad / Creative", "Landing Page", "Placement / Position", ...visibleColumnsByTab.overview]));
        }
        return {
          ...savedDashboard,
          visible_columns_by_tab: visibleColumnsByTab,
          pinned_columns_by_tab: Object.fromEntries(Object.entries(savedDashboard.pinned_columns_by_tab || {}).map(([tabId, columns]) => [tabId, normalizeColumns(columns)])),
        };
      })() : savedDashboard;
      const nextWorkspace: CustomPageWorkspace = {
        tabs_by_source: config.tabs_by_source && typeof config.tabs_by_source === "object" ? config.tabs_by_source : {},
        color_rules_by_source: config.color_rules_by_source && typeof config.color_rules_by_source === "object" ? config.color_rules_by_source : {},
        modal_fields_by_source: config.modal_fields_by_source && typeof config.modal_fields_by_source === "object" ? config.modal_fields_by_source : {},
        modal_field_sizes_by_source: config.modal_field_sizes_by_source && typeof config.modal_field_sizes_by_source === "object" ? config.modal_field_sizes_by_source : {},
        modal_field_positions_by_source: config.modal_field_positions_by_source && typeof config.modal_field_positions_by_source === "object" ? config.modal_field_positions_by_source : {},
        modal_kpis_by_source: config.modal_kpis_by_source && typeof config.modal_kpis_by_source === "object" ? config.modal_kpis_by_source : {},
        product_tabs: savedProductTabs
          ? normalizeManagedTabs(workspaceTemplate, savedProductTabs)
          : undefined,
        reach_out_user_ids: Array.isArray(config.reach_out_user_ids) ? config.reach_out_user_ids.map(Number).filter((value: number) => Number.isSafeInteger(value) && value > 0) : [],
        column_order_by_tab: config.column_order_by_tab && typeof config.column_order_by_tab === "object" ? config.column_order_by_tab : {},
        dropdown_options_by_column: config.dropdown_options_by_column && typeof config.dropdown_options_by_column === "object" ? config.dropdown_options_by_column : {},
        dashboard: normalizedDashboard,
        tab_order: Array.isArray(config.tab_order) ? config.tab_order : undefined,
        charts: Array.isArray(config.charts) ? config.charts : undefined,
        kpi_cards: config.kpi_cards && typeof config.kpi_cards === "object" ? config.kpi_cards : undefined,
        sop_view_by_tab: config.sop_view_by_tab && typeof config.sop_view_by_tab === "object" ? config.sop_view_by_tab : {},
        column_overrides: config.column_overrides && typeof config.column_overrides === "object" && Object.keys(config.column_overrides).length > 0
          ? config.column_overrides
          : (() => {
              try {
                return JSON.parse(localStorage.getItem(`custom-page:${id}:column-overrides`) || "{}");
              } catch {
                return {};
              }
            })(),
      };
      setWorkspace(nextWorkspace);
      workspaceCacheAvailableRef.current = true;
    }).catch(() => { /* Keep the cached/default workspace and finish rendering the page. */ })
      .finally(() => { if (!cancelled) setWorkspaceLoaded(true); });
    return () => { cancelled = true; };
  }, [cacheUserScope, configurationVersion, data?.data_source_id, data?.template_type, id, pageShell?.data_source_id, pageShell?.template_type]);
  useEffect(() => {
    if (!customizeOpen || reachOutUsersLoaded) return;
    let cancelled = false;
    api.customPages.listReachOutUsers().then(response => {
      if (!cancelled) setReachOutUsers(response.users || []);
    }).catch(() => {
      if (!cancelled) setReachOutUsers([]);
    }).finally(() => { if (!cancelled) setReachOutUsersLoaded(true); });
    return () => { cancelled = true; };
  }, [customizeOpen, reachOutUsersLoaded]);
  useEffect(() => {
    setCollectionPresetColumns([]);
    setHasCollectionAnalytics(false);
    setHasProductAnalytics(false);
    if (!id || data?.source_type !== "database") return;
    let cancelled = false;
    void Promise.all([api.customPages.getConnectionCatalog(), api.customPages.listConnections(id)])
      .then(([catalog, connections]) => {
        if (cancelled) return;
        setProviderConnections(connections as ProviderConnection[]);
        const providerIds = connections.map(connection => String(connection.config?.provider_id || ""));
        const sourceFeatures = getCustomPageTemplateCapabilities(data.data_source_id || data.template_type);
        const presetId = sourceFeatures.presetId;
        const allowedProviders = new Set(catalog.page_presets.find(preset => preset.id === presetId)?.providers || []);
        if (!providerIds.some(providerId => allowedProviders.has(providerId))) return;
        setCollectionPresetColumns(catalog.page_presets.find(preset => preset.id === presetId)?.columns || []);
        setHasCollectionAnalytics(sourceFeatures.analyticsMode === "collection" && providerIds.some(providerId => providerId === "ga4.collections" || providerId === "google_sheets.semrush_collections"));
        setHasProductAnalytics(sourceFeatures.analyticsMode === "products" && providerIds.some(providerId => ["shopify.products", "ga4.products", "database.products"].includes(providerId)));
      })
      .catch(() => { if (!cancelled) { setCollectionPresetColumns([]); setProviderConnections([]); } });
    return () => { cancelled = true; };
  }, [data?.data_source_id, data?.source_type, data?.template_type, id]);
  useEffect(() => {
    if (!detailRow) return;
    window.dispatchEvent(new Event("tdo:dialog-open"));
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setDetailRow(null); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { window.removeEventListener("keydown", closeOnEscape); window.dispatchEvent(new Event("tdo:dialog-close")); };
  }, [detailRow]);
  useEffect(() => { detailRowRef.current = detailRow; }, [detailRow]);
  useEffect(() => { if (!detailRow) setAdsParents([]); }, [detailRow]);
  useEffect(() => {
    if (!rowEditor) return;
    window.dispatchEvent(new Event("tdo:dialog-open"));
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape" && !rowSaving) setRowEditor(null); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { window.removeEventListener("keydown", closeOnEscape); window.dispatchEvent(new Event("tdo:dialog-close")); };
  }, [rowEditor, rowSaving]);
  useEffect(() => {
    if (!importOpen) return;
    const match = importSheetUrl.match(/\/d\/([a-zA-Z0-9-_]{15,})/);
    if (!match) { setImportTabs([]); return; }
    const timer = window.setTimeout(() => {
      api.customSheets.getTabs(match[1])
        .then(result => {
          const tabs = result.tabs || [];
          setImportTabs(tabs);
          setImportTabName(current => tabs.includes(current) ? current : (tabs[0] || current));
        })
        .catch(() => setImportTabs([]));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [importOpen, importSheetUrl]);
  useEffect(() => {
    if (!importOpen) return;
    window.dispatchEvent(new Event("tdo:dialog-open"));
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape" && !importLoading) setImportOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { window.removeEventListener("keydown", closeOnEscape); window.dispatchEvent(new Event("tdo:dialog-close")); };
  }, [importOpen, importLoading]);

  const baseRows = useMemo(() => data?.rows || [], [data?.rows]);
  const rows = useMemo(() => {
    const baseIds = new Set(baseRows.map((row, index) => row._row_id || String(index)));
    const merged = baseRows.map((row, index) => {
      const rowId = row._row_id || String(index);
      return inlineDrafts[rowId] ? { ...row, ...inlineDrafts[rowId], _row_id: rowId } : row;
    });
    Object.entries(inlineDrafts).forEach(([rowId, values]) => {
      if (!baseIds.has(rowId)) merged.push({ ...values, _row_id: rowId });
    });
    if ((data?.data_source_id || data?.template_type) !== "klaviyo") return merged;
    return merged.map(row => row.Preview?.trim() ? row : {
      ...row,
      Preview: klaviyoImageResolver.current(row.Message || row["Message Name"] || row.Attribute) || "",
    });
  }, [baseRows, data?.data_source_id, data?.template_type, inlineDrafts, klaviyoImageVersion]);
  const newInlineRowIds = useMemo(() => Object.keys(inlineDrafts).filter(rowId => rowId.startsWith("new-row-")), [inlineDrafts]);
  const columnTypes = useMemo<Record<string, InferredColumnType>>(() => ({
    ...(data?.column_types || {}),
    ...Object.fromEntries((data?.database_config?.columns || []).map(column => [column.name, column.ui_type || column.type])),
    ...Object.fromEntries(Object.entries(data?.column_metadata || {}).map(([name, metadata]) => [name, metadata.ui_type || metadata.type])),
  }), [data?.column_metadata, data?.column_types, data?.database_config?.columns]);
  const customColumnNames = useMemo(() => {
    const configured = (data?.database_config?.columns || []).filter(column => Boolean(column.ui_type)).map(column => column.name);
    const shared = Object.entries(data?.column_metadata || {}).filter(([, metadata]) => Boolean(metadata.ui_type)).map(([name]) => name);
    return Array.from(new Set([...configured, ...shared])).filter(column => data?.headers.includes(column) && column !== "Last synced / updated");
  }, [data?.column_metadata, data?.database_config?.columns, data?.headers]);
  const configuredOptionsByColumn = useMemo(() => {
    const configured = Object.fromEntries((data?.database_config?.columns || [])
      .filter(column => column.ui_type === "emoji" || column.ui_type === "dropdown")
      .map(column => [column.name, column.options || []]));
    const shared = Object.fromEntries(Object.entries(data?.column_metadata || {})
      .filter(([, metadata]) => metadata.ui_type === "emoji" || metadata.ui_type === "dropdown")
      .map(([name, metadata]) => [name, metadata.options || []]));
    return { ...(workspace.dropdown_options_by_column || {}), ...configured, ...shared };
  }, [data?.column_metadata, data?.database_config?.columns, workspace.dropdown_options_by_column]);
  const dashboardDefinition = useMemo(() => customizationDefinition(data), [data]);
  const dashboardConfig = useMemo(() => mergeDashboardCustomization(dashboardDefinition, workspace.dashboard), [dashboardDefinition, workspace.dashboard]);
  const pageHeaders = data?.headers || pageShell?.headers || [];
  const customizationAvailableColumns = useMemo(() => Array.from(new Set([
    ...pageHeaders, ...collectionPresetColumns.map(column => column.name),
  ])).sort((left, right) => left.localeCompare(right, undefined, { sensitivity: "base" })), [collectionPresetColumns, pageHeaders]);
  const savedConfiguredVisibleColumns = dashboardConfig.visible_columns_by_tab?.[activeTab];
  const validSavedOrderColumns = savedConfiguredVisibleColumns?.filter(header => data?.headers.includes(header)) || [];
  const legacyCombinedRiskHoldVisibility = Boolean(
    data?.sources.find(source => source.id === activeTab)?.tab_name === "RISKEY + RF Hold Orders"
    && savedConfiguredVisibleColumns?.some(header => /^(?:RISKEY|RF Hold): /.test(header)),
  );
  const legacyOrderWorkflowVisibility = Boolean(
    savedConfiguredVisibleColumns?.some(header => ["Group", "Source Status", "Work Notes", "Needs Review"].includes(header)),
  );
  const orderSelectionContainsOnlyIdentity = Boolean(
    validSavedOrderColumns.length
    && validSavedOrderColumns.every(header => header === "Order #" || header === "SKU")
    && data?.headers.some(header => header !== "Order #" && header !== "SKU"),
  );
  const orderVisibilityNeedsDefaults = Boolean(
    (data?.data_source_id || pageShell?.data_source_id || data?.template_type || pageShell?.template_type) === "order"
    && data?.headers.length
    && (!savedConfiguredVisibleColumns?.length || !validSavedOrderColumns.length || orderSelectionContainsOnlyIdentity || legacyCombinedRiskHoldVisibility || legacyOrderWorkflowVisibility),
  );
  const activeSavedManagedTab = workspace.product_tabs?.find(tab => tab.id === activeTab);
  const sourceSharedKeyForFallback = getCustomPageTemplateCapabilities(data?.data_source_id || pageShell?.data_source_id).sharedKeyColumn;
  const emptyManagedTabNeedsDefaults = Boolean(
    activeSavedManagedTab
    && activeSavedManagedTab.columns.length === 0
    && (!savedConfiguredVisibleColumns?.length || savedConfiguredVisibleColumns.every(column => column === sourceSharedKeyForFallback)),
  );
  const configuredVisibleColumns = emptyManagedTabNeedsDefaults || orderVisibilityNeedsDefaults ? undefined : savedConfiguredVisibleColumns;
  const headerSignature = (data?.headers || []).join("\u0000");
  const configuredVisibleSignature = configuredVisibleColumns?.join("\u0000") || "";
  useEffect(() => {
    if (!data || !configuredVisibleColumns) return;
    const selected = new Set(configuredVisibleColumns);
    if (data.headers.includes("Last synced / updated")) selected.add("Last synced / updated");
    // Ensure any custom columns added on dashboard side remain visible even if not yet saved in tab config
    for (const customCol of customColumnNames) {
      if (!savedConfiguredVisibleColumns || !savedConfiguredVisibleColumns.includes(customCol)) {
        selected.add(customCol);
      }
    }
    setVisibleColumns(Object.fromEntries(data.headers.map(header => [header, selected.has(header)])));
  }, [activeTab, data?.id, headerSignature, configuredVisibleSignature, customColumnNames]);
  useEffect(() => {
    if (!data || (!emptyManagedTabNeedsDefaults && !orderVisibilityNeedsDefaults)) return;
    // Restore the source projection for legacy empty managed tabs and Order
    // tabs whose selection is empty, stale, or contains only identity fields.
    // This prevents loaded rows from rendering as an apparently empty table.
    setVisibleColumns(Object.fromEntries(data.headers.map(header => [header, true])));
  }, [data?.id, emptyManagedTabNeedsDefaults, headerSignature, orderVisibilityNeedsDefaults]);
  const tools = dashboardConfig.tools_by_tab[activeTab] || dashboardConfig.tools;
  const activeTemplateType = data?.template_type || pageShell?.template_type;
  const activeDataSourceId = data?.data_source_id || pageShell?.data_source_id || activeTemplateType || "manual";
  const productsSource = activeDataSourceId === "products";
  const { templateFeatures, sourceFeatures, sourceMatchesTemplate } = resolveCustomPagePresentation(activeTemplateType, activeDataSourceId);
  const hidesActiveColumn = (header: string) => activeTemplateType === activeDataSourceId && templateHidesColumn(activeTemplateType, header);
  const smartTemplate = templateFeatures.cellRenderer === "smart";
  const customTableChrome = templateFeatures.cellRenderer === "Master" || smartTemplate || (templateFeatures.recordPresentation === "generic" && templateFeatures.cellRenderer === null);
  const adaptiveWorkfolioTemplate = activeTemplateType === "workfolio" && !sourceMatchesTemplate;
  const readOnlySource = Boolean(data?.read_only_source || ["workfolio", "listing", "shipping"].includes(activeDataSourceId));
  const inventoryUpdateTemplate = ["inventory_update", "inventory"].includes(activeTemplateType || "");
  const smartProfile = useMemo(() => smartTemplateProfile(data?.columns || pageHeaders.map(name => ({ name, type: "text" }))), [data?.columns, headerSignature]);
  const suggestedChartSpecs = useMemo(() => adaptiveChartSpecs(data?.columns || []), [data?.columns]);
  const chartValueColumns = useMemo(() => (data?.columns || []).filter(column => column.type === "number").map(column => column.name), [data?.columns]);
  const numericKpiColumns = useMemo(() => {
    const fromMeta = (data?.columns || [])
      .filter(column => ["number", "integer", "currency", "percentage"].includes(String(column.type || "").toLowerCase()))
      .map(column => column.name);
    if (fromMeta.length) return fromMeta;
    return chartValueColumns;
  }, [data?.columns, chartValueColumns]);

  const activeKpiColumns = useMemo(() => {
    if (!workspace.kpi_cards?.enabled || !workspace.kpi_cards?.columns?.length) return [];
    const numericSet = new Set(numericKpiColumns);
    return workspace.kpi_cards.columns.filter(col => data?.headers.includes(col) && numericSet.has(col));
  }, [workspace.kpi_cards, data?.headers, numericKpiColumns]);
  const orderTemplate = activeDataSourceId === "order";
  const orderInitialSyncPending = orderTemplate && Boolean(data?.initial_sync_pending);
  const [orderDashboard, setOrderDashboard] = useState<OrderDashboard | null>(null);
  const [orderAction, setOrderAction] = useState<"item" | "connection" | null>(null);
  const [orderQueueName, setOrderQueueName] = useState("Pickups");
  const [orderGroup, setOrderGroup] = useState("");
  useEffect(() => {
    if (!orderTemplate || !id) return;
    let cancelled = false;
    void orderManagementApi.get(id).then(value => { if (!cancelled) setOrderDashboard(value); })
      .catch(reason => { if (!cancelled) setInlineError(reason?.message || "Could not load order details."); });
    return () => { cancelled = true; };
  }, [orderTemplate, id, data?.last_successful_refresh]);
  const orderSyncHistory = useMemo(() => {
    const byId = new Map<number, OrderDashboard["sync_history"][number]>();
    for (const entry of [...(data?.sync_history || []), ...(orderDashboard?.sync_history || [])]) byId.set(entry.id, entry);
    return Array.from(byId.values())
      .sort((left, right) => right.completed_at.localeCompare(left.completed_at) || right.id - left.id)
      .slice(0, 15);
  }, [data?.sync_history, orderDashboard?.sync_history]);
  const activeOrderSource = data?.sources.find(source => source.id === activeTab);
  const orderQueue = orderDashboard?.queues.find(queue => queue.name === (activeOrderSource?.tab_name || orderQueueName));
  const orderSaved = (value: OrderDashboard) => { setOrderDashboard(value); void fetchData(false, true); };
  const combinedRiskHoldSource = activeOrderSource?.tab_name === "RISKEY + RF Hold Orders";
  const orderColumnQueueOptions = orderQueue
    ? [orderQueue]
    : combinedRiskHoldSource
      ? orderDashboard?.queues.filter(queue => queue.name === "RISKEY" || queue.name === "RF Hold Orders") || []
      : orderDashboard?.queues || [];
  const orderColumnTargetQueue = orderQueue
    || orderColumnQueueOptions.find(queue => queue.name === orderQueueName)
    || orderColumnQueueOptions[0];
  const combinedRiskHoldColumnSources = useMemo(() => {
    const result = new Map<string, Array<{ queue: string; field: string }>>();
    if (!combinedRiskHoldSource) return result;
    const displayHeaderByKey = new Map<string, string>();
    for (const queueName of ["RISKEY", "RF Hold Orders"]) {
      const queue = orderDashboard?.queues.find(item => item.name === queueName);
      for (const field of queue?.fields || []) {
        const key = normalizedOrderSourceHeader(field);
        let displayHeader = displayHeaderByKey.get(key);
        if (!displayHeader) {
          displayHeader = field;
          displayHeaderByKey.set(key, field);
        }
        result.set(displayHeader, [...(result.get(displayHeader) || []), { queue: queueName, field }]);
      }
    }
    return result;
  }, [combinedRiskHoldSource, orderDashboard?.queues]);
  const orderSourceDropdownOptions = useMemo(() => {
    if (!orderTemplate) return {} as Record<string, string[]>;
    const workOptions = {
      "Work Status": orderDashboard?.work_status_options?.length ? orderDashboard.work_status_options : [...WORK_STATUSES],
      // Only users picked under "Reach Out users" in Customize view are assignable.
      "Assignee": ["Unassigned", ...(orderDashboard?.users.filter(user => workspace.reach_out_user_ids.includes(user.id)).map(user => user.name) || [])],
    };
    if (!combinedRiskHoldSource) return { ...(orderQueue?.dropdown_options || {}), ...workOptions };
    const result: Record<string, string[]> = {};
    for (const [header, sources] of combinedRiskHoldColumnSources) {
      // The first source owns a shared displayed column: RISKEY precedes RF.
      const owner = sources[0];
      const options = orderDashboard?.queues
        .find(queue => queue.name === owner?.queue)?.dropdown_options?.[owner?.field || ""];
      if (options?.length) result[header] = options;
    }
    return { ...result, ...workOptions };
  }, [combinedRiskHoldColumnSources, combinedRiskHoldSource, orderDashboard?.queues, orderDashboard?.users, orderDashboard?.work_status_options, orderQueue?.dropdown_options, orderTemplate, workspace.reach_out_user_ids]);
  const orderEditableSourceColumns = useMemo(() => {
    const editable = new Set<string>(["Assignee", "Work Status"]);
    if (!combinedRiskHoldSource) {
      for (const field of orderQueue?.rows.flatMap(row => row.editable_fields || []) || []) editable.add(field);
    } else {
      for (const [header, sources] of combinedRiskHoldColumnSources) {
        if (normalizedOrderSourceHeader(header) === "order #") continue;
        const canEdit = sources.some(source => orderDashboard?.queues
          .find(queue => queue.name === source.queue)?.rows
          .some(row => row.editable_fields?.includes(source.field)));
        if (canEdit) editable.add(header);
      }
    }
    return editable;
  }, [combinedRiskHoldColumnSources, combinedRiskHoldSource, orderDashboard?.queues, orderQueue]);
  const orderReadOnlyColumns = useMemo(() => (data?.headers || []).filter(header =>
    !orderEditableSourceColumns.has(header),
  ), [data?.headers, orderEditableSourceColumns]);
  const tableColumnTypes = useMemo<Record<string, InferredColumnType>>(() => orderTemplate ? {
    ...columnTypes,
    ...Object.fromEntries(Object.keys(orderSourceDropdownOptions).map(header => [header, "dropdown" as InferredColumnType])),
  } : columnTypes, [columnTypes, orderSourceDropdownOptions, orderTemplate]);
  const tableDropdownOptions = useMemo(() => orderTemplate ? {
    ...configuredOptionsByColumn,
    ...orderSourceDropdownOptions,
  } : configuredOptionsByColumn, [configuredOptionsByColumn, orderSourceDropdownOptions, orderTemplate]);
  const orderCompactDropdownColumns = useMemo(() => orderTemplate
    ? ["Work Status", ...Object.keys(orderSourceDropdownOptions).filter(header => normalizedOrderSourceHeader(header) === "review status")]
    : undefined, [orderSourceDropdownOptions, orderTemplate]);
  const oosTemplate = activeDataSourceId === "oos";
  const productsTemplate = templateFeatures.productTableChrome || Boolean(!data && workspace.product_tabs?.length);
  const productSharedKey = (templateFeatures.sharedKeyColumn && pageHeaders.includes(templateFeatures.sharedKeyColumn)
    ? templateFeatures.sharedKeyColumn
    : sourceFeatures.sharedKeyColumn && pageHeaders.includes(sourceFeatures.sharedKeyColumn)
      ? sourceFeatures.sharedKeyColumn
      : "");
  const managedPageTabs = sourceFeatures.managedTabs && (data?.source_type || pageShell?.source_type) === "database" && workspace.product_tabs?.length ? workspace.product_tabs : undefined;
  const productCustomizationColumnsByTab = useMemo(() => {
    if (!managedPageTabs?.length) return undefined;
    const sharedKey = productSharedKey;
    const selectable = customizationAvailableColumns.filter(column => column !== sharedKey && !column.startsWith("_Product "));
    return Object.fromEntries(managedPageTabs.map(tab => {
      const assignedElsewhere = new Set(managedPageTabs.filter(item => item.id !== tab.id).flatMap(item => item.columns));
      return [tab.id, [...(sharedKey ? [sharedKey] : []), ...selectable.filter(column => sourceFeatures.allowColumnReuseAcrossTabs || !assignedElsewhere.has(column))]];
    }));
  }, [customizationAvailableColumns, managedPageTabs, productSharedKey, sourceFeatures.allowColumnReuseAcrossTabs]);
  const activeProductTab = managedPageTabs?.find(tab => tab.id === activeTab);
  const baseActiveTableHeaders = Array.from(new Set([...(activeProductTab
    ? (activeProductTab.columns.length
      ? Array.from(new Set([...(productSharedKey ? [productSharedKey] : []), ...activeProductTab.columns])).filter(header => pageHeaders.includes(header))
      : pageHeaders)
    : pageHeaders)
    .filter(header => !hidesActiveColumn(header)), ...(pageHeaders.includes("Last synced / updated") ? ["Last synced / updated"] : [])]));
  const configuredTableHeaders = [
    ...columnMenuOrder.filter(header => baseActiveTableHeaders.includes(header)),
    ...baseActiveTableHeaders.filter(header => !columnMenuOrder.includes(header)),
  ];
  const hasSavedPinnedColumns = Object.prototype.hasOwnProperty.call(dashboardConfig.pinned_columns_by_tab || {}, activeTab);
  // Order tables mirror the Sheet schema, including columns that are empty in
  // the current rows. A trailing notes column must remain available before its
  // first value is entered.
  const usefulConfiguredTableHeaders = configuredTableHeaders;
  const stickyHeaders = (hasSavedPinnedColumns
    ? dashboardConfig.pinned_columns_by_tab?.[activeTab] || []
    : smartTemplate || adaptiveWorkfolioTemplate ? smartProfile.pinnedColumns : sourceFeatures.stickyColumns
  ).filter(header => usefulConfiguredTableHeaders.includes(header)).slice(0, templateFeatures.stickyColumnCount);
  const activeTableHeaders = [
    ...stickyHeaders,
    ...usefulConfiguredTableHeaders.filter(header => !stickyHeaders.includes(header)),
  ];
  const orderFilteredRows = useMemo(() => {
    if (!orderTemplate) return rows;
    let filtered = rows;
    for (const [header, value] of Object.entries(columnFilters)) {
      if (!value) continue;
      filtered = filtered.filter(row => {
        const rawValue = String(row[header] || "");
        if (header === "Vendor" || header === "Store") {
          return rawValue.split(/\r?\n/).some(item => item.trim() === value);
        }
        return rawValue.trim() === value;
      });
    }
    const dateColumn = data?.date_filter_column;
    if (dateColumn && (dateFrom || dateTo)) {
      filtered = filtered.filter(row => {
        const value = String(row[dateColumn] || "").trim().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        return (!dateFrom || value >= dateFrom) && (!dateTo || value <= dateTo);
      });
    }
    const query = search.trim().toLocaleLowerCase();
    if (query) {
      const headers = data?.headers || [];
      filtered = filtered.filter(row => headers.some(header => String(row[header] || "").toLocaleLowerCase().includes(query)));
    }
    return filtered;
  }, [columnFilters, data?.date_filter_column, data?.headers, dateFrom, dateTo, orderTemplate, rows, search]);
  const orderSortedRows = useMemo(() => {
    if (!orderTemplate || !sortCol) return orderFilteredRows;
    const direction: 1 | -1 = sortDir === "desc" ? -1 : 1;
    return [...orderFilteredRows].sort((left, right) => {
      const leftMissingOrder = !String(left["Order #"] || "").trim();
      const rightMissingOrder = !String(right["Order #"] || "").trim();
      if (leftMissingOrder !== rightMissingOrder) return leftMissingOrder ? 1 : -1;
      return compareCells(left[sortCol], right[sortCol], direction);
    });
  }, [orderFilteredRows, orderTemplate, sortCol, sortDir]);
  const totalRowCount = orderTemplate ? orderFilteredRows.length : data?.total_rows || 0;
  const totalPages = orderTemplate ? Math.max(1, Math.ceil(totalRowCount / pageSize)) : Math.max(1, data?.total_pages || 1);
  useEffect(() => {
    if (orderTemplate && page > totalPages) setPage(totalPages);
  }, [orderTemplate, page, totalPages]);
  const klaviyoTemplate = templateFeatures.cellRenderer === "klaviyo";
  const klaviyoSource = sourceFeatures.cellRenderer === "klaviyo";
  const adsTemplate = activeTemplateType === "ads" && activeTab === "overview";
  const adsRecordTemplate = activeDataSourceId === "ads" && activeTab === "overview" && data?.source_type === "database";
  const adsHierarchy = useAdsTemplateHierarchy(id, adsRecordTemplate && detailRow ? adsParents[0] || detailRow : null);
  const adsChildRows = adsParents.length === 0 ? adsHierarchy.adSets : adsHierarchy.ads.filter(row => row["Ad Set ID"] === detailRow?.["Ad Set ID"]);
  const openAdsChild = (row: Record<string, string>) => {
    if (!detailRow) return;
    setAdsParents(current => [...current, detailRow]);
    setDetailTab("overview"); setDetailRow(row);
  };
  const sopTemplate = templateFeatures.expandableRows && activeTemplateType === "sop";
  const sopNewOverviewTemplate = sopTemplate && activeTab.startsWith("new_overview_");
  const sopMainTemplate = sopTemplate && activeTab.startsWith("main_");
  const sopMainResourceTemplate = sopMainTemplate && ["main_visuals", "main_ownership", "main_setup", "main_sources"].includes(activeTab);
  const sopProcedureLibraryTemplate = sopNewOverviewTemplate || (sopMainTemplate && !sopMainResourceTemplate);
  const sopViewMode = workspace.sop_view_by_tab?.[activeTab] === "cards" || ((sopNewOverviewTemplate || sopMainTemplate) && !workspace.sop_view_by_tab?.[activeTab]) ? "cards" : "table";
  const hasTemplateTable = activeTab !== "connection" && activeTab !== "sync" && tools.table && (inventoryUpdateTemplate || !sopTemplate || sopViewMode === "table");
  const templatePinScope = JSON.stringify([data?.id ?? id, activeTab]);
  const templatePins = useTableColumnPins("custom-template.columnPins", templatePinScope,
    activeTableHeaders.filter(header => visibleColumns[header] !== false).map(header => ({ key: header, label: header })),
    { defaultPinned: stickyHeaders });

  const expandableTemplate = sopTemplate;
  const adsRowKey = (row: Record<string, string>) => String(row._row_id || row["Campaign ID"] || row["SOP Row Key"] || row.Campaign || row.Task || "");
  const toggleAdsRow = (row: Record<string, string>) => setExpandedAdsRows(current => {
    const next = new Set(current);
    const key = adsRowKey(row);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const tableRows = useMemo(() => {
    if (orderTemplate) {
      const start = (page - 1) * pageSize;
      return orderSortedRows.slice(start, start + pageSize);
    }
    const prepared = klaviyoSource ? klaviyoHierarchy(rows, expandedKlaviyoGroups) : rows;
    if (!auditClientSort || !sortCol) return prepared;
    const direction: 1 | -1 = sortDir === "desc" ? -1 : 1;
    return [...prepared].sort((left, right) => {
      return compareCells(left[sortCol], right[sortCol], direction);
    });
  }, [auditClientSort, expandedKlaviyoGroups, klaviyoSource, orderSortedRows, orderTemplate, page, pageSize, rows, sortCol, sortDir]);
  const modalRows = useMemo(() => adsRecordTemplate && adsParents.length
    ? adsParents.length === 1 ? adsHierarchy.adSets : adsHierarchy.ads.filter(row => row["Ad Set ID"] === adsParents[1]["Ad Set ID"])
    : klaviyoSource ? tableRows.filter(row => row._klaviyo_group !== "true") : tableRows,
  [adsRecordTemplate, adsParents, adsHierarchy.adSets, adsHierarchy.ads, klaviyoSource, tableRows]);
  const modalHeaders = Array.from(new Set([...(data?.headers || []), ...(adsRecordTemplate ? Object.keys(detailRow || {}) : [])])).filter(header => header !== "Source Sheet");
  const detailRowIndex = detailRow
    ? modalRows.findIndex(row => detailRow._row_id ? row._row_id === detailRow._row_id : row === detailRow)
    : -1;
  const activeFilterColumns = useMemo(() => {
    if (!data) return [];
    const perTabColumns = dashboardConfig.filter_columns_by_tab?.[activeTab];
    const orderGlobalFiltersConfigured = Boolean(workspace.dashboard && Object.prototype.hasOwnProperty.call(workspace.dashboard, "filter_columns"));
    const configuredColumns = orderTemplate
      ? perTabColumns !== undefined
        ? perTabColumns
        : orderGlobalFiltersConfigured
          ? dashboardConfig.filter_columns
          : []
      : perTabColumns !== undefined
      ? perTabColumns
      : dashboardConfig.filter_columns.length
        ? dashboardConfig.filter_columns
        : data.filter_config?.columns?.length
          ? data.filter_config.columns
          : (smartTemplate || adaptiveWorkfolioTemplate) && workspace.dashboard?.filter_columns === undefined
            ? smartProfile.filterColumns
            : [];
    // OOS layout always leads with Vendor and never shows an Inventory dropdown, whatever a saved view lists.
    const oos = activeTemplateType === "oos";
    const hidden = oos ? ["Inventory"] : [];
    const columns = productsSource
      ? Array.from(new Set(["Vendor", ...configuredColumns]))
      : orderTemplate
      ? Array.from(new Set(["Order #", "Vendor", "Store", ...configuredColumns]))
      : oos
        ? ["Vendor", "Status", ...configuredColumns.filter(header => header !== "Vendor" && header !== "Status")]
        : configuredColumns;
    return columns.filter(header => !hidden.includes(header) && data.headers.includes(header) && Object.prototype.hasOwnProperty.call(data.filter_options, header));
  }, [activeTemplateType, activeTab, adaptiveWorkfolioTemplate, dashboardConfig.filter_columns, dashboardConfig.filter_columns_by_tab, data, orderTemplate, productsSource, smartProfile.filterColumns, smartTemplate, workspace.dashboard?.filter_columns]);
  const allPageTabs = useMemo(() => {
    if (readOnlySource) return [{ id: "all", label: "Overview" }];
    if (oosTemplate) return [
      ...OOS_STATUS_TABS.map(({ id, label }) => ({ id, label })),
      { id: "sync", label: "Sync" },
      { id: "connection", label: "Connection" },
    ];
    const sourceType = data?.source_type || pageShell?.source_type;
    return buildCustomPageNavigationTabs({
      databaseLayout: !orderTemplate && (sourceType === "database" || productsTemplate),
      dataLoaded: Boolean(data),
      activeTab,
      managedTabs: workspace.product_tabs,
      cachedTabs: pageShell?.tabs,
      sourceTabs: data?.sources,
      tabOrder: dashboardConfig.tab_order || workspace.tab_order,
    });
  }, [activeTab, dashboardConfig.tab_order, data, oosTemplate, orderTemplate, pageShell, productsTemplate, readOnlySource, workspace.product_tabs, workspace.tab_order]);
  const visiblePageTabs = useMemo(() => allPageTabs.filter(tab => {
    if (!["sync", "connection"].includes(tab.id) && dashboardConfig.hidden_tabs.includes(tab.id)) return false;
    if (!orderTemplate) return true;
    const sourceTab = data?.sources.find(source => source.id === tab.id)?.tab_name;
    // RISKEY is the authoritative record set. RF Hold Orders only enriches the
    // combined source and must never be selectable as an independent table.
    return sourceTab !== "RISKEY" && sourceTab !== "RF Hold Orders";
  }), [allPageTabs, dashboardConfig.hidden_tabs, data?.sources, orderTemplate]);
  const orderPickListPageTabs = useMemo(() => orderTemplate
    ? visiblePageTabs.filter(tab => data?.sources.find(source => source.id === tab.id)?.tab_name === "Pick List")
    : [], [data?.sources, orderTemplate, visiblePageTabs]);
  const orderPickListActive = orderTemplate && orderPickListPageTabs.some(tab => tab.id === activeTab);
  const orderRiskHoldPageTabs = useMemo(() => orderTemplate
    ? visiblePageTabs.filter(tab => ORDER_RISK_HOLD_SOURCE_TABS.has(data?.sources.find(source => source.id === tab.id)?.tab_name || ""))
    : [], [data?.sources, orderTemplate, visiblePageTabs]);
  const orderRiskHoldActive = orderTemplate && orderRiskHoldPageTabs.some(tab => tab.id === activeTab);
  const orderAddRowQueues = useMemo((): OrderQueue[] => {
    if (!orderTemplate || !orderDashboard?.can_edit) return [];
    if (orderPickListActive) return orderDashboard.queues.filter(queue => queue.name === "Pick List");
    if (orderRiskHoldActive) return orderDashboard.queues.filter(queue => queue.name === "RISKEY" || queue.name === "RF Hold Orders");
    return [];
  }, [orderDashboard, orderPickListActive, orderRiskHoldActive, orderTemplate]);
  const sopOverviewPageTabs = useMemo(() => sopTemplate
    ? visiblePageTabs.filter(tab => !["sync", "connection"].includes(tab.id) && !tab.id.startsWith("new_overview_") && !tab.id.startsWith("main_"))
    : [], [sopTemplate, visiblePageTabs]);
  const sopNewOverviewPageTabs = useMemo(() => sopTemplate
    ? visiblePageTabs.filter(tab => tab.id.startsWith("new_overview_"))
    : [], [sopTemplate, visiblePageTabs]);
  const sopMainPageTabs = useMemo(() => sopTemplate
    ? visiblePageTabs.filter(tab => tab.id.startsWith("main_"))
    : [], [sopTemplate, visiblePageTabs]);
  const sopOverviewActive = sopTemplate && sopOverviewPageTabs.some(tab => tab.id === activeTab);
  const sopNewOverviewActive = sopTemplate && sopNewOverviewPageTabs.some(tab => tab.id === activeTab);
  const sopMainActive = sopTemplate && sopMainPageTabs.some(tab => tab.id === activeTab);
  const navigationPageTabs = useMemo(() => {
    if (orderTemplate) {
      const sourceTab = (tabName: string) => visiblePageTabs.find(tab => data?.sources.find(source => source.id === tab.id)?.tab_name === tabName);
      return [
        sourceTab("Pickups"),
        ...(orderPickListPageTabs.length ? [{ id: "__order_pick_list", label: "Pick List" }] : []),
        ...(orderRiskHoldPageTabs.length ? [{ id: "__order_risk_holds", label: "Risk & RF Holds" }] : []),
        ...visiblePageTabs.filter(tab => ["sync", "connection"].includes(tab.id)),
      ].filter((tab): tab is { id: string; label: string } => Boolean(tab));
    }
    if (!sopTemplate) return visiblePageTabs;
    return [
      ...(sopOverviewPageTabs.length ? [{ id: "__sop_overview", label: "Overview" }] : []),
      ...(sopNewOverviewPageTabs.length ? [{ id: "__sop_new_overview", label: "New Overview" }] : []),
      ...(sopMainPageTabs.length ? [{ id: "__sop_main", label: "Main" }] : []),
      ...visiblePageTabs.filter(tab => ["sync", "connection"].includes(tab.id)),
    ];
  }, [data?.sources, orderPickListPageTabs, orderRiskHoldPageTabs, orderTemplate, sopMainPageTabs, sopNewOverviewPageTabs, sopOverviewPageTabs, sopTemplate, visiblePageTabs]);
  useEffect(() => {
    if (!id || !data || !visiblePageTabs.length) return;
    const shell: CustomPageShell = {
      title: data.title,
      template_type: data.template_type,
      data_source_id: data.data_source_id,
      source_type: data.source_type,
      headers: data.headers,
      date_filter_column: data.date_filter_column,
      updated_at: data.updated_at,
      tabs: visiblePageTabs,
      show_analytics: hasCollectionAnalytics || hasProductAnalytics,
    };
    setPageShell(current => JSON.stringify(current) === JSON.stringify(shell) ? current : shell);
    try { sessionStorage.setItem(`custom-page:${id}:shell`, JSON.stringify(shell)); } catch { /* The live response remains authoritative. */ }
  }, [data, hasCollectionAnalytics, hasProductAnalytics, id, visiblePageTabs]);
  useEffect(() => {
    if (!data || data === lastCachedOrderDataRef.current) return;
    writeOrderPageDataCache(id, cacheUserScope, data);
    lastCachedOrderDataRef.current = data;
  }, [cacheUserScope, data, id]);
  useEffect(() => {
    if (!orderSourceActive || !workspaceLoaded || workspace === lastCachedOrderWorkspaceRef.current) return;
    writeOrderPageWorkspaceCache(id, cacheUserScope, workspace);
    lastCachedOrderWorkspaceRef.current = workspace;
  }, [cacheUserScope, id, orderSourceActive, workspace, workspaceLoaded]);
  const rowModalEnabled = orderTemplate || dashboardConfig.row_modal.enabled_by_sheet[activeTab] !== false;
  useEffect(() => {
    if (!data || !workspaceLoaded || connectionOnly || !visiblePageTabs.length) return;
    if (!visiblePageTabs.some(tab => tab.id === activeTab)) {
      const firstSheetTab = visiblePageTabs.find(tab => tab.id !== "connection") || visiblePageTabs[0];
      try { if (activeTabStorageKey) sessionStorage.setItem(activeTabStorageKey, firstSheetTab.id); } catch { /* Browser storage is optional. */ }
      setActiveTab(firstSheetTab.id); setPage(1); setSelectedRowIds([]); setDetailRow(null);
    }
  }, [activeTab, activeTabStorageKey, connectionOnly, data, visiblePageTabs, workspaceLoaded]);
  const navTabSelected = (tab: { id: string }) => oosTemplate && Object.prototype.hasOwnProperty.call(OOS_STATUS_BY_TAB, tab.id)
                ? !["sync", "connection"].includes(activeTab) && oosStatusTab === tab.id
                : tab.id === "__order_pick_list" ? orderPickListActive : tab.id === "__order_risk_holds" ? orderRiskHoldActive : tab.id === "__sop_overview" ? sopOverviewActive : tab.id === "__sop_new_overview" ? sopNewOverviewActive : tab.id === "__sop_main" ? sopMainActive : activeTab === tab.id;
  const navTabTarget = (tab: { id: string }) => tab.id === "__order_pick_list"
                ? (orderPickListActive ? activeTab : orderPickListPageTabs[0]?.id || "all")
                : tab.id === "__order_risk_holds"
                ? (orderRiskHoldActive ? activeTab : orderRiskHoldPageTabs[0]?.id || "all")
                : tab.id === "__sop_overview"
                ? (sopOverviewActive ? activeTab : sopOverviewPageTabs[0]?.id || "all_departments")
                : tab.id === "__sop_new_overview"
                  ? (sopNewOverviewActive ? activeTab : sopNewOverviewPageTabs[0]?.id || "new_overview_retail")
                  : tab.id === "__sop_main"
                    ? (sopMainActive ? activeTab : sopMainPageTabs[0]?.id || "main_all")
                  : tab.id;
  const inPanel = useWorkspaceSubtabs(
    navigationPageTabs.map(({ id: key, label }) => ({ key, label })),
    navigationPageTabs.find(navTabSelected)?.id,
    key => selectTab(navTabTarget({ id: key })),
  );
  const detailSections = useMemo(() => {
    const grouped: Record<DetailSection, string[]> = { overview: [], contact: [], web: [], other: [] };
    (data?.headers || []).forEach(header => grouped[detailSectionForHeader(header)].push(header));
    if (!grouped.overview.length) grouped.overview = (data?.headers || []).slice(0, 6);
    return grouped;
  }, [data?.headers]);
  const selectTab = (tab: string) => {
    if (Object.keys(inlineDrafts).length && !window.confirm("Discard unsaved cell changes before switching tabs?")) return;
    setInlineDrafts({}); setInlineError("");
    if (oosTemplate && Object.prototype.hasOwnProperty.call(OOS_STATUS_BY_TAB, tab)) {
      const status = OOS_STATUS_BY_TAB[tab];
      try { if (activeTabStorageKey) sessionStorage.setItem(activeTabStorageKey, "all"); } catch { /* Browser storage is optional. */ }
      setActiveTab("all"); setOosStatusTab(tab); setColumnsMenuDeleteTargets([]); setColumnsMenuDeleteOpen(false);
      setColumnFilters(current => {
        const next = { ...current };
        if (status) next.Status = status;
        else delete next.Status;
        return next;
      });
      setPage(1); setSelectedRowIds([]); setDetailRow(null);
      return;
    }
    try { if (activeTabStorageKey) sessionStorage.setItem(activeTabStorageKey, tab); } catch { /* Browser storage is optional. */ }
    setActiveTab(tab); setColumnsMenuDeleteTargets([]); setColumnsMenuDeleteOpen(false);
    if (data?.source_type === "database" && sourceFeatures.managedTabs && !tab.startsWith("connection-")) {
      setPage(1); setSelectedRowIds([]); setDetailRow(null);
      return;
    }
    setPage(1); setSearchInput(""); setSearch("");
    setColumnFilters((current): Record<string, string> => productsSource ? { Vendor: current.Vendor || "" } : {});
    setSortCol(undefined); setSortDir("asc"); setSelectedRowIds([]); setDetailRow(null);
  };

  const persistVisibleColumns = (nextVisible: Record<string, boolean>) => {
    if (!data) return;
    const selected = activeTableHeaders.filter(header => nextVisible[header] !== false);
    const nextWorkspace = {
      ...workspace,
      dashboard: {
        ...(workspace.dashboard || {}),
        visible_columns_by_tab: { ...(workspace.dashboard?.visible_columns_by_tab || {}), [activeTab]: selected },
      },
    };
    setVisibleColumns(nextVisible);
    setWorkspace(nextWorkspace);
    void api.customPages.saveWorkspace(data.id, nextWorkspace).catch(requestError => setInlineError(requestError?.message || "Visible columns could not be saved."));
  };
  const toggleColumn = (column: string) => persistVisibleColumns({ ...visibleColumns, [column]: visibleColumns[column] === false });
  const resetColumns = () => data && persistVisibleColumns(Object.fromEntries(data.headers.map(header => [header, activeTableHeaders.includes(header)])));
  const pickerColumn = activeColumnPicker?.column || "";
  const pickerOverride = workspace.column_overrides?.[pickerColumn];
  const pickerColors = columnColorValue === null ? pickerOverride : resolveColumnColors(pickerOverride, columnColorValue);
  const pickerOwnColors: ColumnColors | undefined = columnColorValue === null ? pickerOverride : pickerOverride?.valueColors?.[colorValueKey(columnColorValue)];
  const pickerValues = columnColorOptions([
    ...(data?.filter_options?.[pickerColumn] || []),
    ...(tableDropdownOptions[pickerColumn] || []),
    ...baseRows.map(row => String(row[pickerColumn] ?? "").trim()).filter(Boolean),
    ...Object.keys(pickerOverride?.valueColors || {}),
    columnColorValue,
  ]);
  const updateColumnOverride = (column: string, patch: ColumnColorPatch, value?: string | null) => {
    if (!data) return;
    const currentOverrides = workspace.column_overrides || {};
    const existing = currentOverrides[column] || {};
    const nextItem = patchColumnColors(existing, patch, value);
    const nextOverrides = { ...currentOverrides };
    if (Object.keys(nextItem).length) nextOverrides[column] = nextItem;
    else delete nextOverrides[column];

    const nextWorkspace: CustomPageWorkspace = {
      ...workspace,
      column_overrides: nextOverrides,
    };
    try {
      localStorage.setItem(`custom-page:${data.id}:column-overrides`, JSON.stringify(nextOverrides));
    } catch { /* Browser storage is optional. */ }
    setWorkspace(nextWorkspace);
    void api.customPages.saveWorkspace(data.id, nextWorkspace).catch(requestError => {
      setInlineError(requestError?.message || "Column customization could not be saved.");
    });
  };
  const updateColumnMenuOrder = (from: string, to: string) => {
    if (!data || !from || from === to) return;
    const next = [...columnMenuOrderRef.current];
    const fromIndex = next.indexOf(from);
    const toIndex = next.indexOf(to);
    if (fromIndex < 0 || toIndex < 0) return;
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    const storageKey = `custom-page:${data.id}:${activeTab}`;
    columnMenuOrderRef.current = next;
    setColumnMenuOrder(next);
    persistLocalPreference(`${storageKey}:column-order`, next);
    window.dispatchEvent(new CustomEvent("custom-page-column-order", { detail: { storageKey, order: next } }));
  };
  const persistColumnMenuOrder = () => {
    if (!data) return;
    const next = columnMenuOrderRef.current;
    const nextWorkspace = { ...workspace, column_order_by_tab: { ...(workspace.column_order_by_tab || {}), [activeTab]: next } };
    setWorkspace(nextWorkspace);
    void api.customPages.saveWorkspace(data.id, nextWorkspace).catch(requestError => setInlineError(requestError?.message || "The new column order could not be saved."));
  };
  const replaceActiveColumnOrder = (orderedActiveColumns: string[]) => {
    if (!data) return;
    const activeSet = new Set(activeTableHeaders);
    const queue = orderedActiveColumns.filter(header => activeSet.has(header));
    const next = columnMenuOrderRef.current.map(header => activeSet.has(header) ? (queue.shift() || header) : header);
    const storageKey = `custom-page:${data.id}:${activeTab}`;
    columnMenuOrderRef.current = next;
    setColumnMenuOrder(next);
    persistLocalPreference(`${storageKey}:column-order`, next);
    window.dispatchEvent(new CustomEvent("custom-page-column-order", { detail: { storageKey, order: next } }));
    persistColumnMenuOrder();
  };
  const deleteColumn = async (requestedColumns: string[]) => {
    const columns = requestedColumns.filter(column => column && column !== "Source Sheet" && column !== "Last synced / updated" && column !== productSharedKey);
    if (!id || !data || !columns.length || deleteColumnBusy) return;
    const sourceId = data.source_type === "sheet" ? (data.active_source_id || data.sources[0]?.id) : undefined;
    setDeleteColumnBusy(true); setInlineError("");
    try {
      // Sheet columns shift after each deletion, so delete sequentially by name.
      for (const column of columns) {
        try {
          await api.customPages.deleteColumn(id, column, sourceId);
        } catch (requestError: any) {
          // A previous attempt may have completed server-side before a local UI
          // failure. Treat only an already-missing column as a successful retry.
          if (requestError?.status !== 404 || requestError?.message !== "Column not found") throw requestError;
        }
      }
      const removed = new Set(columns);
      const nextOrderByTab = Object.fromEntries(Object.entries(workspace.column_order_by_tab || {}).map(([tab, order]) => [tab, order.filter(header => !removed.has(header))]));
      const nextVisibleByTab = Object.fromEntries(Object.entries(workspace.dashboard?.visible_columns_by_tab || {}).map(([tab, headers]) => [tab, headers.filter(header => !removed.has(header))]));
      const nextPinnedByTab = Object.fromEntries(Object.entries(workspace.dashboard?.pinned_columns_by_tab || {}).map(([tab, headers]) => [tab, headers.filter(header => !removed.has(header))]));
      const nextDropdownOptions = { ...(workspace.dropdown_options_by_column || {}) };
      columns.forEach(column => delete nextDropdownOptions[column]);
      const nextWorkspace: CustomPageWorkspace = {
        ...workspace,
        column_order_by_tab: nextOrderByTab,
        dropdown_options_by_column: nextDropdownOptions,
        modal_fields_by_source: Object.fromEntries(Object.entries(workspace.modal_fields_by_source).map(([source, headers]) => [source, headers.filter(header => !removed.has(header))])),
        modal_field_sizes_by_source: Object.fromEntries(Object.entries(workspace.modal_field_sizes_by_source).map(([source, sizes]) => [source, Object.fromEntries(Object.entries(sizes).filter(([header]) => !removed.has(header)))])),
        modal_kpis_by_source: Object.fromEntries(Object.entries(workspace.modal_kpis_by_source).map(([source, headers]) => [source, headers.filter(header => !removed.has(header))])),
        product_tabs: workspace.product_tabs?.map(tab => ({ ...tab, columns: tab.columns.filter(header => !removed.has(header)) })),
        dashboard: { ...(workspace.dashboard || {}), visible_columns_by_tab: nextVisibleByTab, pinned_columns_by_tab: nextPinnedByTab },
      };
      setWorkspace(nextWorkspace);
      await api.customPages.saveWorkspace(id, nextWorkspace);
      const nextOrder = columnMenuOrder.filter(header => !removed.has(header));
      columnMenuOrderRef.current = nextOrder;
      setColumnMenuOrder(nextOrder);
      persistLocalPreference(`custom-page:${data.id}:${activeTab}:column-order`, nextOrder);
      setVisibleColumns(current => { const next = { ...current }; columns.forEach(column => delete next[column]); return next; });
      setColumnFilters(current => { const next = { ...current }; columns.forEach(column => delete next[column]); return next; });
      await fetchData();
    } catch (requestError: any) {
      setInlineError(requestError?.message || "The selected columns could not be deleted.");
      await fetchData();
      throw requestError;
    } finally { setDeleteColumnBusy(false); }
  };
  const deleteColumnsFromMenu = async () => {
    if (!columnsMenuDeleteTargets.length) return;
    try {
      await deleteColumn(columnsMenuDeleteTargets);
      setColumnsMenuDeleteTargets([]);
      setColumnsMenuDeleteOpen(false);
    } catch { /* The inline error above retains the backend message. */ }
  };
  const sortColumn = (column: string) => {
    if (!tools.sorting) return;
    if (sortCol !== column) { setSortCol(column); setSortDir("asc"); }
    else if (sortDir === "asc") setSortDir("desc");
    else { setSortCol(undefined); setSortDir("asc"); }
  };
  const toggleSelectAll = () => {
    const pageIds = tableRows.filter(row => row._klaviyo_group !== "true").map((row, index) => row._row_id || String(index));
    setSelectedRowIds(previous => pageIds.every(rowId => previous.includes(rowId)) ? previous.filter(rowId => !pageIds.includes(rowId)) : Array.from(new Set([...previous, ...pageIds])));
  };
  const toggleSelectRow = (rowId: string) => setSelectedRowIds(previous => previous.includes(rowId) ? previous.filter(item => item !== rowId) : [...previous, rowId]);

  const exportVisibleRows = async () => {
    if (!data || exporting) return;
    setExporting(true); setInlineError("");
    try {
      let exportRows: Array<Record<string, string>>;
      if (orderTemplate) {
        exportRows = [...orderSortedRows];
      } else {
        const sourceId = sourceQueryTab !== "database" && sourceQueryTab !== "all" && sourceQueryTab !== "connection" && sourceQueryTab !== "sync" ? sourceQueryTab : undefined;
        const adsRecordType = data.data_source_id === "ads" ? ({ overview: "ads", conversions: "conversions", "order-tracking": "order-tracking" } as Record<string, string>)[activeTab] : undefined;
        const sopSourceFilter: Record<string, string> | undefined = data.data_source_id === "sop"
          ? activeTab === "all_departments"
            ? { "_SOP Source": "Departments" }
            : activeTab === "main_all"
              ? { "_SOP Source": "Main", "Level": "Procedure" }
            : activeTab === "first_overview"
              ? undefined
              : ["listings", "wholesale_cs", "custom_tasks"].includes(activeTab) || activeTab.startsWith("dept_") || activeTab.startsWith("new_overview_") || activeTab.startsWith("main_")
                ? { "_SOP Tab": activeTab }
                : undefined
          : undefined;
        const exportFilters = adsRecordType
          ? { ...columnFilters, "_Ads Record Type": adsRecordType }
          : sopSourceFilter
            ? { ...columnFilters, ...sopSourceFilter }
            : columnFilters;
        const request = (requestedPage: number) => api.customPages.getData(data.id, { source_id: sourceId, search, page: requestedPage, limit: 500, sort_col: requestSortCol, sort_dir: requestSortDir, filters: exportFilters, date_from: dateFrom || undefined, date_to: dateTo || undefined, product_store: productStore, analytics_window: requestAnalyticsWindow });
        const first = await request(1);
        exportRows = [...first.rows];
        // Fetch the remaining pages in parallel (4 at a time), keeping page order.
        const pages = Array.from({ length: Math.max(0, first.total_pages - 1) }, (_, index) => index + 2);
        for (let start = 0; start < pages.length; start += 4) {
          const responses = await Promise.all(pages.slice(start, start + 4).map(request));
          responses.forEach(response => exportRows.push(...response.rows));
        }
        if (auditClientSort && sortCol) {
          const direction: 1 | -1 = sortDir === "desc" ? -1 : 1;
          exportRows.sort((left, right) => compareCells(left[sortCol], right[sortCol], direction));
        }
      }
    const exportHeaders = activeTableHeaders.filter(header => visibleColumns[header] !== false);
    const csvCell = (value: unknown) => {
      let text = String(value ?? "");
      // Prevent spreadsheet applications from evaluating imported cell values as formulas.
      if (/^[=+\-@]/.test(text.trimStart())) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const csv = [exportHeaders, ...exportRows.map(row => exportHeaders.map(header => row[header] ?? ""))]
      .map(values => values.map(csvCell).join(","))
      .join("\r\n");
    const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const fileBase = `${data.title}-${activeTab}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom-page";
    link.href = url;
    link.download = `${fileBase}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    } catch (requestError: any) {
      setInlineError(requestError?.message || "Could not export the complete filtered dataset.");
    } finally {
      setExporting(false);
    }
  };

  const deletePage = async () => {
    if (!id || !data || deletePageBusy) return;
    setDeletePageBusy(true); setDeletePageError("");
    try {
      await api.customPages.delete(id);
      setDeletePageOpen(false);
      try { sessionStorage.removeItem(`custom-page:${id}:shell`); } catch { /* Browser storage is optional. */ }
      clearOrderPageCache(id, cacheUserScope);
      window.dispatchEvent(new Event("tdo:custom-pages-changed"));
      // The sidebar refreshes its list from the event above. Do not make the
      // user wait for a second list request before leaving the deleted page.
      navigate("/", { replace: true });
    }
    catch (deleteError: any) { setDeletePageError(deleteError?.message || "Failed to delete custom page."); }
    finally { setDeletePageBusy(false); }
  };

  const openDatabaseRow = (row: Record<string, string>) => {
    if (!data?.database_config) return;
    setRowError("");
    setRowEditor({ rowId: row._row_id, values: Object.fromEntries(data.database_config.columns.map(column => [column.name, row[column.name] || ""])) });
  };

  const saveDatabaseRow = async () => {
    if (!id || !rowEditor) return;
    setRowSaving(true); setRowError("");
    try {
      if (rowEditor.rowId) await api.customPages.updateRow(id, rowEditor.rowId, rowEditor.values);
      else await api.customPages.createRow(id, rowEditor.values);
      setRowEditor(null); setSelectedRowIds([]); await fetchData();
    } catch (requestError: any) {
      setRowError(requestError?.message || "Failed to save record.");
    } finally { setRowSaving(false); }
  };

  const deleteSelectedRows = async () => {
    if (!id || !selectedRowIds.length) return;
    const realRowIds = selectedRowIds.filter(rowId => !rowId.startsWith("new-row-"));
    const newDraftIds = selectedRowIds.filter(rowId => rowId.startsWith("new-row-"));
    const count = selectedRowIds.length;
    const confirmMessage = count === 1
      ? "Delete the selected database record?"
      : `Delete the ${count} selected database records?`;
    if (!window.confirm(confirmMessage)) return;

    if (newDraftIds.length) {
      setInlineDrafts(current => {
        const next = { ...current };
        newDraftIds.forEach(rId => { delete next[rId]; });
        return next;
      });
      setData(current => current ? {
        ...current,
        rows: current.rows.filter((row, index) => !newDraftIds.includes(row._row_id || String(index))),
      } : current);
    }

    if (!realRowIds.length) {
      setSelectedRowIds([]);
      return;
    }

    setInlineSaving(true);
    setInlineError("");
    try {
      if (data?.source_type === "database") {
        await api.customPages.deleteRowsBulk(id, realRowIds);
      } else {
        for (const rowId of realRowIds) {
          await api.customPages.deleteRow(id, rowId);
        }
      }
      setSelectedRowIds([]);
      await fetchData();
    } catch (requestError: any) {
      setInlineError(requestError?.message || "Failed to delete selected rows.");
    } finally {
      setInlineSaving(false);
    }
  };

  const deleteDatabaseRow = async () => {
    if (!id || !rowEditor?.rowId || !window.confirm("Delete this database record?")) return;
    setRowSaving(true); setRowError("");
    try {
      await api.customPages.deleteRow(id, rowEditor.rowId);
      setRowEditor(null); setSelectedRowIds([]); await fetchData();
    } catch (requestError: any) {
      setRowError(requestError?.message || "Failed to delete record.");
    } finally { setRowSaving(false); }
  };

  const changeInlineCell = (rowId: string, column: string, value: string) => {
    if (!data) return;
    setInlineDrafts(current => {
      const base = baseRows.find((row, index) => (row._row_id || String(index)) === rowId) || {};
      const existing = current[rowId] || Object.fromEntries(data.headers.filter(header => header !== "Last synced / updated" && header !== "Source Sheet" && !header.startsWith("_")).map(header => [header, base[header] || ""]));
      return { ...current, [rowId]: { ...existing, [column]: value } };
    });
    setInlineError("");
  };

  const saveInlineChanges = async (draftsToSave = inlineDrafts, throwOnError = false): Promise<boolean> => {
    if (!id || !data) return false;
    const changedRows = Object.entries(draftsToSave)
      .filter(([rowId, values]) => !rowId.startsWith("new-row-") || Object.values(values).some(value => value.trim()))
      .map(([rowId, values]) => ({
        ...(rowId.startsWith("new-row-") ? {} : { id: rowId }),
        values: Object.fromEntries(data.headers.filter(header => header !== "Last synced / updated" && header !== "Source Sheet" && !header.startsWith("_")).map(header => [header, values[header] || ""])),
      }));
    if (!changedRows.length) { setInlineDrafts({}); return true; }
    setInlineSaving(true); setInlineError("");
    try {
      if (orderTemplate) {
        if (!orderDashboard) throw new Error("Order data is still loading. Try again in a moment.");
        let latest = orderDashboard;
        for (const [rowId, values] of Object.entries(draftsToSave)) {
          let record = latest.queues.flatMap(queue => queue.rows).find(row => row.key === rowId);
          const base = baseRows.find((row, index) => (row._row_id || String(index)) === rowId);
          if (!record || !base) continue;
          const changed = Object.fromEntries(Object.entries(values).filter(([column, value]) => value !== (base[column] || "")));
          const nextWorkStatus = changed["Work Status"];
          const nextAssignee = changed.Assignee;
          if (nextWorkStatus !== undefined || nextAssignee !== undefined) {
            if (record.identity_warning || record.identity_review_required) throw new Error("Resolve this item's source identity before assigning dashboard work.");
            const status = normalizeOrderWorkStatus(nextWorkStatus || record.work.status) as WorkStatus;
            if (!status || status.length > 60) throw new Error("Work status must be between 1 and 60 characters.");
            const assignee = nextAssignee === undefined || nextAssignee === (base.Assignee || "")
              ? record.work.assignee_id
              : nextAssignee === "Unassigned"
                ? null
                : latest.users.find(user => user.name === nextAssignee)?.id;
            if (assignee === undefined) throw new Error("Choose an active backend user for Assignee.");
            latest = await orderManagementApi.saveWork(id, record.key, {
              status,
              assignee_id: assignee,
              notes: record.work.notes,
              expected_version: record.work.version,
              expected_source_version: record.source_version,
              acknowledge_source_change: record.conflict,
            });
            record = latest.queues.flatMap(queue => queue.rows).find(row => row.key === rowId);
            if (!record) throw new Error("The edited order item is no longer available.");
            delete changed["Work Status"];
            delete changed.Assignee;
          }
          let mergedKeys: string[] = [];
          try {
            const parsed = JSON.parse(base._merged_record_keys || "[]");
            if (Array.isArray(parsed)) mergedKeys = parsed.filter(value => typeof value === "string");
          } catch { /* Invalid private projection metadata is treated as an ordinary row. */ }
          const mergedRecords = mergedKeys.map(key => latest.queues.flatMap(queue => queue.rows).find(row => row.key === key)).filter(Boolean) as OrderRecord[];
          const sourceChangesByRecord = new Map<string, Record<string, string>>();
          for (const [column, value] of Object.entries(changed)) {
            const combinedSources = combinedRiskHoldColumnSources.get(column);
            if (combinedSources?.length && mergedRecords.length) {
              const source = combinedSources.find(candidate => mergedRecords.some(item => item.queue === candidate.queue));
              const targets = source
                ? mergedRecords.filter(item => item.queue === source.queue && item.editable_fields?.includes(source.field))
                : [];
              if (targets.length !== 1) throw new Error(`This combined ${column} value maps to ${targets.length || "no"} source rows. Open the source row to edit it safely.`);
              sourceChangesByRecord.set(targets[0].key, { ...(sourceChangesByRecord.get(targets[0].key) || {}), [source!.field]: value });
            } else if (record.editable_fields?.includes(column)) {
              sourceChangesByRecord.set(record.key, { ...(sourceChangesByRecord.get(record.key) || {}), [column]: value });
            }
          }
          for (const [targetKey, sourceChanges] of sourceChangesByRecord) {
            const target = latest.queues.flatMap(queue => queue.rows).find(row => row.key === targetKey);
            if (!target) throw new Error("The edited order item is no longer available.");
            latest = await orderManagementApi.updateRow(id, targetKey, {
              expected_source_version: target.source_version,
              changes: sourceChanges,
            });
          }
          record = latest.queues.flatMap(queue => queue.rows).find(row => row.key === rowId);
          if (!record) throw new Error("The edited order item is no longer available.");
        }
        setOrderDashboard(latest);
        void fetchData(false, true);
      } else if (data.source_type === "database") {
        await api.customPages.saveRowsBulk(id, changedRows);
      } else {
        const updates = Object.entries(draftsToSave).flatMap(([rowId, values]) => {
          const base = baseRows.find((row, index) => (row._row_id || String(index)) === rowId);
          if (!base) return [];
          return data.headers
            .filter(header => header !== "Source Sheet" && header !== "Last synced / updated" && !header.startsWith("_") && (values[header] || "") !== (base[header] || ""))
            .map(column => ({ row_id: rowId, column, value: values[column] || "" }));
        });
        if (updates.length) await api.customPages.updateSheetCells(id, updates);
      }
      setInlineDrafts(current => Object.fromEntries(Object.entries(current).filter(([rowId, values]) => {
        const saved = draftsToSave[rowId];
        return !saved || Object.keys(saved).some(column => values[column] !== saved[column]);
      })));
      setSelectedRowIds([]);
      const updatedAt = new Date().toISOString();
      setData(current => current ? {
        ...current,
        rows: current.rows.map((row, index) => {
          const rowId = row._row_id || String(index);
          return draftsToSave[rowId] ? { ...row, ...draftsToSave[rowId], "Last synced / updated": updatedAt } : row;
        }),
      } : current);
      return true;
    } catch (requestError: any) {
      setInlineError(requestError?.message || "Failed to save inline changes.");
      if (throwOnError) throw requestError;
      return false;
    } finally { setInlineSaving(false); }
  };

  const addColumn = async (name: string, type: CustomColumnType, options: string[], initialValue = "") => {
    if (!id || !data || !name.trim()) return;
    if (orderTemplate) {
      if (!orderDashboard || !orderColumnTargetQueue) throw new Error("Choose an order queue first.");
      const group = orderColumnTargetQueue.groups.includes(orderGroup) ? orderGroup : orderColumnTargetQueue.groups[0] || "";
      orderSaved(await orderManagementApi.addColumn(id, { queue: combinedRiskHoldSource ? "RISKEY + RF Hold Orders" : orderColumnTargetQueue.name, group, name: name.trim(), column_type: type === "number" ? "text" : type, options, initial_value: initialValue, expected_sheet_url: orderDashboard.page.sheet_url }));
      return;
    }
    const columnName = name.trim();
    const sourceId = data.source_type === "sheet" ? (data.active_source_id || data.sources[0]?.id) : undefined;
    setInlineError("");
    setData(current => {
      if (!current || current.headers.some(header => header.toLocaleLowerCase() === columnName.toLocaleLowerCase())) return current;
      const databaseColumn = { name: columnName, type: (["dropdown", "emoji", "color"].includes(type) ? "text" : type) as "text" | "number" | "boolean" | "date" | "url", ui_type: type, options, required: false, filterable: false };
      return {
        ...current,
        headers: [...current.headers, columnName],
        rows: current.rows.map(row => ({ ...row, [columnName]: initialValue })),
        filter_options: { ...(current.filter_options || {}), [columnName]: options },
        column_types: { ...current.column_types, [columnName]: type === "number" ? "number" : type },
        column_metadata: { ...(current.column_metadata || {}), [columnName]: { name: columnName, type: databaseColumn.type, ui_type: type, options, source_key: sourceId || "database" } },
        database_config: current.database_config
          ? { ...current.database_config, columns: [...current.database_config.columns, databaseColumn] }
          : current.database_config,
      };
    });
    setVisibleColumns(current => ({ ...current, [columnName]: true }));
    if (sourceId) {
      setColumnsByTab(current => ({
        ...current,
        [sourceId]: Array.from(new Set([...(current[sourceId] || []), columnName])),
        all: Array.from(new Set([...(current.all || []), columnName])),
      }));
    }
    const payload = { name: columnName, type: (["dropdown", "emoji", "color"].includes(type) ? "text" : type) as "text" | "number" | "boolean" | "date" | "url", column_type: type === "number" ? "text" as const : type, options, initial_value: initialValue, source_id: sourceId };
    try {
      await api.customPages.addColumn(id, payload);
      if (activeProductTab) {
        const nextTabs = (workspace.product_tabs || []).map(tab => tab.id === activeProductTab.id ? { ...tab, columns: [...tab.columns, columnName] } : tab);
        const visibleColumnsByTab = { ...(workspace.dashboard?.visible_columns_by_tab || {}), [activeProductTab.id]: [...(productSharedKey ? [productSharedKey] : []), ...activeProductTab.columns, columnName] };
        const next = { ...workspace, product_tabs: nextTabs, ...(type === "dropdown" ? { dropdown_options_by_column: { ...(workspace.dropdown_options_by_column || {}), [columnName]: options } } : {}), dashboard: { ...(workspace.dashboard || {}), visible_columns_by_tab: visibleColumnsByTab } };
        setWorkspace(next);
        void api.customPages.saveWorkspace(id, next).then(response => {
          const config = response.config || next;
          setWorkspace(current => ({ ...current, ...config, product_tabs: nextTabs, dashboard: config.dashboard || next.dashboard }));
        }).catch(error => setInlineError(error?.message || "The column was added, but its visibility setting could not be saved."));
      } else {
        const visibleForTab = workspace.dashboard?.visible_columns_by_tab?.[activeTab] || activeTableHeaders;
        const visibleColumnsByTab = {
          ...(workspace.dashboard?.visible_columns_by_tab || {}),
          [activeTab]: Array.from(new Set([...visibleForTab, columnName])),
        };
        const next = { ...workspace, ...(type === "dropdown" ? { dropdown_options_by_column: { ...(workspace.dropdown_options_by_column || {}), [columnName]: options } } : {}), dashboard: { ...(workspace.dashboard || {}), visible_columns_by_tab: visibleColumnsByTab } };
        setWorkspace(next);
        void api.customPages.saveWorkspace(id, next).then(response => {
          const config = response.config || next;
          setWorkspace(current => ({ ...current, ...config, dashboard: config.dashboard || next.dashboard }));
        }).catch(error => setInlineError(error?.message || "The column was added, but its visibility setting could not be saved."));
      }
    } catch (requestError: any) {
      setInlineError(`${columnName} was removed because it could not be saved: ${requestError?.message || "Google Sheets update failed."}`);
      setData(current => {
        if (!current) return current;
        return {
          ...current,
          headers: current.headers.filter(header => header !== columnName),
          rows: current.rows.map(row => { const next = { ...row }; delete next[columnName]; return next; }),
          filter_options: Object.fromEntries(Object.entries(current.filter_options || {}).filter(([header]) => header !== columnName)),
          column_types: Object.fromEntries(Object.entries(current.column_types || {}).filter(([header]) => header !== columnName)),
          column_metadata: Object.fromEntries(Object.entries(current.column_metadata || {}).filter(([header]) => header !== columnName)),
          database_config: current.database_config
            ? { ...current.database_config, columns: current.database_config.columns.filter(column => column.name !== columnName) }
            : current.database_config,
        };
      });
      setVisibleColumns(current => { const next = { ...current }; delete next[columnName]; return next; });
      setInlineDrafts(current => Object.fromEntries(Object.entries(current).map(([rowId, values]) => { const next = { ...values }; delete next[columnName]; return [rowId, next]; })));
      if (sourceId) setColumnsByTab(current => ({ ...current, [sourceId]: (current[sourceId] || []).filter(header => header !== columnName), all: (current.all || []).filter(header => header !== columnName) }));
      throw requestError;
    }
  };

  const applyDropdownOptions = (columnName: string, options: string[]) => {
    setData(current => current ? {
      ...current,
      filter_options: { ...current.filter_options, [columnName]: options },
      column_metadata: current.column_metadata?.[columnName] ? { ...current.column_metadata, [columnName]: { ...current.column_metadata[columnName], options } } : current.column_metadata,
      database_config: current.database_config ? {
        ...current.database_config,
        columns: current.database_config.columns.map(column => column.name === columnName ? { ...column, options } : column),
      } : current.database_config,
    } : current);
  };

  const createDropdownOption = async (columnName: string, value: string) => {
    if (!id || !data) return null;
    const cleanValue = value.trim();
    if (!cleanValue) return null;
    if (data.source_type === "sheet") {
      const existing = configuredOptionsByColumn[columnName] || [];
      const matched = existing.find(option => option.toLocaleLowerCase() === cleanValue.toLocaleLowerCase());
      if (matched) return matched;
      const options = [...existing, cleanValue];
      applyDropdownOptions(columnName, options);
      const next = { ...workspace, dropdown_options_by_column: { ...(workspace.dropdown_options_by_column || {}), [columnName]: options } };
      setWorkspace(next);
      await api.customPages.saveWorkspace(id, next);
      return cleanValue;
    }
    const response = await api.customPages.addColumnOption(id, columnName, cleanValue);
    applyDropdownOptions(response.column, response.options);
    return response.options.find(option => option.toLocaleLowerCase() === cleanValue.toLocaleLowerCase()) || response.value;
  };

  const removeDropdownOption = async (columnName: string, value: string) => {
    if (!id || !data) return false;
    if (data.source_type === "sheet") {
      const options = (configuredOptionsByColumn[columnName] || []).filter(option => option.toLocaleLowerCase() !== value.toLocaleLowerCase());
      applyDropdownOptions(columnName, options);
      const next = { ...workspace, dropdown_options_by_column: { ...(workspace.dropdown_options_by_column || {}), [columnName]: options } };
      setWorkspace(next);
      await api.customPages.saveWorkspace(id, next);
      return true;
    }
    const response = await api.customPages.deleteColumnOption(id, columnName, value);
    applyDropdownOptions(response.column, response.options);
    return true;
  };

  const clearCustomColumn = async (columnName: string) => {
    if (!id || !data) return;
    const sourceId = data.source_type === "sheet" ? (data.active_source_id || data.sources[0]?.id) : undefined;
    setInlineError("");
    try {
      await api.customPages.clearColumnValues(id, columnName, sourceId);
      setInlineDrafts(current => Object.fromEntries(Object.entries(current).map(([rowId, values]) => {
        const next = { ...values };
        delete next[columnName];
        return [rowId, next];
      })));
      setData(current => current ? { ...current, rows: current.rows.map(row => ({ ...row, [columnName]: "" })) } : current);
    } catch (requestError: any) {
      setInlineError(requestError?.message || `The ${columnName} column could not be reset.`);
      throw requestError;
    }
  };

  const applyCustomColumn = async (columnName: string, value: string) => {
    if (!id || !data || !value) return;
    const sourceId = data.source_type === "sheet" ? (data.active_source_id || data.sources[0]?.id) : undefined;
    setInlineError("");
    try {
      await api.customPages.applyColumnValue(id, columnName, value, sourceId);
      setInlineDrafts(current => Object.fromEntries(Object.entries(current).map(([rowId, values]) => {
        const next = { ...values };
        delete next[columnName];
        return [rowId, next];
      })));
      setData(current => current ? { ...current, rows: current.rows.map(row => ({ ...row, [columnName]: value })) } : current);
    } catch (requestError: any) {
      setInlineError(requestError?.message || `The ${columnName} value could not be applied to the whole column.`);
      throw requestError;
    }
  };

  useEffect(() => {
    if (!Object.keys(inlineDrafts).length || inlineSaving || inlineError) return;
    const timer = window.setTimeout(() => { void saveInlineChanges(inlineDrafts); }, 500);
    return () => window.clearTimeout(timer);
  }, [inlineDrafts, inlineSaving, inlineError]);

  const openSheetImport = () => {
    setImportSheetUrl(""); setImportTabName("Sheet1"); setImportTabs([]);
    setImportError(""); setImportResult(""); setSkipImportDuplicates(true); setImportOpen(true);
  };

  const importGoogleSheet = async () => {
    if (!id || !importSheetUrl.trim() || !importTabName.trim()) return;
    setImportLoading(true); setImportError(""); setImportResult("");
    try {
      const result = await api.customPages.importSheet(id, {
        sheet_url: importSheetUrl.trim(), tab_name: importTabName.trim(), skip_duplicates: skipImportDuplicates,
      });
      setImportResult(`Imported ${result.imported} rows${result.skipped ? ` · skipped ${result.skipped} duplicates` : ""}.`);
      setSelectedRowIds([]); await fetchData();
    } catch (requestError: any) {
      setImportError(requestError?.message || "Failed to import Google Sheet.");
    } finally { setImportLoading(false); }
  };

  const modalSourceKey = useMemo(() => {
    if (!data || !detailRow) return "default";
    if (detailRow._source_id) return detailRow._source_id;
    const rowId = String(detailRow._row_id || "");
    if (data.source_type === "database") return rowId.startsWith("connection-") && rowId.includes(":") ? rowId.slice(0, rowId.indexOf(":")) : "database";
    return rowId.includes(":") ? rowId.slice(0, rowId.indexOf(":")) : (data.active_source_id || data.sources[0]?.id || "sheet");
  }, [data, detailRow]);
  const orderModalWorkRecord = useMemo(() => {
    if (!orderTemplate || !detailRow || !orderDashboard) return undefined;
    const recordKey = String(detailRow._row_id || "");
    return orderDashboard.queues.flatMap(queue => queue.rows).find(record => record.key === recordKey);
  }, [detailRow, orderDashboard, orderTemplate]);
  const modalRecordName = useMemo(() => {
    if (!detailRow) return "";
    if (adsRecordTemplate) return detailRow.Name || (detailRow.Level === "Ad" ? detailRow["Ad / Creative"] : detailRow.Campaign) || "Campaign";
    const semanticType = data?.data_source_id || data?.template_type;
    if (productsSource || getCustomPageTemplateCapabilities(semanticType).recordPresentation === "products") return commerceRecordTitle(detailRow, "products");
    if (semanticType === "collection") return commerceRecordTitle(detailRow, "collection");
    if (semanticType === "order" && detailRow["Order #"]?.trim()) return `Order ${detailRow["Order #"].trim()}`;
    if (semanticType === "oos" && detailRow.Style?.trim()) return detailRow.Style.trim();
    const preferred = semanticType === "audit"
      ? ["Error / What to Check", "ID", "Subcategory", "Main Category"]
      : semanticType === "sop"
      ? ["Task", "Description", "Owner"]
      : semanticType === "klaviyo"
      ? ["Message", "Message Name", "Subject", "Attribute", "Parent", "Name", "Title"]
      : getCustomPageTemplateCapabilities(semanticType).recordPresentation === "products"
      ? ["Product", "Product Name", "Product Title", "Title", "Name", "Style Number"]
      : ["Collection", "Collection Name", "Collection Title", "Title", "Name"];
    const entries = Object.entries(detailRow);
    const usable = (value: unknown) => {
      const text = String(value ?? "").trim();
      return text
        && text.toLocaleLowerCase() !== "untitled collection"
        && !/^https?:\/\//i.test(text)
        && !/^[-+]?\d+(?:\.\d+)?$/.test(text)
        ? text
        : "";
    };
    for (const wanted of preferred) {
      const match = entries.find(([header]) => header.trim().toLocaleLowerCase() === wanted.toLocaleLowerCase());
      const name = usable(match?.[1]);
      if (name) return name;
    }
    const named = entries.find(([header, value]) => /(?:collection|product|title|name|style)/i.test(header) && usable(value));
    const namedValue = usable(named?.[1]);
    if (namedValue) return namedValue;
    const firstText = entries.find(([header, value]) => !/^_|url|image|date|time|rank|views|products?|id$/i.test(header.trim()) && usable(value));
    return usable(firstText?.[1]);
  }, [data?.data_source_id, data?.template_type, detailRow, productsSource, adsRecordTemplate]);
  const orderSourceTabs = useOrderSourceTabs(detailRow, auth, productsSource || orderTemplate || activeDataSourceId === "shipping" || activeDataSourceId === "order", productsSource);
  const modalTagRecordKey = useMemo(() => {
    if (!detailRow) return "";
    const semanticType = data?.data_source_id || data?.template_type;
    if (semanticType === "klaviyo") return String(detailRow["Message ID"] || detailRow._row_id || "");
    if (semanticType === "sop") return String(detailRow["SOP Row Key"] || detailRow._row_id || "");
    return String(detailRow._row_id || "");
  }, [data?.data_source_id, data?.template_type, detailRow]);
  const saveWorkspace = useCallback(async (next: typeof workspace) => {
    if (!id) return;
    const latest = await api.customPages.getWorkspace(id);
    const response = await api.customPages.saveWorkspace(id, { ...latest.config, ...next });
    const config = response.config || next;
    setWorkspace({ tabs_by_source: config.tabs_by_source || {}, color_rules_by_source: config.color_rules_by_source || {}, modal_fields_by_source: config.modal_fields_by_source || {}, modal_field_sizes_by_source: config.modal_field_sizes_by_source || {}, modal_field_positions_by_source: config.modal_field_positions_by_source || {}, modal_kpis_by_source: config.modal_kpis_by_source || {}, product_tabs: Array.isArray(config.product_tabs) ? config.product_tabs : undefined, reach_out_user_ids: Array.isArray(config.reach_out_user_ids) ? config.reach_out_user_ids : [], column_order_by_tab: config.column_order_by_tab && typeof config.column_order_by_tab === "object" ? config.column_order_by_tab : {}, dropdown_options_by_column: config.dropdown_options_by_column && typeof config.dropdown_options_by_column === "object" ? config.dropdown_options_by_column : {}, dashboard: config.dashboard, tab_order: Array.isArray(config.tab_order) ? config.tab_order : undefined, charts: Array.isArray(config.charts) ? config.charts : undefined, kpi_cards: config.kpi_cards && typeof config.kpi_cards === "object" ? config.kpi_cards : next.kpi_cards, sop_view_by_tab: config.sop_view_by_tab && typeof config.sop_view_by_tab === "object" ? config.sop_view_by_tab : {}, column_overrides: config.column_overrides && typeof config.column_overrides === "object" ? config.column_overrides : next.column_overrides || {} });
  }, [id]);
  useEffect(() => {
    if (!data || !workspace.charts?.length) return;
    const available = new Set(data.headers);
    const current = workspace.charts;
    const compatible = current.every(spec => available.has(spec.x) && spec.y.some(column => available.has(column)));
    if (compatible) return;
    const generated = adaptiveChartSpecs(data.columns);
    if (!generated.length) return;
    void saveWorkspace({ ...workspace, charts: generated }).catch(requestError => setInlineError(requestError?.message || "Chart columns could not be configured for this source."));
  }, [data?.id, headerSignature, saveWorkspace, workspace]);
  const setSopViewMode = useCallback((mode: "table" | "cards") => {
    if (!id || activeTemplateType !== "sop") return;
    const next = { ...workspace, sop_view_by_tab: { ...(workspace.sop_view_by_tab || {}), [activeTab]: mode } };
    setWorkspace(next);
    void api.customPages.saveWorkspace(id, next).catch(requestError => setInlineError(requestError?.message || "View preference could not be saved."));
  }, [activeTab, activeTemplateType, id, workspace]);
  const saveProductTabs = useCallback(async (tabs: Array<{ id: string; label: string; columns: string[] }>) => {
    setCustomizationSaving(true);
    try {
      if (!id || !data) return;
      const selectedNames = new Set(tabs.flatMap(tab => tab.columns));
      const existingNames = new Set(data.headers.map(header => header.toLocaleLowerCase()));
      const missingColumns = collectionPresetColumns.filter(column => selectedNames.has(column.name) && !existingNames.has(column.name.toLocaleLowerCase()) && !column.name.startsWith("_Product "));
      for (const column of missingColumns) {
        await api.customPages.addColumn(id, { name: column.name, type: column.type });
      }
      const visibleColumnsByTab = { ...(workspace.dashboard?.visible_columns_by_tab || {}) };
      tabs.forEach(tab => { visibleColumnsByTab[tab.id] = [...(productSharedKey ? [productSharedKey] : []), ...tab.columns]; });
      const validIds = new Set(tabs.map(tab => tab.id));
      Object.keys(visibleColumnsByTab).forEach(tabId => { if (tabId !== "all" && !validIds.has(tabId)) delete visibleColumnsByTab[tabId]; });
      await saveWorkspace({
        ...workspace,
        product_tabs: tabs,
        dashboard: {
          ...(workspace.dashboard || {}),
          tab_labels: { ...(workspace.dashboard?.tab_labels || {}), overview: tabs[0]?.label || "Info" },
          visible_columns_by_tab: visibleColumnsByTab,
        },
      });
      if (!tabs.some(tab => tab.id === activeTab)) setActiveTab(tabs[0]?.id || "all");
      if (missingColumns.length) {
        void (async () => {
          const connections = await api.customPages.listConnections(id);
          const ordered = [...connections].sort((left, right) => Number(!String(left.config?.provider_id || "").startsWith("shopify.")) - Number(!String(right.config?.provider_id || "").startsWith("shopify.")));
          for (const connection of ordered.filter(connection => connection.enabled && connection.config?.provider_id)) {
            try { await api.customPages.syncConnection(id, connection.id); } catch { /* Run history contains the provider error. */ }
          }
          await fetchData();
        })();
      }
    } finally { setCustomizationSaving(false); }
  }, [activeTab, collectionPresetColumns, data, fetchData, id, productsTemplate, saveWorkspace, workspace]);
  const addManagedPageTab = useCallback(async (label: string, requestedColumns: string[], currentAssignments: Record<string, string[]>) => {
    const tabId = `tab-${Date.now().toString(36)}`;
    const sharedKey = productSharedKey;
    const allowed = new Set(customizationAvailableColumns.filter(column => column !== sharedKey && !column.startsWith("_Product ")));
    const columns = Array.from(new Set(requestedColumns.filter(column => allowed.has(column))));
    if (!columns.length) throw new Error("Select at least one data column for the new tab.");
    const currentTabs = workspace.product_tabs?.length
      ? normalizeManagedTabs(data?.data_source_id || data?.template_type, workspace.product_tabs).map(tab => ({
          ...tab,
          columns: (currentAssignments[tab.id] || tab.columns).filter(column => allowed.has(column)),
        }))
      : [{
          id: "overview",
          label: "Overview",
          columns: (currentAssignments.all || currentAssignments.overview || []).filter(column => allowed.has(column)),
        }];
    const selected = new Set(columns);
    const nextTabs = [
      ...currentTabs.map(tab => ({ ...tab, columns: sourceFeatures.allowColumnReuseAcrossTabs ? tab.columns : tab.columns.filter(column => !selected.has(column)) })),
      { id: tabId, label, columns },
    ];
    await saveProductTabs(nextTabs);
    return tabId;
  }, [customizationAvailableColumns, data?.data_source_id, data?.template_type, productSharedKey, saveProductTabs, sourceFeatures.allowColumnReuseAcrossTabs, workspace.product_tabs]);
  const deleteManagedPageTab = useCallback(async (tabId: string) => {
    const semanticType = data?.data_source_id || data?.template_type;
    if (semanticType === "sop" && !tabId.startsWith("tab-")) throw new Error("Built-in SOP tabs can be hidden, but not deleted.");
    const tabs = normalizeManagedTabs(semanticType, workspace.product_tabs || []);
    if (!tabs.length || tabId === tabs[0].id) throw new Error("The Overview tab cannot be deleted.");
    const nextTabs = tabs.filter(tab => tab.id !== tabId);
    if (nextTabs.length === tabs.length) return;
    await saveProductTabs(nextTabs);
    if (activeTab === tabId) setActiveTab(nextTabs[0]?.id || "all");
  }, [activeTab, data?.data_source_id, data?.template_type, saveProductTabs, workspace.product_tabs]);
  const deleteOrderRiskHoldPageTab = useCallback(async (tabId: string) => {
    const source = data?.sources.find(item => item.id === tabId);
    if (!source || !ORDER_RISK_HOLD_SOURCE_TABS.has(source.tab_name)) {
      throw new Error("Only Risk & RF Holds sub-tabs can be removed here.");
    }
    const hiddenTabs = Array.from(new Set([...(workspace.dashboard?.hidden_tabs || []), tabId]));
    await saveWorkspace({
      ...workspace,
      dashboard: { ...(workspace.dashboard || {}), hidden_tabs: hiddenTabs },
    });
    if (activeTab === tabId) {
      const nextTab = orderRiskHoldPageTabs.find(tab => tab.id !== tabId)?.id
        || visiblePageTabs.find(tab => tab.id !== tabId && !["sync", "connection"].includes(tab.id))?.id
        || "sync";
      try { if (activeTabStorageKey) sessionStorage.setItem(activeTabStorageKey, nextTab); } catch { /* Browser storage is optional. */ }
      setActiveTab(nextTab);
    }
  }, [activeTab, activeTabStorageKey, data?.sources, orderRiskHoldPageTabs, saveWorkspace, visiblePageTabs, workspace]);
  const saveDashboardCustomization = useCallback(async (next: DashboardCustomization, reachOutUserIds?: number[], selectedTemplateType?: string, charts?: ChartSpec[], kpiCards?: { enabled: boolean; columns: string[] }) => {
    if (!id || !data) return;
    setCustomizationSaving(true);
    try {
      const baseTools = {
        search: next.tools.search, filter: next.tools.filter, table: next.tools.table,
        columns: next.tools.columns, sorting: next.tools.sorting, pagination: next.tools.pagination,
      };
      const nextTemplateType = (selectedTemplateType || data.template_type) as CustomPageTemplateType;
      let currentSources = data.sources;
      if (data.source_type === "sheet" && next.tab_order?.length && data.sources.length > 1) {
        const orderMap = new Map(next.tab_order.map((key, idx) => [key, idx]));
        const sortedSources = [...data.sources].sort((a, b) => {
          const orderA = orderMap.has(a.id) ? orderMap.get(a.id)! : 999;
          const orderB = orderMap.has(b.id) ? orderMap.get(b.id)! : 999;
          return orderA - orderB;
        });
        if (sortedSources.some((s, idx) => s.id !== data.sources[idx]?.id)) {
          currentSources = sortedSources;
        }
      }
      if (currentSources !== data.sources || nextTemplateType !== data.template_type || next.general.display_name.trim() !== data.title || Object.entries(baseTools).some(([key, value]) => data.tools_config[key as keyof typeof data.tools_config] !== value)) {
        await api.customPages.update(id, {
          title: next.general.display_name.trim() || data.title,
          template_type: nextTemplateType,
          data_source_id: data.data_source_id,
          source_type: data.source_type,
          sheet_url: data.source_type === "sheet" ? currentSources[0]?.sheet_url : undefined,
          tab_name: data.source_type === "sheet" ? currentSources[0]?.tab_name : undefined,
          sources: data.source_type === "sheet" ? currentSources : [],
          database_config: data.source_type === "database" ? data.database_config || undefined : undefined,
          filter_config: data.source_type === "sheet" ? data.filter_config : undefined,
          tools_config: baseTools,
        });
      }
      const nextProductTabs = managedPageTabs?.length
        ? (() => {
            const claimed = new Set<string>();
            const mapped = managedPageTabs.map(tab => {
              const available = new Set(productCustomizationColumnsByTab?.[tab.id] || []);
              const hasVisibleSelection = Object.prototype.hasOwnProperty.call(next.visible_columns_by_tab || {}, tab.id);
              const requested = hasVisibleSelection ? next.visible_columns_by_tab?.[tab.id] || [] : [...(productSharedKey ? [productSharedKey] : []), ...tab.columns];
              // An empty visible set means "hide every table column", not
              // "remove every column from this product tab". Keep the tab's
              // assignment intact so Show all can restore it later.
              const columns = requested.length
                ? requested.filter(column => column !== productSharedKey && available.has(column) && (sourceFeatures.allowColumnReuseAcrossTabs || !claimed.has(column)))
                : tab.columns;
              columns.forEach(column => claimed.add(column));
              return { ...tab, columns };
            });
            if (next.tab_order?.length) {
              const orderMap = new Map(next.tab_order.map((key, idx) => [key, idx]));
              return [...mapped].sort((a, b) => {
                const orderA = orderMap.has(a.id) ? orderMap.get(a.id)! : 999;
                const orderB = orderMap.has(b.id) ? orderMap.get(b.id)! : 999;
                return orderA - orderB;
              });
            }
            return mapped;
          })()
        : undefined;
      const requestedColumns = Array.from(new Set(nextProductTabs
        ? [
            ...nextProductTabs.flatMap(tab => tab.columns),
            ...Object.values(next.filter_columns_by_tab || {}).flat(),
          ]
        : [
            ...(next.visible_columns_by_tab?.all || []),
            ...(next.filter_columns_by_tab?.all || []),
          ]));
      const existingNames = new Set(data.headers.map(header => header.toLocaleLowerCase()));
      const missingColumns = collectionPresetColumns.filter(column => requestedColumns.includes(column.name) && !existingNames.has(column.name.toLocaleLowerCase()));
      for (const column of missingColumns) {
        await api.customPages.addColumn(id, { name: column.name, type: column.type });
      }
      const dashboardToSave = nextProductTabs
        ? { ...next, visible_columns_by_tab: {
            ...(next.visible_columns_by_tab || {}),
            ...Object.fromEntries(nextProductTabs.map(tab => [
              tab.id,
              Object.prototype.hasOwnProperty.call(next.visible_columns_by_tab || {}, tab.id)
                ? next.visible_columns_by_tab?.[tab.id] || []
                : [...(productSharedKey ? [productSharedKey] : []), ...tab.columns],
            ])),
          } }
        : next;
      const nextColumnOrderByTab = { ...(workspace.column_order_by_tab || {}) };
      Object.entries(dashboardToSave.visible_columns_by_tab || {}).forEach(([tabId, visible]) => {
        const available = productCustomizationColumnsByTab?.[tabId] || columnsByTab[tabId] || data.headers;
        const existing = nextColumnOrderByTab[tabId] || available;
        nextColumnOrderByTab[tabId] = [
          ...visible.filter(column => available.includes(column)),
          ...existing.filter(column => available.includes(column) && !visible.includes(column)),
          ...available.filter(column => !visible.includes(column) && !existing.includes(column)),
        ];
      });
      await saveWorkspace({ ...workspace, ...(nextProductTabs ? { product_tabs: nextProductTabs } : {}), ...(reachOutUserIds ? { reach_out_user_ids: reachOutUserIds } : {}), ...(charts !== undefined ? { charts } : {}), ...(kpiCards !== undefined ? { kpi_cards: kpiCards } : (next.kpi_cards ? { kpi_cards: next.kpi_cards } : {})), column_order_by_tab: nextColumnOrderByTab, tab_order: next.tab_order, dashboard: dashboardToSave });
      if (missingColumns.length) {
        const connections = await api.customPages.listConnections(id);
        const ordered = [...connections].sort((left, right) => Number(!String(left.config?.provider_id || "").startsWith("shopify.")) - Number(!String(right.config?.provider_id || "").startsWith("shopify.")));
        for (const connection of ordered.filter(connection => connection.enabled && connection.config?.provider_id)) {
          try { await api.customPages.syncConnection(id, connection.id); } catch { /* Connection history exposes source-specific failures. */ }
        }
      }
      window.dispatchEvent(new Event("tdo:custom-pages-changed"));
      await fetchData();
      setCustomizeOpen(false);
    } finally { setCustomizationSaving(false); }
  }, [collectionPresetColumns, columnsByTab, data, fetchData, id, managedPageTabs, productCustomizationColumnsByTab, productSharedKey, saveWorkspace, sourceFeatures.allowColumnReuseAcrossTabs, workspace]);
  const resetDashboardCustomization = useCallback(async () => {
    await saveDashboardCustomization(dashboardDefinition.defaultConfig);
  }, [dashboardDefinition.defaultConfig, saveDashboardCustomization]);
  const addGoogleSheetSource = useCallback(async (sheetUrl: string, tabNames: string[]) => {
    if (!data || data.source_type !== "sheet") return;
    const normalizedUrl = sheetUrl.trim().replace(/\/$/, "");
    if (data.sources.some(source => source.sheet_url.trim().replace(/\/$/, "") === normalizedUrl)) {
      throw new Error("This Google Sheet URL is already connected.");
    }
    const sourceKey = `source-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const nextSources = [...data.sources, ...tabNames.map((tabName, index) => ({
      id: `${sourceKey}-${index}`,
      sheet_url: sheetUrl.trim(),
      tab_name: tabName,
      label: tabName,
    }))];
    await api.customPages.update(data.id, {
      title: data.title,
      template_type: data.template_type,
      data_source_id: data.data_source_id,
      source_type: "sheet",
      sheet_url: nextSources[0].sheet_url,
      tab_name: nextSources[0].tab_name,
      sources: nextSources,
      filter_config: data.filter_config,
      tools_config: data.tools_config,
    });
    window.dispatchEvent(new Event("tdo:custom-pages-changed"));
  }, [data]);
  const openDashboardCustomization = useCallback(async () => {
    if (!data || data.template_type !== "audit" || data.source_type !== "sheet" || !data.sources.length) {
      setCustomizeOpen(true);
      return;
    }
    const sheetUrl = data.sources[0].sheet_url;
    const match = sheetUrl.match(/\/d\/([a-zA-Z0-9-_]{15,})/);
    if (!match) {
      setCustomizeOpen(true);
      return;
    }
    setCustomizationOpening(true);
    setInlineError("");
    try {
      const result = await api.customSheets.getTabs(match[1]);
      const existingNames = new Set(data.sources.map(source => source.tab_name.trim().toLocaleLowerCase()));
      const reservedTagTabs = new Set(["tags", data.title, `${data.title} Tags`].map(name => name.trim().toLocaleLowerCase()));
      const missingTabs = (result.tabs || []).filter(tabName => {
        const normalized = tabName.trim().toLocaleLowerCase();
        return normalized && !existingNames.has(normalized) && !reservedTagTabs.has(normalized);
      });
      if (missingTabs.length) {
        const sourceKey = `audit-source-${Date.now()}`;
        const addedSources = missingTabs.map((tabName, index) => ({
          id: `${sourceKey}-${index}`,
          sheet_url: sheetUrl,
          tab_name: tabName,
          label: tabName,
        }));
        const nextSources = [...data.sources, ...addedSources];
        await api.customPages.update(data.id, {
          title: data.title,
          template_type: data.template_type,
          data_source_id: data.data_source_id,
          source_type: "sheet",
          sheet_url: nextSources[0].sheet_url,
          tab_name: nextSources[0].tab_name,
          sources: nextSources,
          filter_config: data.filter_config,
          tools_config: data.tools_config,
        });
        await saveWorkspace({
          ...workspace,
          dashboard: {
            ...(workspace.dashboard || {}),
            hidden_tabs: Array.from(new Set([...(workspace.dashboard?.hidden_tabs || []), ...addedSources.map(source => source.id)])),
          },
        });
        await fetchData(false, true);
        window.dispatchEvent(new Event("tdo:custom-pages-changed"));
      }
    } catch (requestError: any) {
      setInlineError(requestError?.message || "The remaining Google Sheet tabs could not be loaded.");
    } finally {
      setCustomizationOpening(false);
      setCustomizeOpen(true);
    }
  }, [data, fetchData, saveWorkspace, workspace]);
  const loadModalContent = useCallback(async () => {
    if (!id || !detailRow?._row_id) return { items: {} };
    return api.customPages.getRowContent(id, modalSourceKey, String(detailRow._row_id));
  }, [detailRow, id, modalSourceKey]);
  const saveModalStoredContent = useCallback(async (content: { id: string; kind: string }, value: Record<string, any>) => {
    if (!id || !detailRow?._row_id) return;
    const rowId = String(detailRow._row_id);
    await api.customPages.saveRowContent(id, { source_key: modalSourceKey, row_id: rowId, content_id: content.id, content_kind: content.kind, value });
    const updatedAt = new Date().toISOString();
    setDetailRow(current => {
      if (!current || String(current._row_id) !== rowId) return current;
      const nextRow = { ...current, "Last synced / updated": updatedAt };
      detailRowRef.current = nextRow;
      return nextRow;
    });
    setData(current => current ? { ...current, rows: current.rows.map(row => String(row._row_id) === rowId ? { ...row, "Last synced / updated": updatedAt } : row) } : current);
  }, [detailRow, id, modalSourceKey]);
  const loadModalTagCatalog = useCallback(async () => {
    if (!id || !modalTagRecordKey) throw new Error("Custom page row is unavailable.");
    return api.customPages.getTagCatalog(id, modalSourceKey, modalTagRecordKey, modalRecordName);
  }, [id, modalRecordName, modalSourceKey, modalTagRecordKey]);
  const saveModalTagCatalog = useCallback(async (categories: Array<{ name: string; tags: string[] }>, selectedTags: string[], previousCategoryNames: string[]) => {
    if (!id || !modalTagRecordKey) throw new Error("Custom page row is unavailable.");
    const result = await api.customPages.saveTagCatalog(id, {
      categories,
      previous_category_names: previousCategoryNames,
      record_key: modalTagRecordKey,
      record_name: modalRecordName,
      selected_tags: selectedTags,
    }, modalSourceKey);
    const currentRow = detailRowRef.current;
    if (currentRow?._row_id) {
      const rowId = String(currentRow._row_id);
      const updatedAt = new Date().toISOString();
      const nextRow = { ...currentRow, "Last synced / updated": updatedAt };
      detailRowRef.current = nextRow;
      setDetailRow(nextRow);
      setData(current => current ? { ...current, rows: current.rows.map(row => String(row._row_id) === rowId ? { ...row, "Last synced / updated": updatedAt } : row) } : current);
    }
    return result;
  }, [id, modalRecordName, modalSourceKey, modalTagRecordKey]);
  const saveOrderModalWorkStatus = useCallback(async (value: string) => {
    if (!id || !orderDashboard || !orderModalWorkRecord) return;
    const status = normalizeOrderWorkStatus(value);
    if (!status || status.length > 60) throw new Error("Work status must be between 1 and 60 characters.");
    if (orderModalWorkRecord.identity_warning || orderModalWorkRecord.identity_review_required) throw new Error("Resolve this item's source identity before updating dashboard work.");
    const latest = await orderManagementApi.saveWork(id, orderModalWorkRecord.key, {
      status,
      assignee_id: orderModalWorkRecord.work.assignee_id,
      notes: orderModalWorkRecord.work.notes,
      expected_version: orderModalWorkRecord.work.version,
      expected_source_version: orderModalWorkRecord.source_version,
      acknowledge_source_change: orderModalWorkRecord.conflict,
    });
    setOrderDashboard(latest);

    const currentRow = detailRowRef.current;
    if (currentRow) {
      const rowId = String(currentRow._row_id || "");
      const nextRow = { ...currentRow, "Work Status": status };
      detailRowRef.current = nextRow;
      setDetailRow(nextRow);
      setData(current => current ? {
        ...current,
        rows: current.rows.map(row => String(row._row_id || "") === rowId
          ? { ...row, "Work Status": status }
          : row),
      } : current);
    }
    void fetchData(false, true);
  }, [fetchData, id, orderDashboard, orderModalWorkRecord]);
  const deleteOrderWorkStatus = useCallback(async (value: string) => {
    if (!id) return false;
    const latest = await orderManagementApi.deleteWorkStatus(id, value);
    setOrderDashboard(latest);
    return !latest.custom_work_status_options.some(option => option.toLocaleLowerCase() === value.toLocaleLowerCase());
  }, [id]);
  const saveOrderModalInfoField = async (header: string, value: string) => {
    const currentRow = detailRowRef.current;
    if (!data || !currentRow?._row_id) throw new Error("This order row is no longer available.");
    const rowId = String(currentRow._row_id);
    const values = Object.fromEntries(data.headers.filter(column => column !== "Last synced / updated" && column !== "Source Sheet" && !column.startsWith("_")).map(column => [column, currentRow[column] || ""]));
    values[header] = value;
    await saveInlineChanges({ [rowId]: values }, true);
    const nextRow = { ...currentRow, [header]: value };
    detailRowRef.current = nextRow;
    setDetailRow(nextRow);
  };
  const saveModalField = useCallback(async (header: string, value: string) => {
    const currentRow = detailRowRef.current;
    if (!id || !data || !currentRow?._row_id) return;
    const rowId = String(currentRow._row_id);
    const nextRow = { ...currentRow, [header]: value, "Last synced / updated": new Date().toISOString() };
    if (data.source_type === "sheet") await api.customPages.updateSheetCells(id, [{ row_id: rowId, column: header, value }]);
    else await api.customPages.updateRow(id, rowId, Object.fromEntries(data.headers.filter(column => column !== "Last synced / updated" && column !== "Source Sheet" && !column.startsWith("_")).map(column => [column, nextRow[column] || ""])));
    detailRowRef.current = nextRow;
    setDetailRow(nextRow);
    setData(current => current ? { ...current, rows: current.rows.map(row => String(row._row_id) === rowId ? { ...row, [header]: value, "Last synced / updated": nextRow["Last synced / updated"] } : row) } : current);
  }, [data, id]);
  const addModalColumn = useCallback(async (name: string, type: "dropdown" | "text" | "date" | "url") => {
    await addColumn(name, type, []);
  }, [addColumn]);

  const syncGroups = tools.show_sync && data?.source_type === "database" && !readOnlySource
    ? (["shopify", "ga4", "sheet", "other"] as SyncGroup[]).filter(group =>
        providerConnections.some(connection => connection.enabled && connectionGroup(connection) === group))
    : [];
  const inlineSyncGroups: SyncGroup[] = !embedded && activeDataSourceId === "collection"
    ? syncGroups.filter(group => group === "shopify" || group === "ga4")
    : [];
  const querySyncGroups = syncGroups.filter(group => !inlineSyncGroups.includes(group));
  const syncGroupLabel: Record<SyncGroup, string> = { shopify: "Shopify", ga4: "GA4", sheet: "Sheet", other: activeDataSourceId === "sop" ? "SOP data" : "Other" };
  const renderSyncGroup = (group: SyncGroup) => {
    const state = syncState[group];
    return <div key={group} className="flex items-center gap-2">
      <button type="button" onClick={() => void syncProviderGroup(group)} disabled={state.running} className="btn-secondary inline-flex h-9 items-center gap-2 whitespace-nowrap disabled:cursor-wait disabled:opacity-60">
        <RefreshCw size={12} className={state.running ? "animate-spin" : ""} />
        {state.running ? `Syncing ${syncGroupLabel[group]}${state.rows ? ` (${state.rows.toLocaleString()})` : ""}` : `Sync ${syncGroupLabel[group]}`}
      </button>
      {state.error && <span className="max-w-64 truncate text-[10px] text-red-400" title={state.error}>{state.error}</span>}
    </div>;
  };
  const inlineSyncActions = inlineSyncGroups.map(renderSyncGroup);
  const showSheetSync = tools.show_sync && data?.source_type === "sheet" && !orderTemplate;
  const showStoreFilter = tools.filter && sourceFeatures.storeFilter;
  const visibleFilterColumns = activeFilterColumns.filter(header => tools.filter || (productsSource && header === "Vendor"));
  const pageMetadata = data || pageShell;
  const configuredPageTitle = dashboardConfig.general.display_name?.trim();
  const resolvedPageTitle = displayPageTitle(titleOverride
    || (configuredPageTitle && configuredPageTitle !== "Custom Section" ? configuredPageTitle : pageMetadata?.title)
    || configuredPageTitle
    || "Custom Section");
  const showAnalyticsControls = hasCollectionAnalytics || hasProductAnalytics || Boolean(pageShell?.show_analytics);
  const showToolbarShell = Boolean(pageMetadata) || (!data && activeTab !== "connection");
  // Cell meaning follows the source schema; template_type only supplies the
  // surrounding page chrome. This keeps arbitrary source/template pairings
  // from applying currency, status, image, or hierarchy rules to wrong fields.
  const renderTemplateCell = sourceFeatures.cellRenderer === "collection"
    ? (value: string, header: string, row: Record<string, string>) => renderCollectionTemplateCell(value, header, row, (imageUrl, collectionName) => setCollectionImagePreview({ imageUrl, collectionName }))
    : sourceFeatures.cellRenderer === "smart"
      ? (value: string, header: string, row: Record<string, string>) => renderSmartTemplateCell(value, header, row, smartProfile, (imageUrl, recordName) => setCollectionImagePreview({ imageUrl, collectionName: recordName }))
    : sourceFeatures.cellRenderer === "products"
      ? (value: string, header: string, row: Record<string, string>) => renderProductTemplateCell(value, header, row, (imageUrl, productName) => setCollectionImagePreview({ imageUrl, collectionName: productName }), customTableChrome)
      : sourceFeatures.cellRenderer === "klaviyo"
        ? (value: string, header: string, row: Record<string, string>) => renderKlaviyoTemplateCell(value, header, row, (imageUrl, messageName) => setCollectionImagePreview({ imageUrl, collectionName: messageName }), name => klaviyoImageResolver.current(name))
        : sourceFeatures.cellRenderer === "audit"
          ? (value: string, header: string) => renderAuditTemplateCell(value, header)
        : sourceFeatures.cellRenderer === "ads"
          ? (value: string, header: string, row: Record<string, string>) => header === "Campaign" && adsRecordTemplate && rowModalEnabled
            ? <button type="button" className="text-left font-semibold text-indigo-500 hover:underline" title="Open campaign details" onClick={event => { event.stopPropagation(); setAdsParents([]); setDetailTab("overview"); setDetailRow(row); }}>{value || "Campaign"}</button>
            : renderAdsTemplateCell(value, header, row)
        : sourceFeatures.cellRenderer === "sop"
          ? (value: string, header: string) => renderSopTemplateCell(value, header)
        : sourceFeatures.cellRenderer === "order"
          ? (value: string, header: string, row: Record<string, string>) => renderOrderTemplateCell(value, header, row)
        : sourceFeatures.cellRenderer === "oos"
          ? (value: string, header: string, row: Record<string, string>) => renderOosTemplateCell(value, header, row, (imageUrl, name) => setCollectionImagePreview({ imageUrl, collectionName: name }))
        : undefined;

  if (id && pageMetadata?.data_source_id === "shipping" && pageMetadata.template_type === "shipping") return <ShippingTemplateView pageId={id} title={resolvedPageTitle} embedded={embedded} />;
  if (id && data?.data_source_id === "workfolio" && data.template_type === "workfolio") {
    if (!auth) return <div className="grid h-full place-items-center bg-dark-bg p-6 text-center text-xs text-dark-text3">Workfolio is available from its Custom Section page.</div>;
    return <WorkfolioCustomTemplatePage key={`${auth.user?.id}:${id}`} pageId={id} title={resolvedPageTitle} auth={auth} embedded={embedded} />;
  }
  if (id && data?.data_source_id === "listing" && data.template_type === "listing") return <ListingCustomTemplatePage pageId={id} title={resolvedPageTitle} embedded={embedded} />;
  if (id && data?.data_source_id === "inventory_update" && data.template_type === "inventory_update" && !error) return <InventoryUpdateTemplateView key={id} pageId={id} title={resolvedPageTitle} embedded={embedded} />;
  const dataSourceDialog = (!embedded && data && <CustomPageBuilderModal
          isOpen={dataSourceEditorOpen}
          onClose={() => setDataSourceEditorOpen(false)}
          onBack={() => { setDataSourceEditorOpen(false); setCustomizeOpen(true); }}
          initialPage={{
            id: data.id,
            title: data.title,
            template_type: data.template_type,
            data_source_id: data.data_source_id,
            source_type: data.source_type,
            sources: data.sources,
            available_columns: data.headers,
            filter_config: data.filter_config || { columns: [], default_filters: {} },
            database_config: data.database_config,
            tools_config: data.tools_config,
          }}
          onSuccess={() => {
            let nextTab = "all";
            try { nextTab = sessionStorage.getItem(`custom-page:${data.id}:active-tab`) || "all"; } catch { /* Browser storage is optional. */ }
            clearOrderPageCache(data.id, cacheUserScope);
            setDataSourceEditorOpen(false);
            setData(null);
            setPageShell(null);
            setPage(1);
            setActiveTab(nextTab);
            setColumnFilters({});
            setColumnsByTab({});
            setProviderConnections([]);
            defaultsAppliedFor.current = null;
            sourceTypeRef.current = null;
            workspaceCacheAvailableRef.current = false;
            setConfigurationVersion(version => version + 1);
          }}
        />);
  const deletePageDialog = (<ConfirmDialog
          open={deletePageOpen}
          title={`Delete custom page “${data?.title || ""}”?`}
          detail={deletePageError || "All rows, connections, and customization for this page will be permanently removed."}
          confirmLabel="Delete page"
          cancelLabel="Keep page"
          busy={deletePageBusy}
          busyLabel="Deleting..."
          confirmVariant="solid"
          size="md"
          onConfirm={() => void deletePage()}
          onCancel={() => { if (!deletePageBusy) { setDeletePageOpen(false); setDeletePageError(""); } }}
        />);
  if (id && data?.data_source_id === "inventory" && data.template_type === "inventory" && !error) return <>
    <InventoryWorkspace key={id} pageId={id} title={resolvedPageTitle} embedded={embedded} customizeRequested={customizeOpen} onCustomizeHandled={() => setCustomizeOpen(false)}
      connections={{ sourceType: data.source_type, columns: data.database_config?.columns || data.headers.filter(header => header !== "Source Sheet").map(name => ({ name })),
        sources: data.sources, allowedKinds: connectionKinds, onAddSheet: addGoogleSheetSource, onDataChanged: () => void fetchData(true, true) }}
      onChangeDataSource={() => setDataSourceEditorOpen(true)}
      onDeletePage={() => { setDeletePageError(""); setDeletePageOpen(true); }}
      onPageSettingsChange={async (title, template) => {
        if (title !== data.title || template !== data.template_type) {
          await api.customPages.update(id, { title, template_type: template as CustomPageTemplateType, data_source_id: data.data_source_id,
            source_type: data.source_type, sources: data.sources, database_config: data.database_config || undefined, tools_config: data.tools_config });
          window.dispatchEvent(new Event("tdo:custom-pages-changed"));
          await fetchData();
          setWorkspace(current => ({ ...current, dashboard: { ...dashboardConfig, general: { ...dashboardConfig.general, display_name: title } } }));
        }
      }} />
    {dataSourceDialog}{deletePageDialog}
  </>;
  if (connectionOnly && readOnlySource) return <div className="rounded-xl border border-dark-border bg-dark-bg2 p-6 text-xs text-dark-text3">This page uses read-only imported data. Manage its connection in the existing source section.</div>;

  if (error) return <div className="flex h-full flex-col items-center justify-center bg-dark-bg p-8 text-center"><AlertCircle size={36} className="mb-2 text-red-400" /><h3 className="text-xs font-bold text-dark-text">Failed to Load Custom Page</h3><p className="mt-1 max-w-md text-xs text-dark-text3">{error}</p><button type="button" onClick={() => void fetchData(true)} className="btn-primary mt-4"><RefreshCw size={13} />Retry</button></div>;

  const skeletonColumns = Array.from({ length: 5 }, (_, index) => ({ key: String(index), label: "", kind: "text" as const, width: "20%" }));

  return (
    <PageLoadingBoundary loading={false} name="Custom page" skeleton={<CollectionSkeleton contentOnly name="Custom page" columns={skeletonColumns} />}>
      <div className={`flex h-full w-full max-w-none flex-col bg-dark-bg text-dark-text ${productsTemplate ? "overflow-hidden" : "overflow-y-auto"} ${embedded ? "p-0" : oosTemplate ? "px-6 py-4" : productsTemplate ? "p-6" : "px-4 py-6"}`}>
        {data?.source_notice && <div role="status" className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-[11px] text-dark-text2"><AlertCircle size={13} className="shrink-0 text-amber-500" />{data.source_notice}</div>}
        {!connectionOnly ? <div className="mb-4 space-y-3">
          <Filters
            queryTarget={ordersLayout ? tableFiltersTarget : undefined}
            className={oosTemplate ? "xl:[&>div:first-child>div:first-child]:max-w-[460px]" : ""}
            title={resolvedPageTitle}
            description={oosTemplate ? <span className="flex w-full max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>span]:shrink-0"><span className={OOS_BADGE.neutral}>Style ledger</span><span className={OOS_BADGE.neutral}>One row per style</span><span className={OOS_BADGE.neutral}>Live data</span></span> : readOnlySource ? `Read-only data from ${BUILT_IN_CUSTOM_PAGE_DATA_SOURCES.find(source => source.id === activeDataSourceId)?.label || activeDataSourceId}` : pageMetadata?.source_type === "database" ? "Data stored in the application database" : pageMetadata ? `Live data from Google Sheets${data?.tab_name ? ` · ${data.tab_name}` : ""}` : "Loading page..."}
            updatedAt={lastRefreshed || pageMetadata?.updated_at}
            notice={syncNotice || (orderTemplate ? refreshWarning : "") || undefined}
            period={showToolbarShell && (showAnalyticsControls || !data)
              ? { value: analyticsWindow, options: CUSTOM_TEMPLATE_DATE_WINDOWS, disabled: loading, label: "Analytics", onChange: days => { setAnalyticsWindow(days as typeof analyticsWindow); if (!productsSource && pageMetadata?.date_filter_column) { const range = quickDateRange(days); setDateFrom(range.start); setDateTo(range.end); } setPage(1); } }
              : showToolbarShell
                ? { value: CUSTOM_TEMPLATE_DATE_WINDOWS.find(days => { const range = quickDateRange(days); return dateFrom === range.start && dateTo === range.end; }) || null, options: CUSTOM_TEMPLATE_DATE_WINDOWS, label: "Analytics", disabled: !data || loading || !pageMetadata?.date_filter_column, onChange: days => { const range = quickDateRange(days); const active = dateFrom === range.start && dateTo === range.end; setDateFrom(active ? "" : range.start); setDateTo(active ? "" : range.end); setPage(1); } }
                : undefined}
            presets={showToolbarShell && pageMetadata?.date_filter_column && !showAnalyticsControls ? calendarDateFilters(dateFrom, dateTo, (start, end) => { setDateFrom(start); setDateTo(end); setPage(1); }, { allowAll: true }).presets : undefined}
            dateRange={showToolbarShell ? { startDate: dateFrom, endDate: dateTo, open: datePickerOpen, disabled: !data || !pageMetadata?.date_filter_column, onOpenChange: setDatePickerOpen, onChange: (start, end) => { setDateFrom(start); setDateTo(end); setPage(1); } } : undefined}
            primaryActions={<>
              {orderAddRowQueues.length > 0 && <button type="button" onClick={() => setOrderAction("item")} className="btn-secondary"><Plus size={12} />Add row</button>}
              {selectedRowIds.length > 0 && data?.source_type === "database" && !readOnlySource && (
                <button
                  type="button"
                  onClick={deleteSelectedRows}
                  disabled={inlineSaving || rowSaving}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 text-[11px] font-bold text-red-500 shadow-sm transition-colors hover:bg-red-500/20 hover:border-red-500/50 focus-visible:ring-2 focus-visible:ring-red-400 disabled:opacity-50"
                >
                  <Trash2 size={13} />
                  <span>Delete ({selectedRowIds.length})</span>
                </button>
              )}
            </>}
            pinned={showToolbarShell && data && hasTemplateTable && templatePins.menuProps.columns.length > 0 && <PinnedColumnsDropdown key={templatePinScope} {...templatePins.menuProps} />}
              columns={showToolbarShell && tools.columns && <><FiltersColumnsDropdown config={{ disabled: !data, columns: columnMenuOrder.filter(header => activeTableHeaders.includes(header)), columnLabel: header => oosTemplate ? OOS_COLUMN_LABELS[header] || header : header, visibleColumns, onToggleColumn: toggleColumn, onReset: resetColumns, onShowAll: resetColumns, onReorder: (from, to) => { updateColumnMenuOrder(from, to); persistColumnMenuOrder(); }, columnOverrides: workspace.column_overrides, onColorColumn: header => { setColumnColorValue(null); setColumnColorTarget("pillColor"); setDatePickerOpen(false); setActiveColumnPicker({ column: header, type: "color" }); }, canConfigureColumn: header => header !== "Source Sheet" && header !== "Last synced / updated" && header !== productSharedKey, canDeleteColumn: header => header !== "Source Sheet" && header !== "Last synced / updated" && header !== productSharedKey,
 onConfigureColumn: !orderTemplate && !readOnlySource ? header => { const configuredColumn = data?.database_config?.columns.find(column => column.name === header) || data?.column_metadata?.[header]; const inferredType = configuredColumn?.ui_type || configuredColumn?.type || columnTypes[header] || "text"; const editableType: CustomColumnType = ["dropdown", "text", "number", "boolean", "emoji", "color", "date", "url"].includes(inferredType) ? inferredType as CustomColumnType : "text"; setColumnEditor({ originalName: header, name: header, type: editableType, options: (configuredColumn?.options || []).join("\n"), required: Boolean(configuredColumn && "required" in configuredColumn && configuredColumn.required), filterable: Boolean(configuredColumn && "filterable" in configuredColumn && configuredColumn.filterable) }); setColumnEditorError(""); } : undefined,
 onDeleteColumn: !orderTemplate && !readOnlySource ? header => { setColumnsMenuDeleteTargets([header]); setColumnsMenuDeleteOpen(true); } : undefined,
 canAddColumn: !readOnlySource && !oosTemplate && (!orderTemplate || !!orderColumnTargetQueue) && (!orderTemplate || !!orderDashboard?.can_edit), onAddColumn: () => setAddColumnOpen(true) }} />{activeColumnPicker && <Modal title="Column color" width={380} onClose={() => setActiveColumnPicker(null)}>
                    <div className="max-h-[calc(100vh-220px)] overflow-y-auto p-3">
                      <div className="mb-2 flex items-center justify-between border-b border-slate-100 pb-2 dark:border-dark-border">
                        <button
                          type="button"
                          onClick={() => setActiveColumnPicker(null)}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-100 dark:text-dark-text2 dark:hover:bg-dark-bg3"
                        >
                          <ChevronLeft size={13} />
                          <span>Back</span>
                        </button>
                        <div className="truncate pl-1 text-[11px] font-bold text-slate-800 dark:text-dark-text">
                          Column Color
                        </div>
                      </div>

                      <div className="mb-2 truncate text-[10px] text-slate-500 dark:text-dark-text3">
                        Customizing <span className="font-semibold text-indigo-600 dark:text-indigo-400">"{activeColumnPicker.column}"</span>
                      </div>

                      <HeaderNameEditor key={`${activeTab}:${activeColumnPicker.column}`} label={activeColumnPicker.column} headerName={headerNames[activeColumnPicker.column] || activeColumnPicker.column} onRenameHeader={name => renameHeader(activeColumnPicker.column, name)} />
                      {activeColumnPicker.type === "color" && (
                        <div>
                          <div className="mb-2 text-[11px] font-semibold">Apply to
                            <CustomDropdown ariaLabel="Color scope" appearance="input" className="mt-1" value={columnColorValue === null ? "all" : "value"} onChange={value => { setColumnColorValue(value === "all" ? null : pickerValues[0] || ""); setColumnColorTarget("pillColor"); }} options={[{ value: "all", label: "All values in this column" }, { value: "value", label: "Specific value / status" }]} />
                          </div>
                          {columnColorValue !== null && <div className="mb-3 text-[11px] font-semibold">Value / status
                            <CustomDropdown ariaLabel="Value or status to color" appearance="input" className="mt-1" value={colorValueKey(columnColorValue)} onChange={key => setColumnColorValue(pickerValues.find(value => colorValueKey(value) === key) || "")} placeholder="Select a value / status" options={pickerValues.map(value => ({ value: colorValueKey(value), label: value }))} searchable={pickerValues.length > 8} />
                            <details className="mt-2 text-[10px] font-normal">
                              <summary className="cursor-pointer text-indigo-600">Enter another value</summary>
                              <input aria-label="Custom value or status to color" className="input-field mt-1 w-full text-xs" placeholder="Type an exact value / status" value={columnColorValue} onChange={event => setColumnColorValue(event.target.value)} />
                            </details>
                          </div>}

                          <div className="mb-3 flex flex-wrap gap-1" role="group" aria-label="Color target">
                            {([['color', 'Header + pill'], ['pillColor', 'Pill background'], ['textColor', 'Text / digits']] as const).filter(([target]) => columnColorValue === null || target !== 'color').map(([target, label]) => <button key={target} type="button" aria-pressed={columnColorTarget === target} onClick={() => setColumnColorTarget(target)} className={`rounded-md border px-2 py-1.5 text-[10px] ${columnColorTarget === target ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-dark-border text-dark-text2'}`}>{label}</button>)}
                          </div>
                          <div className="mb-3 rounded-md border border-dark-border p-2 text-center">
                            <span className="inline-flex rounded-md px-3 py-1 text-xs font-semibold" style={{ backgroundColor: pickerColors?.pillColor || pickerColors?.color || '#059669', color: pickerColors?.textColor || '#FFFFFF' }}>{columnColorValue || "Sample 123"}</span>
                          </div>
                          <DraggableColorPicker
                            value={pickerColors?.[columnColorTarget] || "#6366F1"}
                            onChange={color => {
                              updateColumnOverride(activeColumnPicker.column, { [columnColorTarget]: color }, columnColorValue);
                            }}
                          />

                          <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-dark-border">
                            {pickerOwnColors?.[columnColorTarget] ? (
                              <button
                                type="button"
                                onClick={() => {
                                  updateColumnOverride(activeColumnPicker.column, { [columnColorTarget]: null }, columnColorValue);
                                }}
                                className="w-full rounded-md border border-slate-200 py-1.5 text-[10px] font-bold text-rose-500 hover:bg-rose-50 dark:border-dark-border dark:hover:bg-rose-500/10"
                              >
                                Reset selected color
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => setActiveColumnPicker(null)}
                              className="w-full rounded-md bg-indigo-600 py-1.5 text-[10px] font-bold text-white transition-colors hover:bg-indigo-700"
                            >
                              Done
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </Modal>}</>}
            onRefresh={() => fetchData(true)}
            refreshing={loading}
            refreshLast={oosTemplate}
            showRefreshLabel={oosTemplate}
            exportAction={tools.show_export ? <button type="button" onClick={() => void exportVisibleRows()} disabled={!data || rows.length === 0 || exporting} className="btn-secondary inline-flex h-9 items-center gap-2 whitespace-nowrap"><Download size={12} />{exporting ? "Exporting all..." : "Export CSV"}</button> : undefined}
            onCustomize={!embedded ? openDashboardCustomization : undefined}
            customizing={customizationOpening}
            customizeLabel={customizationOpening ? "Loading tabs..." : "Customize view"}
            search={data && tools.search ? { value: searchInput, onChange: value => { setSearchInput(value); setPage(1); }, placeholder: oosTemplate ? "Search style, SKU, order..." : "Search table data..." } : undefined}
            filterControls={data && (showStoreFilter || visibleFilterColumns.length > 0 || inlineSyncGroups.length > 0) ? <>
              {showStoreFilter && <CustomDropdown value={productStore} onChange={value => { setProductStore(value); setPage(1); }}
                options={oosTemplate ? PRODUCT_STORE_OPTIONS.map((option, index) => index ? option : { ...option, label: "All Stores" }) : PRODUCT_STORE_OPTIONS}
                className="w-[150px] min-w-36 [&>div:first-child]:h-9 [&>div:first-child]:px-3 [&>div:first-child]:text-[10px]" />}
              {!visibleFilterColumns.includes("Store") && inlineSyncActions}
              {visibleFilterColumns.map(header => <React.Fragment key={header}>
                <CustomDropdown ariaLabel={header} value={columnFilters[header] || ""} onChange={value => {
                  setColumnFilters(current => ({ ...current, [header]: value }));
                  if (oosTemplate && header === "Status") setOosStatusTab(OOS_TAB_BY_STATUS[value.toLocaleLowerCase()] || "all");
                  setPage(1);
                }}
                  options={[{ value: "", label: header === "Order #" ? "All Orders" : header === "Vendor" ? "All Vendors" : header === "Store" ? "All Stores" : `All ${header}` },
                    ...(data.filter_options[header] || []).map(option => ({ value: option, label: /date/i.test(header) ? formatTemplateDate(option) : option }))]}
                  className={`${oosTemplate || header === "Vendor" || header === "Store" ? "w-[170px]" : "w-[220px]"} min-w-40 [&>div:first-child]:h-9 [&>div:first-child]:px-3 [&>div:first-child]:text-[10px]`}
                  searchable={(data.filter_options[header]?.length || 0) > 8} searchPlaceholder={`Search ${header}...`} />
                {header === "Store" && inlineSyncActions}
              </React.Fragment>)}
            </> : undefined}
            hasActiveFilters={Boolean(Object.values(columnFilters).some(Boolean) || dateFrom || dateTo || productStore !== "all")}
            onClearFilters={() => { setColumnFilters({}); setDateFrom(""); setDateTo(""); setProductStore("all"); if (oosTemplate) setOosStatusTab("all"); setPage(1); }}
            queryActions={sopTemplate || showSheetSync || querySyncGroups.length > 0 ? <>
              {sopTemplate && <div className="inline-flex h-9 shrink-0 items-center rounded-lg border border-dark-border bg-dark-bg2 p-1" role="group" aria-label="SOP view"><button type="button" aria-pressed={sopViewMode === "table"} onClick={() => setSopViewMode("table")} className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[10px] font-bold ${sopViewMode === "table" ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}><List size={12} />Table</button><button type="button" aria-pressed={sopViewMode === "cards"} onClick={() => setSopViewMode("cards")} className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[10px] font-bold ${sopViewMode === "cards" ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}><LayoutGrid size={12} />Cards</button></div>}
              {showSheetSync && <button type="button" onClick={() => void syncProviderGroup("sheet")} disabled={loading} className="btn-secondary inline-flex h-9 items-center gap-2 whitespace-nowrap"><RefreshCw size={12} className={loading ? "animate-spin" : ""} />{loading ? "Syncing Sheet..." : "Sync Sheet"}</button>}
              {querySyncGroups.map(renderSyncGroup)}
            </> : undefined}
          />
          {!inPanel && <div className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-dark-border pb-0">
            {navigationPageTabs.map(tab => {
              const selected = navTabSelected(tab);
              const oosCountKey = OOS_STATUS_TABS.find(item => item.id === tab.id)?.count;
              const oosCount = oosCountKey ? data?.oos_status_counts?.[oosCountKey] : undefined;
              const target = navTabTarget(tab);
              return <button key={tab.id} type="button" onClick={() => selectTab(target)} className={`max-w-56 shrink-0 rounded-t-lg px-4 py-2 text-xs font-medium transition-colors ${selected ? "-mb-px border border-dark-border border-b-dark-bg2 bg-dark-bg2 text-dark-text" : "text-dark-text3 hover:text-dark-text2"}`}><span className="inline-flex max-w-full items-center gap-1.5"><span className="truncate">{tab.id.startsWith("__") ? tab.label : (dashboardConfig.tab_labels[tab.id] || tab.label)}</span>{oosTemplate && oosCount !== undefined && <span className="shrink-0 text-[10px] tabular-nums text-indigo-500 dark:text-indigo-300">{oosCount.toLocaleString()}</span>}</span></button>;
            })}
          </div>}
          {orderTemplate && orderPickListActive && <div className="flex gap-1.5 overflow-x-auto border-b border-dark-border/70 bg-dark-bg/35 px-2 py-2">
            {orderPickListPageTabs.map(tab => {
              const count = data?.queue_counts?.[tab.id] || { pending: 0, completed: 0, total: 0 };
              return <button key={tab.id} type="button" onClick={() => selectTab(tab.id)} className={`shrink-0 rounded-lg border px-3 py-1.5 text-[10px] font-semibold transition-colors ${activeTab === tab.id ? "border-violet-500/45 bg-violet-500/15 text-violet-300" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-violet-500/30 hover:text-dark-text2"}`}><span>{tab.label}</span><span className="ml-2 tabular-nums opacity-70">{count.pending} pending · {count.completed} done</span></button>;
            })}
          </div>}
          {orderTemplate && orderRiskHoldActive && <div className="flex gap-1.5 overflow-x-auto border-b border-dark-border/70 bg-dark-bg/35 px-2 py-2">
            {orderRiskHoldPageTabs.map(tab => {
              const count = data?.queue_counts?.[tab.id] || { pending: 0, completed: 0, total: 0 };
              return <button key={tab.id} type="button" onClick={() => selectTab(tab.id)} className={`shrink-0 rounded-lg border px-3 py-1.5 text-[10px] font-semibold transition-colors ${activeTab === tab.id ? "border-violet-500/45 bg-violet-500/15 text-violet-300" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-violet-500/30 hover:text-dark-text2"}`}><span>{dashboardConfig.tab_labels[tab.id] || tab.label}</span><span className="ml-2 tabular-nums opacity-70">{count.pending} pending · {count.completed} done</span></button>;
            })}
          </div>}
          {sopTemplate && (sopOverviewActive || sopNewOverviewActive || sopMainActive) && <div className="flex gap-1.5 overflow-x-auto border-b border-dark-border/70 bg-dark-bg/35 px-2 py-2">
            {(sopNewOverviewActive ? sopNewOverviewPageTabs : sopMainActive ? sopMainPageTabs : sopOverviewPageTabs).map(tab => <button key={tab.id} type="button" onClick={() => selectTab(tab.id)} className={`max-w-52 shrink-0 rounded-lg border px-3 py-1.5 text-[10px] font-semibold transition-colors ${activeTab === tab.id ? "border-indigo-500/45 bg-indigo-500/15 text-indigo-300" : "border-dark-border bg-dark-bg2 text-dark-text3 hover:border-indigo-500/30 hover:text-dark-text2"}`}><span className="block truncate">{dashboardConfig.tab_labels[tab.id] || tab.label}</span></button>)}
          </div>}
          {orderAction && orderDashboard && (orderAction === "item" ? orderAddRowQueues[0] : orderQueue) && <OrderSourceActionDialog action={orderAction} pageId={data!.id} dashboard={orderDashboard} queue={(orderAction === "item" ? orderAddRowQueues[0] : orderQueue)!} queueChoices={orderAction === "item" ? orderAddRowQueues : undefined} initialGroup={activeOrderSource?.label} onSaved={orderSaved} onClose={() => setOrderAction(null)} />}
        </div> : null}

        {(!data || orderInitialSyncPending || (sourceFeatures.managedTabs && (!workspaceLoaded || !visiblePageTabs.some(tab => tab.id === activeTab)))) && <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-dark-border bg-dark-bg2"><CollectionSkeleton contentOnly name={orderSourceActive ? "Order data" : "Custom page"} columns={skeletonColumns} /></div>}

        {activeTab !== "connection" && activeTab !== "sync" && data && !orderInitialSyncPending && (!sourceFeatures.managedTabs || (workspaceLoaded && visiblePageTabs.some(tab => tab.id === activeTab))) && <div className={`flex min-h-0 flex-col pr-1 ${productsTemplate ? "flex-1" : "flex-none"}`}>
          {Boolean(workspace.charts?.length) && <div className="mb-4"><React.Suspense fallback={<div className="h-24 animate-pulse rounded-xl border border-dark-border bg-dark-bg2" aria-label="Preparing charts" />}><KlaviyoTemplateCharts pageId={data.id} refreshKey={data} specs={workspace.charts} onSpecsChange={charts => { const next = { ...workspace, charts }; setWorkspace(next); void api.customPages.saveWorkspace(data.id, next).catch(requestError => setInlineError(requestError?.message || "Chart title could not be saved.")); }} query={{ source_id: sourceQueryTab !== "database" && sourceQueryTab !== "all" && sourceQueryTab !== "connection" ? sourceQueryTab : undefined, search: search || undefined, filters: defaultsAppliedFor.current === id ? columnFilters : undefined, date_from: dateFrom || undefined, date_to: dateTo || undefined }} /></React.Suspense></div>}
          {Boolean(activeKpiColumns.length) && <div className="mb-4"><CustomPageKpiGrid columns={activeKpiColumns} rows={tableRows} /></div>}
          {adaptiveWorkfolioTemplate && <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="text-xs font-semibold text-dark-text">Overview</h2><span className="text-[10px] text-dark-text3">{BUILT_IN_CUSTOM_PAGE_DATA_SOURCES.find(source => source.id === activeDataSourceId)?.label || activeDataSourceId} · Workfolio layout</span></div>}
          {inventoryUpdateTemplate && data.inventory_summary && <InventoryUpdateTemplateSummary summary={data.inventory_summary} />}
          {oosTemplate && <OosTableSummary summary={data.oos_summary} rows={data.rows} totalRows={data.total_rows} />}
          {(smartTemplate || adaptiveWorkfolioTemplate) && <SmartTemplateSummary totalRows={data.total_rows} headers={activeTableHeaders} rows={rows} profile={smartProfile} />}
          {sourceMatchesTemplate && activeTemplateType === "ads" && activeTab === "conversions" && <AdsConversionsSummary rows={rows} />}
          {sourceMatchesTemplate && activeTemplateType === "sop" && activeTab === "all_departments" && <SopStatusSummary rows={rows} />}
          {sourceMatchesTemplate && sopNewOverviewTemplate && <SopNewOverviewSummary rows={rows} />}
          {sourceMatchesTemplate && sopMainTemplate && <SopMainSummary rows={rows} />}
          {ordersLayout && <div ref={setTableFiltersTarget} />}
          {tools.table && <div className={`relative flex min-h-0 flex-col overflow-hidden border border-dark-border bg-dark-bg2 ${oosTemplate ? "rounded-lg" : "rounded-xl"} ${productsTemplate ? "card flex-1 p-0" : "flex-none"}`}>
            {!productsTemplate && !inventoryUpdateTemplate && !oosTemplate && <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border px-5 py-4">
              <div className="flex min-w-0 flex-wrap items-center gap-4">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-dark-text"><Layers size={16} className="text-indigo-400" />{activeTab === "all" ? displayPageTitle(titleOverride || dashboardConfig.general.display_name || data.title) : (dashboardConfig.tab_labels[activeTab] || data.sources.find(source => source.id === activeTab)?.label || data.title)}</div>
                  <div className="mt-1 text-xs text-dark-text3">Showing {tableRows.length.toLocaleString()} of {data.total_rows.toLocaleString()} rows</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {orderAddRowQueues.length > 0 && <button type="button" onClick={() => setOrderAction("item")} className="btn-secondary h-9"><Plus size={12} />Add row</button>}
              </div>
            </div>}
          {inlineError && <div className="flex justify-end px-3 pt-2"><div role="alert" className="flex max-w-sm items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/95 px-3 py-2 text-xs font-semibold text-white shadow-sm">{inlineError}</div></div>}

          {productsTemplate && sourceMatchesTemplate && data.total_rows === 0 && !(search || Object.values(columnFilters).some(Boolean) || dateFrom || dateTo || productStore !== "all") && <div className="absolute inset-0 z-30 flex items-center justify-center bg-dark-bg2"><div className="inline-flex items-center gap-2 rounded-xl border border-violet-500/20 bg-violet-500/10 px-4 py-2.5 text-xs font-bold text-violet-300"><span>Preparing product data</span><span className="inline-flex items-end gap-0.5" aria-hidden="true">{[0, 1, 2].map(dot => <span key={dot} className="h-1 w-1 animate-bounce rounded-full bg-current" style={{ animationDelay: `${dot * 140}ms` }} />)}</span></div></div>}
          <div className={`flex min-h-0 flex-col ${productsTemplate ? "flex-1" : "flex-none"} ${oosTemplate ? "oos-template-table" : ""}`}>{!loading && Boolean(dateFrom || dateTo) && tableRows.length === 0
            ? <div role="status" className="flex min-h-48 w-full items-center justify-center px-4 py-16 text-center text-xs text-dark-text3">No results found</div>
            : inventoryUpdateTemplate
            ? <InventoryUpdateTemplateTable pinnedColumns={templatePins.rowProps.pinned} rows={tableRows} headers={activeTableHeaders} visibleColumns={visibleColumns} columnOverrides={displayColumnOverrides} storageKey={`custom-page:${data.id}:${activeTab}:inventory`} sortCol={sortCol} sortDir={sortDir} onSort={tools.sorting ? sortColumn : undefined} onColumnOrderChange={replaceActiveColumnOrder} loading={loading} onOpen={row => { setDetailTab("overview"); setDetailRow(row); }} />
            : sopTemplate && sopViewMode === "cards"
            ? !sourceMatchesTemplate
              ? <AdaptiveRecordCardGrid rows={tableRows} headers={activeTableHeaders.filter(header => visibleColumns[header] !== false)} columnOverrides={displayColumnOverrides} onOpenDetails={row => { setDetailTab("overview"); setDetailRow(row); }} onOpenTags={row => { setDetailTab("builtin-tags"); setDetailRow(row); }} />
              : sopMainResourceTemplate
              ? <SopMainResourceGrid rows={tableRows} />
              : sopMainTemplate
                ? <SopMainProcedureLibrary rows={tableRows} onOpenDetails={row => { setDetailTab("sop-workflow"); setDetailRow(row); }} onOpenTags={row => { setDetailTab("builtin-tags"); setDetailRow(row); }} />
                : sopNewOverviewTemplate
                  ? <SopNewOverviewCardGrid rows={tableRows} onOpenDetails={row => { setDetailTab("sop-workflow"); setDetailRow(row); }} onOpenTags={row => { setDetailTab("builtin-tags"); setDetailRow(row); }} />
                  : <SopCardGrid rows={tableRows} headers={activeTableHeaders.filter(header => visibleColumns[header] !== false)} columnOverrides={displayColumnOverrides} onOpenDetails={row => { setDetailTab("overview"); setDetailRow(row); }} onOpenTags={row => { setDetailTab("builtin-tags"); setDetailRow(row); }} />
            : <CustomDataTable
                storageKey={`custom-page:${data.id}:${activeTab}`}
                headers={activeTableHeaders}
                columnOrder={activeTableHeaders}
                onColumnOrderChange={replaceActiveColumnOrder}
                rows={tableRows}
                visibleColumns={visibleColumns}
                columnLabels={oosTemplate ? OOS_COLUMN_LABELS : sourceFeatures.cellRenderer === "ads" && activeTab === "overview" ? { "Purchase Amt": "Meta purchase value", "Purchase Value": "Meta purchase value", CPA: "Cost per purchase" } : undefined}
                columnOverrides={displayColumnOverrides}
                onConfigureColumnColor={tools.columns ? header => {
                  setColumnColorValue(null);
                  setColumnColorTarget("pillColor");
                  setDatePickerOpen(false);
                  setActiveColumnPicker({ column: header, type: "color" });
                } : undefined}
                sortCol={sortCol}
                sortDir={sortDir}
                onSort={tools.sorting ? sortColumn : undefined}
                selectedRowIds={selectedRowIds}
                onToggleSelectAll={toggleSelectAll}
                onToggleSelectRow={toggleSelectRow}
                rowSelectable={klaviyoSource ? row => row._klaviyo_group !== "true" : undefined}
                showSelection={oosTemplate ? false : templateFeatures.rowSelection || (data?.source_type === "database" && !readOnlySource)}
                pinnedColumns={templatePins.rowProps.pinned}
                onRowClick={sopTemplate ? row => { setDetailTab(sourceMatchesTemplate && sopNewOverviewTemplate ? "sop-workflow" : "overview"); setDetailRow(row); } : rowModalEnabled ? row => { if (row._klaviyo_group === "true") { const key = row._klaviyo_group_key; setExpandedKlaviyoGroups(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; }); return; } setAdsParents([]); setDetailTab("overview"); setDetailRow(row); } : undefined}
                onCellClick={(header, row) => { if (sourceFeatures.analyticsMode === "collection" && /^GA4\b/i.test(header.trim()) && row[header]?.trim()) { setDetailTab("connected-analytics"); setDetailRow(row); return true; } return false; }}
                editable={!readOnlySource && !oosTemplate && (!orderTemplate || !!orderDashboard?.can_edit)}
                columnTypes={tableColumnTypes}
                emojiOptions={{ ...(data.filter_options || {}), ...tableDropdownOptions }}
                removableDropdownOptions={orderTemplate ? { "Work Status": orderDashboard?.custom_work_status_options || [] } : undefined}
                dropdownMenuWidth={orderTemplate ? 180 : 220}
                compactDropdownColumns={orderCompactDropdownColumns}
                showDropdownClearOption={!orderTemplate}
                inlineEditColumns={readOnlySource || orderTemplate || oosTemplate ? [] : customColumnNames}
                onCreateDropdownOption={readOnlySource || orderTemplate || oosTemplate ? undefined : createDropdownOption}
                onDeleteDropdownOption={readOnlySource || oosTemplate ? undefined : orderTemplate ? async (column, value) => {
                  if (column !== "Work Status") return false;
                  try { return await deleteOrderWorkStatus(value); }
                  catch (reason: any) { setInlineError(reason?.message || "Could not delete the work status."); return false; }
                } : removeDropdownOption}
                onApplyColumn={readOnlySource || orderTemplate || oosTemplate ? undefined : applyCustomColumn}
                onClearColumn={readOnlySource || orderTemplate || oosTemplate ? undefined : clearCustomColumn}
                columnWidths={oosTemplate ? OOS_COLUMN_WIDTHS : undefined}
                readOnlyColumns={adsRecordTemplate ? ["Campaign", "Last synced / updated"] : readOnlySource || oosTemplate ? data.headers : data.source_type === "sheet" ? (orderTemplate ? orderReadOnlyColumns : ["Source Sheet", "Last synced / updated"]) : ["Last synced / updated"]}
                newRowIds={newInlineRowIds}
                onCellChange={changeInlineCell}
                loading={loading}
                productChrome={templateFeatures.productTableChrome}
                typography={customTableChrome || adsTemplate || oosTemplate ? "inventory" : "default"}
                headerPills={customTableChrome || auditClientSort || orderTemplate || oosTemplate}
                centerCells={customTableChrome || adsTemplate} /* Ads: values centred under headers, clear of the pinned columns' shadow (tester BUG-179). */
                suppressCellTooltips={true}
                scrollLongCells={orderTemplate}
                showFullCellContent={orderTemplate}
                editOnDoubleClickOnly={orderTemplate}
                renderCell={renderTemplateCell}
                rowDepth={klaviyoSource ? row => Number(row._klaviyo_depth || 0) : undefined}
                rowExpandable={expandableTemplate ? () => true : klaviyoSource ? row => row._klaviyo_group === "true" : undefined}
                rowExpanded={expandableTemplate ? row => expandedAdsRows.has(adsRowKey(row)) : klaviyoSource ? row => expandedKlaviyoGroups.has(row._klaviyo_group_key) : undefined}
                renderExpandedRow={sopTemplate ? row => sourceMatchesTemplate ? <SopExpandedRow row={row} onOpenDetails={() => { setDetailTab(sopNewOverviewTemplate ? "sop-workflow" : "overview"); setDetailRow(row); }} onOpenTags={() => { setDetailTab("builtin-tags"); setDetailRow(row); }} /> : <AdaptiveExpandedRow row={row} headers={data.headers} onOpenTags={() => { setDetailTab("builtin-tags"); setDetailRow(row); }} /> : undefined}
                onToggleRowExpanded={expandableTemplate ? toggleAdsRow : klaviyoSource ? row => setExpandedKlaviyoGroups(current => { const next = new Set(current); const key = row._klaviyo_group_key; if (next.has(key)) next.delete(key); else next.add(key); return next; }) : undefined}
              />}</div>
          {tools.pagination && <ProductTablePagination page={page} totalPages={totalPages} pageSize={pageSize} pageSizeOptions={oosTemplate ? [50, 100, 250, 500] : [50, 100, 200, 400]} totalCount={totalRowCount} noun={oosTemplate ? "styles" : "records"} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1); }} />}
          </div>}
        </div>}

        {activeTab === "__legacy_connection" && data && <div className="flex-1 overflow-auto"><div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4"><Shield size={16} className="mt-0.5 shrink-0 text-indigo-400" /><div><h4 className="text-xs font-semibold tracking-wide text-indigo-400">Connection Diagnostics</h4><p className="mt-0.5 text-[11px] text-dark-text3">{data.source_type === "database" ? "This custom page stores its records in the application database." : "This custom page reads its columns, filters, sorting values, and rows from the connected Google Sheet."}</p></div></div>
          {data.source_type === "database" ? <div className="card border-dark-border"><div className="mb-3 flex items-center gap-2"><div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/10"><Database size={15} className="text-indigo-400" /></div><div><h4 className="text-xs font-bold text-dark-text">Application Database</h4><p className="text-[9px] text-dark-text3">Managed custom-page dataset</p></div></div><p className="text-[10px] text-dark-text3">{data.database_config?.columns.length || 0} configured columns · {data.source_total_rows} stored records</p></div> : <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">{data.sources.map(source => <div key={source.id} className="card border-dark-border transition-all duration-300 hover:border-indigo-500/30">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3"><div className="flex items-center gap-2"><div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10"><Sheet size={15} className="text-emerald-400" /></div><div><h4 className="text-xs font-bold text-dark-text">Google Sheets</h4><p className="text-[9px] text-dark-text3">Live custom-page data source</p></div></div><div className="flex items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[9px] font-bold text-emerald-400"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />Connected</div></div>
            <p className="mb-4 text-[10px] leading-relaxed text-dark-text3">This source is read dynamically; populated columns drive the table, search, filters, sorting, and pagination.</p>
            <div className="mb-4 rounded-lg border border-dark-border bg-dark-bg/50 px-2 py-1.5 text-[9px]"><span className="block uppercase text-dark-text3">Sheet tab</span><span className="font-semibold text-dark-text">{source.label}</span></div>
            <a href={source.sheet_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-300 hover:text-emerald-200">Open Google Sheet <ExternalLink size={11} /></a>
          </div>)}</div>}
        </div></div>}

        {activeTab === "sync" && data && <div className="flex-1 overflow-auto"><CustomPageConnections managedSource={orderTemplate ? { onRefresh: async () => { orderSaved(await orderManagementApi.get(data.id, true)); }, onEdit: orderDashboard?.can_edit ? () => setOrderAction("connection") : undefined, lastSuccessfulRefresh: orderDashboard?.last_successful_refresh || data.last_successful_refresh, syncHistory: orderSyncHistory } : undefined} mode="sync" pageId={data.id} sourceType={data.source_type} columns={data.database_config?.columns || data.headers.filter(header => header !== "Source Sheet").map(name => ({ name }))} sources={data.sources} allowedKinds={connectionKinds} onAddSheet={addGoogleSheetSource} onDataChanged={() => void fetchData(true)} /></div>}

        {activeTab === "connection" && data && <div className="flex-1 overflow-auto"><CustomPageConnections managedSource={orderTemplate ? { onRefresh: async () => { orderSaved(await orderManagementApi.get(data.id, true)); }, onEdit: orderDashboard?.can_edit ? () => setOrderAction("connection") : undefined, lastSuccessfulRefresh: orderDashboard?.last_successful_refresh || data.last_successful_refresh } : undefined} pageId={data.id} sourceType={data.source_type} columns={data.database_config?.columns || data.headers.filter(header => header !== "Source Sheet").map(name => ({ name }))} sources={data.sources} allowedKinds={connectionKinds} onAddSheet={addGoogleSheetSource} onDataChanged={() => void fetchData(true)} /></div>}

        {importOpen && data?.source_type === "database" && <>
          <PageOverlay><div className="fixed inset-y-0 z-[90] bg-slate-950/65 backdrop-blur-sm" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !importLoading && setImportOpen(false)} /></PageOverlay>
          <PageOverlay><div className="fixed inset-y-0 z-[91] flex items-center justify-center p-6" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !importLoading && setImportOpen(false)}>
            <form onSubmit={event => { event.preventDefault(); void importGoogleSheet(); }} className="flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/60" onMouseDown={event => event.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-dark-border px-5 py-4"><div><div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Bulk data entry</div><h2 className="mt-1 flex items-center gap-2 text-xs font-bold text-dark-text"><Sheet size={15} className="text-emerald-400" />Import Google Sheet</h2></div><button type="button" disabled={importLoading} onClick={() => setImportOpen(false)} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"><X size={18} /></button></div>
              <div className="space-y-4 p-5">
                <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-3 text-[10px] leading-5 text-dark-text3">Sheet header names must match the database columns. Matching is case-insensitive. Available columns: <span className="font-semibold text-dark-text2">{data.database_config?.columns.map(column => column.name).join(", ")}</span></div>
                {importError && <div className="rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-400">{importError}</div>}
                {importResult && <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3 text-xs text-emerald-300">{importResult}</div>}
                <label><span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Google Sheet URL</span><input type="url" required value={importSheetUrl} onChange={event => { setImportSheetUrl(event.target.value); setImportResult(""); }} placeholder="https://docs.google.com/spreadsheets/d/..." className="input-field h-10 w-full" /></label>
                <label><span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3">Sheet tab</span>{importTabs.length ? <select value={importTabName} onChange={event => setImportTabName(event.target.value)} className="input-field h-10 w-full">{importTabs.map(tab => <option key={tab} value={tab}>{tab}</option>)}</select> : <input required value={importTabName} onChange={event => setImportTabName(event.target.value)} className="input-field h-10 w-full" />}</label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={skipImportDuplicates} onChange={event => setSkipImportDuplicates(event.target.checked)} className="h-3.5 w-3.5 accent-indigo-500" />Skip rows that already exist in this page</label>
              </div>
              <div className="flex justify-end gap-3 border-t border-dark-border px-5 py-4"><button type="button" disabled={importLoading} onClick={() => setImportOpen(false)} className="btn-secondary">Close</button><button type="submit" disabled={importLoading || !importSheetUrl.trim() || !importTabName.trim()} className="btn-primary"><Upload size={12} />{importLoading ? "Importing..." : "Import Rows"}</button></div>
            </form>
          </div></PageOverlay>
        </>}

        {rowEditor && data?.database_config && <>
          <PageOverlay><div className="fixed inset-y-0 z-[90] bg-slate-950/65 backdrop-blur-sm" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !rowSaving && setRowEditor(null)} /></PageOverlay>
          <PageOverlay><div className="fixed inset-y-0 z-[91] flex items-center justify-center p-6" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={() => !rowSaving && setRowEditor(null)}>
            <form onSubmit={event => { event.preventDefault(); void saveDatabaseRow(); }} className="flex w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/60" style={{ maxHeight: "min(760px, calc(100vh - 48px))" }} onMouseDown={event => event.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-dark-border px-5 py-4"><div><div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Database record</div><h2 className="mt-1 text-xs font-bold text-dark-text">{rowEditor.rowId ? "Edit Record" : "Add Record"}</h2></div><button type="button" disabled={rowSaving} onClick={() => setRowEditor(null)} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"><X size={18} /></button></div>
              <div className="min-h-0 flex-1 overflow-y-auto p-5">{rowError && <div className="mb-4 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-400">{rowError}</div>}<div className="grid grid-cols-1 gap-4 md:grid-cols-2">{data.database_config.columns.map(column => <label key={column.name} className={column.type === "text" ? "md:col-span-2" : ""}><span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3">{column.name}{column.required && <span className="text-red-400"> *</span>}</span>{column.type === "boolean" ? <select value={rowEditor.values[column.name] || ""} required={column.required} onChange={event => setRowEditor(current => current ? { ...current, values: { ...current.values, [column.name]: event.target.value } } : current)} className="input-field h-10 w-full"><option value="">Select...</option><option value="true">Yes</option><option value="false">No</option></select> : <input type={column.type === "number" ? "number" : column.type === "date" ? "date" : column.type === "url" ? "url" : "text"} step={column.type === "number" ? "any" : undefined} required={column.required} value={rowEditor.values[column.name] || ""} onChange={event => setRowEditor(current => current ? { ...current, values: { ...current.values, [column.name]: event.target.value } } : current)} className="input-field h-10 w-full" />}</label>)}</div></div>
              <div className="flex items-center justify-between border-t border-dark-border px-5 py-4"><div>{rowEditor.rowId && <button type="button" disabled={rowSaving} onClick={() => void deleteDatabaseRow()} className="btn-secondary text-red-400 hover:text-red-300"><Trash2 size={12} />Delete</button>}</div><div className="flex gap-3"><button type="button" disabled={rowSaving} onClick={() => setRowEditor(null)} className="btn-secondary">Cancel</button><button type="submit" disabled={rowSaving} className="btn-primary"><Save size={12} />{rowSaving ? "Saving..." : "Save Record"}</button></div></div>
            </form>
          </div></PageOverlay>
        </>}

        {columnEditor && data && <>
          <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[140] bg-slate-950/70 backdrop-blur-sm" onMouseDown={() => !columnEditorSaving && setColumnEditor(null)} /></PageOverlay>
          <PageOverlay><div className="fixed inset-0 z-[141] grid place-items-center p-6" onMouseDown={() => !columnEditorSaving && setColumnEditor(null)}><form onSubmit={async event => {
            event.preventDefault();
            if (!columnEditor.name.trim() || columnEditorSaving) return;
            setColumnEditorSaving(true); setColumnEditorError("");
            try {
              const sourceId = data.source_type === "sheet" ? (data.active_source_id || data.sources[0]?.id) : undefined;
              const options = Array.from(new Set(columnEditor.options.split(/[\n,]/).map(value => value.trim()).filter(Boolean))).slice(0, 100);
              const storageType: "text" | "number" | "boolean" | "date" | "url" = ["dropdown", "emoji", "color"].includes(columnEditor.type)
                ? "text"
                : columnEditor.type as "text" | "number" | "boolean" | "date" | "url";
              const uiType = columnEditor.type === "number" ? "text" : columnEditor.type;
              await api.customPages.updateColumn(data.id, columnEditor.originalName, { name: columnEditor.name.trim(), type: storageType, column_type: uiType, options, required: columnEditor.required, filterable: columnEditor.filterable, source_id: sourceId });
              if (columnEditor.originalName !== columnEditor.name.trim()) {
                const nextWorkspace = replaceColumnReference(workspace, columnEditor.originalName, columnEditor.name.trim()) as typeof workspace;
                await saveWorkspace(nextWorkspace);
                setColumnFilters(current => Object.fromEntries(Object.entries(current).map(([key, value]) => [key === columnEditor.originalName ? columnEditor.name.trim() : key, value])));
                setSortCol(current => current === columnEditor.originalName ? columnEditor.name.trim() : current);
              }
              setColumnEditor(null);
              await fetchData(false, true);
            } catch (requestError: any) { setColumnEditorError(requestError?.message || "Could not update this column."); }
            finally { setColumnEditorSaving(false); }
          }} className="w-full max-w-lg space-y-4 rounded-2xl border border-dark-border bg-dark-bg2 p-5 shadow-2xl" onMouseDown={event => event.stopPropagation()}>
            <div><h2 className="text-xs font-bold text-dark-text">Configure column</h2><p className="mt-1 text-[10px] text-dark-text3">Rename the field and reuse its type and settings everywhere this template displays it.</p></div>
            {columnEditorError && <div className="rounded-lg border border-red-500/25 bg-red-500/10 p-3 text-xs text-red-400">{columnEditorError}</div>}
            <label className="block text-xs font-semibold text-dark-text2">Column name<input value={columnEditor.name} disabled={columnEditor.originalName === productSharedKey} onChange={event => setColumnEditor(current => current ? { ...current, name: event.target.value } : current)} className="input-field mt-1 h-9 w-full disabled:opacity-60" /></label>
            <label className="block text-xs font-semibold text-dark-text2">Type<select value={columnEditor.type} onChange={event => setColumnEditor(current => current ? { ...current, type: event.target.value as CustomColumnType } : current)} className="input-field mt-1 h-9 w-full">{CUSTOM_COLUMN_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            {columnEditor.type === "dropdown" && <label className="block text-xs font-semibold text-dark-text2">Dropdown values<textarea value={columnEditor.options} onChange={event => setColumnEditor(current => current ? { ...current, options: event.target.value } : current)} className="input-field mt-1 min-h-24 w-full py-2" placeholder="One value per line" /></label>}
            {data.source_type === "database" && <div className="grid grid-cols-2 gap-3"><label className="flex items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={columnEditor.required} onChange={event => setColumnEditor(current => current ? { ...current, required: event.target.checked } : current)} />Required</label><label className="flex items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={columnEditor.filterable} onChange={event => setColumnEditor(current => current ? { ...current, filterable: event.target.checked } : current)} />Filterable</label></div>}
            <div className="flex justify-end gap-3 border-t border-dark-border pt-4"><button type="button" disabled={columnEditorSaving} onClick={() => setColumnEditor(null)} className="btn-secondary">Cancel</button><button type="submit" disabled={columnEditorSaving || !columnEditor.name.trim()} className="btn-primary"><Save size={12} />{columnEditorSaving ? "Saving..." : "Save column"}</button></div>
          </form></div></PageOverlay>
        </>}

        {addColumnOpen && <CustomPageAddColumnModal
          canEdit={!orderTemplate || !!orderDashboard?.can_edit}
          onClose={() => setAddColumnOpen(false)}
          onCreated={addColumn}
          targetControls={orderTemplate && !!orderColumnTargetQueue?.groups.length ? <label className="block text-xs font-semibold text-dark-text2">Group<select className="input-field mt-1 w-full" value={orderColumnTargetQueue.groups.includes(orderGroup) ? orderGroup : orderColumnTargetQueue.groups[0]} onChange={event => setOrderGroup(event.target.value)}>{orderColumnTargetQueue.groups.map(group => <option key={group}>{group}</option>)}</select></label> : undefined}
        />}

        {collectionImagePreview && <CollectionImagePreview imageUrl={collectionImagePreview.imageUrl} collectionName={collectionImagePreview.collectionName} onClose={() => setCollectionImagePreview(null)} />}

        {detailRow && data && <CustomPageRecordModal
          key={`${detailRow._row_id || "row"}:${detailTab}`}
          pageId={data.id}
          sourceKey={modalSourceKey}
          templateType={data.template_type}
          contextLabel={data.title}
          initialTabId={sopProcedureLibraryTemplate && detailTab === "overview" ? "sop-workflow" : detailTab}
          showOverview={!sopProcedureLibraryTemplate}
          extraTabAccent="indigo"
          recordTitle={modalRecordName}
          headerContent={adsRecordTemplate && adsParents.length > 0 ? <nav aria-label="Campaign hierarchy" className="flex max-w-[38vw] items-center gap-1 overflow-x-auto text-[11px] text-dark-text3">
            {adsParents.length > 0 && <button type="button" className="shrink-0 text-indigo-500 hover:underline" onClick={() => { const parent = adsParents[adsParents.length - 1]; setAdsParents(current => current.slice(0, -1)); setDetailTab("overview"); setDetailRow(parent); }}>Back</button>}
            {[...adsParents, detailRow].map((row, index) => <React.Fragment key={row._row_id}>
              {index > 0 && <span aria-hidden="true">/</span>}
              {index < adsParents.length ? <button type="button" className="max-w-32 shrink-0 truncate text-indigo-500 hover:underline" title={row.Name || row.Campaign} onClick={() => { setAdsParents(current => current.slice(0, index)); setDetailTab("overview"); setDetailRow(row); }}>{row.Name || row.Campaign}</button>
                : <span aria-current="page" className="max-w-32 shrink-0 truncate">{row.Name || row.Campaign}</span>}
            </React.Fragment>)}
          </nav> : undefined}
          row={detailRow}
          rows={modalRows}
          headers={modalHeaders}
          tabs={workspace.tabs_by_source[modalSourceKey] || []}
          columnColorRules={workspace.color_rules_by_source[modalSourceKey] || {}}
          canEdit={!readOnlySource && !oosTemplate && (orderTemplate ? !!orderDashboard?.can_edit : data.source_type === "sheet" || !data.active_source_id)}
          readOnlyHeaders={adsRecordTemplate || readOnlySource || orderTemplate || oosTemplate ? modalHeaders : ["Last synced / updated"]}
          canConfigure={rowModalEnabled && !readOnlySource && (!orderTemplate || !!orderDashboard?.can_edit)}
          rowPosition={detailRowIndex + 1}
          rowCount={modalRows.length}
          onPreviousRow={detailRowIndex > 0 ? () => { setDetailTab(sopProcedureLibraryTemplate ? "sop-workflow" : "overview"); setDetailRow(modalRows[detailRowIndex - 1]); } : undefined}
          onNextRow={detailRowIndex >= 0 && detailRowIndex < modalRows.length - 1 ? () => { setDetailTab(sopProcedureLibraryTemplate ? "sop-workflow" : "overview"); setDetailRow(modalRows[detailRowIndex + 1]); } : undefined}
          onClose={() => setDetailRow(null)}
          onSaveField={saveModalField}
          onAddColumn={addModalColumn}
          onTabsChange={tabs => saveWorkspace({ ...workspace, tabs_by_source: { ...workspace.tabs_by_source, [modalSourceKey]: tabs } })}
          onColumnColorRulesChange={rules => saveWorkspace({ ...workspace, color_rules_by_source: { ...workspace.color_rules_by_source, [modalSourceKey]: rules } })}
          loadContent={loadModalContent}
          saveStoredContent={saveModalStoredContent}
          loadTagCatalog={!orderTemplate && modalTagRecordKey && modalRecordName ? loadModalTagCatalog : undefined}
          saveTagCatalog={!orderTemplate && modalTagRecordKey && modalRecordName ? saveModalTagCatalog : undefined}
          collectionStyle={adsRecordTemplate || orderTemplate || templateFeatures.recordPresentation !== "generic" || sopTemplate}
          inlineInfoCardActions={data.template_type === "collection" || (data.template_type === "custom" && activeDataSourceId === "collection")}
          tagsTabLabel={adsRecordTemplate ? "All Tags" : undefined}
          productStyle={templateFeatures.recordPresentation === "products" && !orderTemplate}
          directInfoEditing={sourceFeatures.cellRenderer === "audit"}
          kpiColumns={workspace.modal_kpis_by_source[modalSourceKey] ?? (adsRecordTemplate ? [] : data.headers)}
          onKpiColumnsChange={columns => saveWorkspace({ ...workspace, modal_kpis_by_source: { ...workspace.modal_kpis_by_source, [modalSourceKey]: columns } })}
          reachOutUsers={data.reach_out_users || []}
          reachoutsCanEdit={oosTemplate ? true : undefined}
          workStatusConfig={orderTemplate && orderModalWorkRecord && orderDashboard ? { value: orderModalWorkRecord.work.status, options: orderDashboard.work_status_options?.length ? orderDashboard.work_status_options : [...WORK_STATUSES], removableOptions: orderDashboard.custom_work_status_options || [], canEdit: Boolean(orderDashboard.can_edit && !orderModalWorkRecord.identity_warning && !orderModalWorkRecord.identity_review_required), onChange: saveOrderModalWorkStatus, onDelete: deleteOrderWorkStatus } : undefined}
          overviewContent={adsRecordTemplate ? <AdsTemplateOverview row={detailRow} children={adsChildRows} loading={adsHierarchy.loading} error={adsHierarchy.error} range={adsHierarchy.range} onOpen={openAdsChild} onRetry={adsHierarchy.retry} /> : orderTemplate ? (_openTab, layout) => <OrderRowInfoPanel layout={layout} headers={layout.availableHeaders} row={detailRow} editableHeaders={orderDashboard?.can_edit && orderModalWorkRecord && !orderModalWorkRecord.identity_warning && !orderModalWorkRecord.identity_review_required ? orderEditableSourceColumns : undefined} columnTypes={tableColumnTypes} dropdownOptions={tableDropdownOptions} onSave={orderDashboard?.can_edit && orderModalWorkRecord && !orderModalWorkRecord.identity_warning && !orderModalWorkRecord.identity_review_required ? saveOrderModalInfoField : undefined} /> : oosTemplate && id ? (_openTab, layout) => <div className="space-y-4"><OosStyleDetails pageId={id} row={detailRow} /><ReadOnlyRowInfoCards row={detailRow} layout={layout} excludedHeaders={["First OOS Reported"]} /></div> : activeDataSourceId === "sop" && !sopProcedureLibraryTemplate ? (openTab, layout) => <div className="space-y-4"><SopOverviewInfoTab row={detailRow} openTab={openTab} /><ReadOnlyRowInfoCards row={detailRow} layout={layout} /></div> : sourceFeatures.recordPresentation === "products" && !orderTemplate ? (openTab, layout) => <div className="space-y-4"><ProductStyleOverview
            product={productFromTemplateRow(detailRow)}
            metricWindow="60d"
            note={detailRow["Listing Notes"] || detailRow.Notes || ""}
            noteDraft={detailRow["Listing Notes"] || detailRow.Notes || ""}
            canViewWork
            onOpenMode={(mode: ProductOverviewMode) => {
              if (mode === "tags" || mode === "googleLabel") openTab("shopify-tagging");
              else if (mode === "notes") openTab("builtin-notes");
              else if (mode === "work" || mode === "taskTracker") openTab("builtin-work");
            }}
          /><ReadOnlyRowInfoCards row={detailRow} layout={layout} /></div> : undefined}
          extraTabs={[
            ...orderSourceTabs,
            ...(productsSource && auth?.user?.role === "admin" ? [{ id: "products-access", label: "Access", content: <React.Suspense fallback={customerTabFallback}><ProductsAccessTab /></React.Suspense> }] : []),
            ...(sopProcedureLibraryTemplate ? [
              { id: "sop-workflow", label: "Workflow", content: (openTab: (tabId: string) => void) => <SopProcedureTabShell row={detailRow} onOpenTab={openTab}><SopProcedureWorkflow row={detailRow} /></SopProcedureTabShell> },
              { id: "sop-subtasks", label: "Subtasks", content: (openTab: (tabId: string) => void) => <SopProcedureTabShell row={detailRow} onOpenTab={openTab}><SopProcedureSubtasks row={detailRow} /></SopProcedureTabShell> },
              { id: "sop-approval", label: "Approval & validation", content: (openTab: (tabId: string) => void) => <SopProcedureTabShell row={detailRow} onOpenTab={openTab}><SopProcedureApproval row={detailRow} /></SopProcedureTabShell> },
              { id: "sop-source-notes", label: "Source notes", content: (openTab: (tabId: string) => void) => <SopProcedureTabShell row={detailRow} onOpenTab={openTab}><SopProcedureSourceNotes row={detailRow} /></SopProcedureTabShell> },
            ] : []),
            ...(sourceFeatures.analyticsMode ? [{ id: "connected-analytics", label: "Analytics", content: sourceFeatures.analyticsMode === "products" ? <ProductStyleOverview product={productFromTemplateRow(detailRow)} metricWindow="30d" onOpenMode={() => undefined} visibleSections={{ chart: true, variants: false, workSummary: false, tags: false, googleLabel: false, performance: false, price: false, publishChannels: false, notes: false }} /> : <React.Suspense fallback={customerTabFallback}><ConnectedCollectionAnalyticsTab row={detailRow} /></React.Suspense> }] : []),
            ...(sourceFeatures.tagging ? [{ id: "shopify-tagging", label: "All Tags", content: <ProductTaggingPanel row={detailRow} onTagsChanged={(tags: string) => { if (data.headers.includes("Tags")) void saveModalField("Tags", tags); }} onFieldChanged={(field: string, value: string) => { if (data.headers.includes(field)) void saveModalField(field, value); }} /> }] : []),
          ]}
        />}
        {!embedded && data && <DashboardCustomizationModal
          open={customizeOpen}
          config={{ ...dashboardConfig, tab_order: dashboardConfig.tab_order || workspace.tab_order || [], pinned_columns_by_tab: Object.fromEntries(allPageTabs.map(tab => [tab.id,
            Object.prototype.hasOwnProperty.call(dashboardConfig.pinned_columns_by_tab || {}, tab.id)
              ? dashboardConfig.pinned_columns_by_tab?.[tab.id] || []
              : sourceFeatures.stickyColumns.filter(column => (productCustomizationColumnsByTab?.[tab.id] || columnsByTab[tab.id] || customizationAvailableColumns).includes(column)).slice(0, templateFeatures.stickyColumnCount),
          ])) }}
          definition={dashboardDefinition}
          availableTabs={allPageTabs.map(tab => ({ key: tab.id, label: tab.label }))}
          availableColumns={customizationAvailableColumns.filter(header => header !== "Source Sheet")}
          availableColumnsByTab={productCustomizationColumnsByTab || columnsByTab}
          initialVisibleColumns={data.headers.filter(header => header !== "Source Sheet" && !hidesActiveColumn(header))}
          defaultFilterColumns={data.filter_config?.columns || []}
          reachOutUsers={reachOutUsersLoaded ? reachOutUsers : undefined}
          reachOutUserIds={workspace.reach_out_user_ids}
          templateId={data.template_type}
          templateOptions={SELECTABLE_CUSTOM_PAGE_TEMPLATES.map(template => ({ id: template.id, label: template.label, description: template.capabilities.description }))}
          dataSourceLabel={BUILT_IN_CUSTOM_PAGE_DATA_SOURCES.find(source => source.id === data.data_source_id)?.label || data.data_source_id}
          chartsAvailable
          chartSpecs={workspace.charts || EMPTY_CHART_SPECS}
          suggestedChartSpecs={suggestedChartSpecs}
          chartColumns={data.headers.filter(header => header !== "Source Sheet")}
          chartValueColumns={chartValueColumns}
          kpiCardsAvailable={activeDataSourceId !== "shipping" && !orderTemplate}
          kpiCardsConfig={workspace.kpi_cards}
          numericColumns={numericKpiColumns}
          onChangeDataSource={() => { setCustomizeOpen(false); setDataSourceEditorOpen(true); }}
          saving={customizationSaving}
          onClose={() => setCustomizeOpen(false)}
          onSave={saveDashboardCustomization}
          onReset={resetDashboardCustomization}
          assignedColumnsByTab={managedPageTabs ? Object.fromEntries(managedPageTabs.map(tab => [tab.id, Array.from(new Set([...(productSharedKey ? [productSharedKey] : []), ...tab.columns]))])) : undefined}
          allowColumnReuseAcrossTabs={sourceFeatures.allowColumnReuseAcrossTabs}
          onAddPageTab={data.source_type === "database" && !readOnlySource ? addManagedPageTab : undefined}
          allowHiddenTabAdd={(data.data_source_id === "audit" && data.source_type === "sheet") || orderTemplate}
          onDeletePageTab={orderTemplate ? deleteOrderRiskHoldPageTab : managedPageTabs && managedPageTabs.length > 1 ? deleteManagedPageTab : undefined}
          protectedPageTabKeys={orderTemplate
            ? data.sources.filter(source => !ORDER_RISK_HOLD_SOURCE_TABS.has(source.tab_name)).map(source => source.id)
            : data.data_source_id === "sop" ? managedPageTabs?.filter(tab => !tab.id.startsWith("tab-")).map(tab => tab.id) : undefined}
          onDeleteColumns={readOnlySource ? undefined : columns => deleteColumn(columns)}
          onDeletePage={() => { setCustomizeOpen(false); setDeletePageError(""); setDeletePageOpen(true); }}
        />}
        {dataSourceDialog}
        <ConfirmDialog
          open={columnsMenuDeleteOpen}
          title={`Delete “${columnsMenuDeleteTargets[0] || "this"}” column?`}
          detail="This permanently removes the column and its cell data. Other visible-column selections will stay unchanged."
          confirmLabel="Delete column"
          cancelLabel="Keep columns"
          busy={deleteColumnBusy}
          busyLabel="Deleting..."
          confirmVariant="solid"
          size="md"
          onConfirm={() => void deleteColumnsFromMenu()}
          onCancel={() => { if (!deleteColumnBusy) { setColumnsMenuDeleteOpen(false); setColumnsMenuDeleteTargets([]); } }}
        />
        {deletePageDialog}
      </div>
    </PageLoadingBoundary>
  );
};
