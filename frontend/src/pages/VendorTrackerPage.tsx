import { ColumnHeaderEmoji } from "../components/table/ColumnMoveGrip";
import { PanelTitle } from "../components/products/PanelTitle";
import { AdjustableColumnsProvider, AdjustableCol, DASHBOARD_DATE_WINDOWS, FilterToolbar, PinnedColumnsDropdown, PinnedTableRow, type FiltersColumnsConfig } from "../components/custom-pages/Filters";
import { PanelColumnControls as PC, type PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import { Children, isValidElement } from "react";
import { NotesBox } from "../components/task_management/popup/TaskPopup";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { loadUserPreference, saveUserPreference } from "../lib/columnPrefs";
import { dashboardPeriodRange } from "../lib/dateRange";
import ProductErrorDetailModal from "../components/products/ProductErrorDetailModal";
import ColorableTable from "../components/table/ColorableTable";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import { PageOverlay } from "../components/ui/PageOverlay";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft, ChevronRight, AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, Database, ExternalLink,
  Eye, EyeOff, FileSpreadsheet, ListChecks, Search, Settings2, SlidersHorizontal, X,
} from "lucide-react";

import { Skeleton, StatCardSkeleton, TableSkeleton } from "../components/ui/Skeleton";
import {
  PRODUCT_TABLE_HEADER_CELL,
  PRODUCT_TABLE_HEADER_PILL,
  ProductTablePagination,
} from "../components/ProductTableChrome";
import VendorHealth from "../components/vendor-tracker/VendorHealth";
import { ViewSwitch } from "../components/task_management/ui";
import { api } from "../lib/api";
import { formatDateShort, formatDateTimeShort } from "../lib/dates";
import { buildVendorRoster, type VendorRosterRow } from "../lib/vendorRoster";
import { getVendorWorkflowStatus, type VendorWorkflowStatus } from "../lib/vendorWorkflowStatus";
import { useGetVendorTrackerQuery, useSyncVendorTrackerMutation } from "../store/merchandisingApi";
import { useProductErrorsSnapshot } from "../hooks/useProductErrorsSnapshot";

type VendorTrackerRow = VendorRosterRow;

interface VendorTrackerData {
  rows: VendorTrackerRow[];
  source: {
    url: string;
    connection: string;
    synced_at: string;
    cache_ttl_seconds: number;
  };
}

interface ListingMetric {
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
}

interface GapSummary {
  vendor: string;
  total: number;
  not_carried: number;
  missing_colors: number;
  out_of_stock: number;
}

interface VendorSource {
  vendor: string;
  tdo_listings: string | number;
  competitor_inventory: number | null;
  source_1: string;
  source_2: string;
  is_tracked: boolean;
}

interface CompetitorRun {
  finished_at?: string | null;
  outcome?: string | null;
}

interface GapItem {
  id: number;
  style_number: string;
  title: string;
  competitor_name: string;
  competitor_url: string;
  source_url: string;
  status: string;
  missing_colors: string[];
}

type WorkflowStatus = VendorWorkflowStatus;

interface WorkflowRow extends VendorTrackerRow {
  listing?: ListingMetric;
  gaps?: GapSummary;
  source?: VendorSource;
  workflow_status: WorkflowStatus;
}

interface WorkflowData {
  listings: Record<string, ListingMetric>;
  gaps: Record<string, GapSummary>;
  sources: Record<string, VendorSource>;
  lastRun: CompetitorRun | null;
}

interface WorkflowErrors {
  listings: boolean;
  gaps: boolean;
  sources: boolean;
}

const HIDDEN_VENDORS_PREF = "vendor_tracker.hidden_vendors";
const VISIBLE_COLUMNS_PREF = "vendor_tracker.workflow_columns.v2";
const LOCAL_CACHE_KEY = "vendor_tracker.local_cache";

type ColumnKey =
  | "vendor"
  | "workflow_status"
  | "competitor_checked"
  | "competitor_inventory"
  | "competitor_gaps"
  | "inventory_checked"
  | "listed"
  | "active_products"
  | "available_inventory";

const VENDOR_COLUMNS: { key: ColumnKey; label: string; alwaysVisible?: boolean }[] = [
  { key: "vendor", label: "Vendor", alwaysVisible: true },
  { key: "workflow_status", label: "Data Status" },
  { key: "competitor_inventory", label: "Competitor Inventory" },
  { key: "competitor_checked", label: "Competitor Checked" },
  { key: "competitor_gaps", label: "Missing From Our Store" },
  { key: "listed", label: "Days Since Last New Listing" },
  { key: "active_products", label: "Active Products" },
  { key: "inventory_checked", label: "Days Since Last Inventory Update" },
  { key: "available_inventory", label: "Available Inventory" },
];
const DEFAULT_VISIBLE_COLUMNS = VENDOR_COLUMNS.map((column) => column.key);

const STATUS_META: Record<WorkflowStatus, { label: string; classes: string }> = {
  checked: {
    label: "Checked",
    classes: "border-emerald-400 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300",
  },
  gaps: {
    label: "Gaps found",
    classes: "border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300",
  },
  not_checked: {
    label: "Not checked",
    classes: "border-slate-300 bg-slate-50 text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3",
  },
  not_configured: {
    label: "Not configured",
    classes: "border-slate-300 bg-slate-50 text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3",
  },
  unavailable: {
    label: "Unavailable",
    classes: "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300",
  },
};

function vendorKey(value: string) {
  return value.trim().toLocaleLowerCase();
}

function hiddenVendorNames(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((name): name is string => typeof name === "string").map(vendorKey).filter(Boolean))] : [];
}

function visibleVendorColumns(value: unknown): ColumnKey[] {
  const saved = Array.isArray(value) ? value.filter((key): key is ColumnKey => DEFAULT_VISIBLE_COLUMNS.includes(key)) : [];
  return saved.length ? [...new Set<ColumnKey>(["vendor", ...saved])] : DEFAULT_VISIBLE_COLUMNS;
}

function formatCount(value: number | null | undefined) {
  return new Intl.NumberFormat().format(Number(value) || 0);
}

function displayDate(value: string | null | undefined) {
  return value ? formatDateShort(value, { month: "short", day: "numeric", year: "2-digit" }) : "Not checked";
}

function displayDateTime(value: string | null | undefined) {
  return value ? formatDateTimeShort(value) : "Not checked";
}

function competitorCheckedValue(row: WorkflowRow, lastRun: CompetitorRun | null, errors: WorkflowErrors) {
  if (errors.sources) return "Unavailable";
  if (!row.source) return "Not configured";
  if (!row.source.is_tracked) return "Not checked";
  return lastRun?.finished_at ? displayDateTime(lastRun.finished_at) : "Checked";
}

function competitorGapValue(row: WorkflowRow, errors: WorkflowErrors) {
  if (errors.sources || errors.gaps) return "Unavailable";
  if (!row.source) return "Not configured";
  return row.source.is_tracked || row.gaps ? formatCount(row.gaps?.total) : "Not checked";
}

function competitorInventoryValue(row: WorkflowRow, errors: WorkflowErrors) {
  if (errors.sources) return "Unavailable";
  if (!row.source) return "Not configured";
  if (!row.source.is_tracked || typeof row.source.competitor_inventory !== "number") return "Not checked";
  return formatCount(row.source.competitor_inventory);
}

function listingCountValue(listing: ListingMetric | undefined, errors: WorkflowErrors, key: "new_in_period" | "inventory_added_in_period") {
  if (errors.listings) return "Unavailable";
  return listing ? formatCount(listing[key]) : "No listing data";
}

function freshnessLabel(days: number | null | undefined, unavailable = false) {
  if (unavailable) return "Unavailable";
  if (days === null || days === undefined) return "No history";
  const age = `${days} day${days === 1 ? "" : "s"} ago`;
  return days >= 7 ? `${age} - Needs update` : age;
}

function FreshnessCell({ days, unavailable = false }: { days: number | null | undefined; unavailable?: boolean }) {
  const classes = unavailable || days === null || days === undefined
    ? "border-slate-300 bg-slate-50 text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3"
    : days <= 3
      ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300"
      : days <= 6
        ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300"
        : "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300";
  return <span className={`inline-flex whitespace-nowrap rounded-md border px-2.5 py-1 text-[10px] font-semibold ${classes}`}>{freshnessLabel(days, unavailable)}</span>;
}

function loadCachedTrackerData(): VendorTrackerData | null {
  try {
    const saved = localStorage.getItem(LOCAL_CACHE_KEY);
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

function SortIcon({ active, direction }: { active: boolean; direction: "asc" | "desc" }) {
  if (!active) return <ArrowUpDown size={12} className="shrink-0 opacity-30 transition-opacity group-hover:opacity-80" />;
  return direction === "asc"
    ? <ArrowUp size={12} className="shrink-0 text-indigo-500" />
    : <ArrowDown size={12} className="shrink-0 text-indigo-500" />;
}

function VendorDataRow({ children, order, styles, pinned = [], ...props }: { children: React.ReactNode; order: ColumnKey[]; styles: Record<string, PanelColumnStyle>; pinned?: string[]; [key: string]: any }) {
  const cells = Children.toArray(children).map((node, index) => ({ node, index, key: isValidElement<any>(node) ? (node.props as any)["data-col"] as ColumnKey : undefined }));
  cells.sort((left, right) => { const rank = (key?: ColumnKey) => key && order.includes(key) ? order.indexOf(key) : 10000; return rank(left.key) - rank(right.key) || left.index - right.index; });
  const keys = cells.filter(cell => cell.key).map(cell => cell.key!);
  return <PinnedTableRow {...props} columnKeys={keys} order={order} pinned={pinned} appearance={Object.fromEntries(keys.map(key => [key, styles[`vendor:${key}`] || {}]))}>{cells.map(cell => cell.node)}</PinnedTableRow>;
}

function SortableHeader({ column, label, sortKey, sortDirection, onSort, appearance }: {
  column: ColumnKey;
  appearance?: PanelColumnStyle;
  label: string;
  sortKey: ColumnKey;
  sortDirection: "asc" | "desc";
  onSort: (column: ColumnKey) => void;
}) {
  const active = sortKey === column;
  return (
    <th key={column} data-col={column} scope="col" aria-sort={active ? (sortDirection === "asc" ? "ascending" : "descending") : "none"} className={PRODUCT_TABLE_HEADER_CELL}>
      <button type="button" onClick={() => onSort(column)} className="group inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 hover:text-dark-text">
        <span style={appearance?.color ? { color: appearance.color } : undefined}>{appearance?.emoji && <span className="mr-1"><ColumnHeaderEmoji emoji={appearance.emoji} /></span>}{appearance?.label || label}</span><SortIcon active={active} direction={sortDirection} />
      </button>
    </th>
  );
}

export default function VendorTrackerPage({
  embedded = false,
  listingMaintenance = false,
  canViewDetails = true,
  canManageVisibility = true,
  canSync = true,
  canEditDetails = false,
  tableUser,
}: {
  embedded?: boolean;
  listingMaintenance?: boolean;
  canViewDetails?: boolean;
  canManageVisibility?: boolean;
  canSync?: boolean;
  canEditDetails?: boolean;
  tableUser?: unknown;
}) {
  const [savedReportingDays, setReportingDays] = useUserPreferenceState<number>("vendorTracker.reportingDays", 7);
  const [reportingRange, setReportingRange] = useState<{ start: string; end: string }>();
  const reportingWindows: readonly number[] = savedReportingDays === 14 ? [7, 14, 30, 60, 90] : DASHBOARD_DATE_WINDOWS;
  const reportingDays = reportingWindows.includes(savedReportingDays) ? savedReportingDays : 7;
  const calendarRange = reportingRange ?? dashboardPeriodRange(`${reportingDays}d`);
  const reportingLabel = reportingRange ? "selected range" : `${reportingDays}d`;
  const columnUser = useMemo(() => { if (tableUser) return tableUser; try { return JSON.parse(localStorage.getItem("tdo_user") || "null"); } catch { return null; } }, [tableUser]);
  const [vendorColumnOrder, setVendorColumnOrder] = useUserPreferenceState<ColumnKey[]>("vendorTracker.columnOrder", DEFAULT_VISIBLE_COLUMNS);
  const [vendorPins, setVendorPins] = useUserPreferenceState<string[]>("vendorTracker.pinnedColumns", []);
  const [vendorColumnStyles, setVendorColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("vendorTracker.columnStyles", {});
  const updateVendorColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setVendorColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  const orderedVendorColumns = [...new Set(["vendor" as ColumnKey, ...vendorColumnOrder.filter(key => key !== "vendor"), ...DEFAULT_VISIBLE_COLUMNS])].map(key => VENDOR_COLUMNS.find(column => column.key === key)!).filter(Boolean);
  const query = useGetVendorTrackerQuery(undefined, { skip: listingMaintenance });
  const trackerSnapshot = useProductErrorsSnapshot(listingMaintenance, useCallback((fresh: boolean) => api.productErrorsVendorTracker<VendorTrackerData>(fresh), []));
  const metricsSnapshot = useProductErrorsSnapshot(listingMaintenance, useCallback(async (fresh: boolean) => {
    const result = await api.productErrorsVendorSync<{ vendors: ListingMetric[]; date_range?: { start: string; end: string } }>(reportingDays, fresh, reportingRange);
    const returnedRange = result.data?.date_range;
    if (reportingRange && result.data && (returnedRange?.start !== reportingRange.start || returnedRange?.end !== reportingRange.end)) {
      throw new Error("Vendor metrics for the selected dates are unavailable.");
    }
    return result;
  }, [reportingDays, reportingRange]));
  const [syncTracker, syncState] = useSyncVendorTrackerMutation();
  const [manualSyncing, setManualSyncing] = useState(false);
  const [syncedData, setSyncedData] = useState<VendorTrackerData | null>(() => loadCachedTrackerData());
  const data = (syncedData ?? query.data) as VendorTrackerData | undefined;
  const [workflowState, setWorkflow] = useState<WorkflowData>({ listings: {}, gaps: {}, sources: {}, lastRun: null });
  const workflow = useMemo(() => listingMaintenance && metricsSnapshot.data
    ? { ...workflowState, listings: Object.fromEntries(metricsSnapshot.data.vendors.map(row => [vendorKey(row.vendor), row])) }
    : workflowState, [listingMaintenance, metricsSnapshot.data, workflowState]);
  const [workflowLoading, setWorkflowLoading] = useState(true);
  const [workflowErrorsState, setWorkflowErrors] = useState<WorkflowErrors>({ listings: false, gaps: false, sources: false });
  const workflowErrors = listingMaintenance ? { ...workflowErrorsState, listings: !metricsSnapshot.loading && !metricsSnapshot.data } : workflowErrorsState;
  const [ready, setReady] = useState({ gaps: false, sources: false });
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const workflowFlight = useRef<Promise<void> | null>(null);
  const activeRef = useRef(true);
  useEffect(() => { activeRef.current = true; return () => { activeRef.current = false; }; }, []);
  const [backgroundError, setBackgroundError] = useState(false);
  const workflowPartial = Object.values(workflowErrors).some(Boolean);

  useEffect(() => {
    const response = listingMaintenance ? trackerSnapshot.data : query.data;
    if (!response) return;
    setSyncedData(response as VendorTrackerData);
    try {
      localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(response));
    } catch {
      // The live response is still usable when storage is unavailable.
    }
  }, [query.data, trackerSnapshot.data, listingMaintenance]);

  const loadWorkflowData = useCallback(async () => {
    if (listingMaintenance) {
      if (workflowFlight.current) return workflowFlight.current;
      setWorkflowLoading(true);
      setBackgroundError(false);
      const failed = (key: "gaps" | "sources") => {
        if (!activeRef.current) return;
        setWorkflowErrors(previous => ({ ...previous, [key]: !readyRef.current[key] }));
        setBackgroundError(true);
      };
      const job = Promise.allSettled([
        api.missingItems.vendors().then(result => {
          if (!activeRef.current) return;
          setWorkflow(previous => ({ ...previous, gaps: Object.fromEntries((result.vendors || []).map((row: GapSummary) => [vendorKey(row.vendor), row])) }));
          readyRef.current = { ...readyRef.current, gaps: true };
          setReady(readyRef.current);
          setWorkflowErrors(previous => ({ ...previous, gaps: false }));
        }).catch(() => failed("gaps")),
        api.missingItems.sources().then(result => {
          if (!activeRef.current) return;
          setWorkflow(previous => ({ ...previous, sources: Object.fromEntries((result.sources || []).map((row: VendorSource) => [vendorKey(row.vendor), row])), lastRun: result.last_run || null }));
          readyRef.current = { ...readyRef.current, sources: true };
          setReady(readyRef.current);
          setWorkflowErrors(previous => ({ ...previous, sources: false }));
        }).catch(() => failed("sources")),
      ]).then(() => { if (activeRef.current) setWorkflowLoading(false); }).finally(() => { workflowFlight.current = null; });
      workflowFlight.current = job;
      return job;
    }
    setWorkflowLoading(true);
    const [listingResult, gapsResult, sourcesResult] = await Promise.allSettled([
      api.getVendorSync(reportingDays),
      api.missingItems.vendors(),
      api.missingItems.sources(),
    ]);
    setWorkflow((current) => ({
      listings: listingResult.status === "fulfilled"
        ? Object.fromEntries((listingResult.value.vendors || []).map((row: ListingMetric) => [vendorKey(row.vendor), row]))
        : current.listings,
      gaps: gapsResult.status === "fulfilled"
        ? Object.fromEntries((gapsResult.value.vendors || []).map((row: GapSummary) => [vendorKey(row.vendor), row]))
        : current.gaps,
      sources: sourcesResult.status === "fulfilled"
        ? Object.fromEntries((sourcesResult.value.sources || []).map((row: VendorSource) => [vendorKey(row.vendor), row]))
        : current.sources,
      lastRun: sourcesResult.status === "fulfilled" ? sourcesResult.value.last_run || null : current.lastRun,
    }));
    setWorkflowErrors({
      listings: listingResult.status === "rejected",
      gaps: gapsResult.status === "rejected",
      sources: sourcesResult.status === "rejected",
    });
    setWorkflowLoading(false);
  }, [listingMaintenance, reportingDays]);

  useEffect(() => {
    void loadWorkflowData();
    if (listingMaintenance) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadWorkflowData();
    }, 60_000);
    const refreshWhenVisible = () => {
      if (!document.hidden) void loadWorkflowData();
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [listingMaintenance, loadWorkflowData]);

  const [portalEl, setPortalEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!embedded) return;
    const updateEl = () => {
      const el = document.getElementById("vendor-tracker-actions-slot");
      if (el) setPortalEl(el);
    };
    updateEl();
    const timer = window.setTimeout(updateEl, 50);
    return () => window.clearTimeout(timer);
  }, [embedded]);

  const [tab, setTab] = useState<"overview" | "connections">("overview");
  // Product Errors opens on the audit-style view (the Audit Template's health layout); the classic table stays one click away.
  const [view, setView] = useState<"health" | "classic">("health");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<WorkflowStatus | "all">("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [sortKey, setSortKey] = useState<ColumnKey>("vendor");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [selected, setSelected] = useState<WorkflowRow | null>(null);
  const [vendorModalTab, setVendorModalTab] = useState("summary");
  const [hiddenVendors, setHiddenVendors] = useState<string[]>(() => hiddenVendorNames(loadUserPreference(HIDDEN_VENDORS_PREF, [])));
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [preferencesFailed, setPreferencesFailed] = useState(false);
  const [preferenceStatus, setPreferenceStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [visibilityOpen, setVisibilityOpen] = useState(false);
  const [visibilitySearch, setVisibilitySearch] = useState("");
  const [visibleColumns, setVisibleColumns] = useState<ColumnKey[]>(() => visibleVendorColumns(loadUserPreference(VISIBLE_COLUMNS_PREF, DEFAULT_VISIBLE_COLUMNS)));
  const [columnsOpen, setColumnsOpen] = useState(false);

  useEffect(() => {
    if (!canViewDetails) setSelected(null);
    if (!canManageVisibility) setVisibilityOpen(false);
  }, [canViewDetails, canManageVisibility]);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      api.getPreference<string[]>(HIDDEN_VENDORS_PREF).then(response => {
        if (active && Array.isArray(response.value)) setHiddenVendors(hiddenVendorNames(response.value));
      }),
      api.getPreference<ColumnKey[]>(VISIBLE_COLUMNS_PREF).then(response => {
        if (active && Array.isArray(response.value)) setVisibleColumns(visibleVendorColumns(response.value));
      }),
    ]).then(results => {
      if (!active) return;
      const failed = results.some(result => result.status === "rejected");
      setPreferencesFailed(failed);
      if (failed) setPreferenceStatus("error");
      setPreferencesLoaded(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!preferencesLoaded) return;
    saveUserPreference(HIDDEN_VENDORS_PREF, hiddenVendors);
    saveUserPreference(VISIBLE_COLUMNS_PREF, visibleColumns);
    if (preferencesFailed) return;
    setPreferenceStatus("saving");
    const timer = window.setTimeout(() => {
      Promise.all([
        ...(canManageVisibility ? [api.setPreference(HIDDEN_VENDORS_PREF, hiddenVendors)] : []),
        api.setPreference(VISIBLE_COLUMNS_PREF, visibleColumns),
      ]).then(() => setPreferenceStatus("saved")).catch(() => setPreferenceStatus("error"));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [hiddenVendors, visibleColumns, preferencesLoaded, preferencesFailed, canManageVisibility]);

  useEffect(() => {
    if (!selected) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setSelected(null); };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [selected]);

  const toggleColumn = (column: ColumnKey) => {
    if (column === "vendor") return;
    setVisibleColumns((current) => current.includes(column)
      ? current.filter((key) => key !== column)
      : DEFAULT_VISIBLE_COLUMNS.filter((key) => key === "vendor" || current.includes(key) || key === column));
  };

  const sheetRows = data?.rows;
  const metricsPending = listingMaintenance && metricsSnapshot.loading;
  const gapsPending = listingMaintenance && !ready.gaps && !workflowErrors.gaps;
  const sourcesPending = listingMaintenance && !ready.sources && !workflowErrors.sources;
  const detailsPending = metricsPending || gapsPending || sourcesPending;
  const showWorkflowSkeleton = !preferencesLoaded || (listingMaintenance ? !data && !ready.gaps && !ready.sources && !metricsSnapshot.data && (workflowLoading || metricsSnapshot.loading || trackerSnapshot.loading) : workflowLoading);
  const rows = useMemo(
    () => buildVendorRoster(
      sheetRows ?? [], workflow.listings, workflow.sources, workflow.gaps,
      listingMaintenance ? Boolean(metricsSnapshot.data) : !workflowLoading && !workflowErrors.listings,
    ),
    [sheetRows, workflow, workflowLoading, workflowErrors.listings, listingMaintenance, metricsSnapshot.data],
  );
  const hiddenSet = useMemo(() => new Set(hiddenVendors), [hiddenVendors]);
  const workflowRows = useMemo<WorkflowRow[]>(() => rows
    .filter((row) => !hiddenSet.has(vendorKey(row.vendor)))
    .map((row) => {
      const key = vendorKey(row.vendor);
      const gaps = workflow.gaps[key];
      const source = workflow.sources[key];
      return {
        ...row,
        gaps,
        source,
        listing: workflow.listings[key],
        workflow_status: getVendorWorkflowStatus({
          sourceConfigured: Boolean(source),
          tracked: Boolean(source?.is_tracked),
          gapCount: gaps?.total || 0,
          unavailable: workflowErrors.sources || workflowErrors.gaps,
        }),
      };
    }), [rows, hiddenSet, workflow, workflowErrors]);

  const hiddenCount = rows.length - workflowRows.length;
  const allVendorsHidden = preferencesLoaded && rows.length > 0 && workflowRows.length === 0;

  const summary = useMemo(() => ({
    total: workflowRows.length,
    checked: workflowRows.filter((row) => row.workflow_status === "checked" || row.workflow_status === "gaps").length,
    gaps: workflowRows.reduce((sum, row) => sum + (row.gaps?.total || 0), 0),
    inventoryAdded: workflowRows.reduce((sum, row) => sum + (row.listing?.inventory_added_in_period || 0), 0),
    listed: workflowRows.reduce((sum, row) => sum + (row.listing?.new_in_period || 0), 0),
    activeProducts: workflowRows.reduce((sum, row) => sum + row.active_products, 0),
    inventory: workflowRows.reduce((sum, row) => sum + row.available_inventory, 0),
  }), [workflowRows]);

  const filteredRows = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return workflowRows
      .filter((row) => statusFilter === "all" || row.workflow_status === statusFilter)
      .filter((row) => !term || row.vendor.toLocaleLowerCase().includes(term))
      .sort((left, right) => {
        let result = 0;
        switch (sortKey) {
          case "vendor": result = left.vendor.localeCompare(right.vendor, undefined, { numeric: true }); break;
          case "workflow_status": {
            const order: Record<WorkflowStatus, number> = { gaps: 1, unavailable: 2, not_checked: 3, not_configured: 4, checked: 5 };
            result = order[left.workflow_status] - order[right.workflow_status];
            break;
          }
          case "competitor_checked": result = Number(Boolean(left.source?.is_tracked)) - Number(Boolean(right.source?.is_tracked)); break;
          case "competitor_inventory": result = (left.source?.competitor_inventory ?? -1) - (right.source?.competitor_inventory ?? -1); break;
          case "competitor_gaps": result = (left.gaps?.total || 0) - (right.gaps?.total || 0); break;
          case "inventory_checked": result = (left.listing?.days_since_inventory_update ?? Number.MAX_SAFE_INTEGER) - (right.listing?.days_since_inventory_update ?? Number.MAX_SAFE_INTEGER); break;
          case "listed": result = (left.listing?.days_since_listing ?? Number.MAX_SAFE_INTEGER) - (right.listing?.days_since_listing ?? Number.MAX_SAFE_INTEGER); break;
          case "active_products": result = left.active_products - right.active_products; break;
          case "available_inventory": result = left.available_inventory - right.available_inventory; break;
        }
        return sortDirection === "asc" ? result : -result;
      });
  }, [workflowRows, search, statusFilter, sortKey, sortDirection]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const pagedRows = useMemo(() => filteredRows.slice((page - 1) * pageSize, page * pageSize), [filteredRows, page, pageSize]);
  useEffect(() => { setPage(1); }, [search, statusFilter, sortKey, sortDirection, pageSize]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const selectedVendorIndex = selected ? filteredRows.findIndex(row => row.vendor === selected.vendor) : -1;
  const navigateVendor = (direction: -1 | 1) => {
    const nextIndex = selectedVendorIndex + direction;
    if (selectedVendorIndex < 0 || nextIndex < 0 || nextIndex >= filteredRows.length) return;
    setPage(Math.floor(nextIndex / pageSize) + 1);
    setSelected(filteredRows[nextIndex]);
  };
  const visibilityRows = useMemo(() => {
    const term = visibilitySearch.trim().toLocaleLowerCase();
    return rows.filter((row) => !term || row.vendor.toLocaleLowerCase().includes(term));
  }, [rows, visibilitySearch]);
  const visibilityHiddenCount = visibilityRows.filter(row => hiddenSet.has(vendorKey(row.vendor))).length;

  const toggleSort = (key: ColumnKey) => {
    if (sortKey === key) setSortDirection((current) => current === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDirection("asc"); }
  };

  const setVendorVisible = (vendor: string, visible: boolean) => {
    if (!canManageVisibility) return;
    const key = vendorKey(vendor);
    setHiddenVendors((current) => visible
      ? current.filter((name) => name !== key)
      : current.includes(key) ? current : [...current, key]);
    if (!visible && selected?.vendor === vendor) setSelected(null);
  };

  const [tableCard, setTableCard] = useState<HTMLDivElement | null>(null);
  const [tableHeight, setTableHeight] = useState<number>();
  useEffect(() => {
    if (!tableCard) return;
    const measure = () => setTableHeight(Math.max(160, window.innerHeight - tableCard.getBoundingClientRect().top - 40));
    measure();
    window.addEventListener("resize", measure);
    const observer = new ResizeObserver(measure);
    if (tableCard.parentElement) observer.observe(tableCard.parentElement);
    return () => { window.removeEventListener("resize", measure); observer.disconnect(); };
  }, [tableCard]);

  const handleRefresh = async () => {
    if (!canSync || manualSyncing) return;
    setManualSyncing(true);
    try {
    if (listingMaintenance) {
      try {
        setSyncedData(await syncTracker().unwrap() as VendorTrackerData);
      } catch {
        setBackgroundError(true);
      } finally {
        await Promise.all([trackerSnapshot.refresh(true), metricsSnapshot.refresh(true), loadWorkflowData()]);
      }
      return;
    }
    const [trackerResult] = await Promise.allSettled([syncTracker().unwrap(), loadWorkflowData()]);
    if (trackerResult.status === "fulfilled") setSyncedData(trackerResult.value as VendorTrackerData);
    } finally { setManualSyncing(false); }
  };

  const error = query.error || syncState.error || (listingMaintenance && !data ? trackerSnapshot.error : "");
  const errorMessage = error && typeof error === "object" && "data" in error
    ? String((error as { data?: { detail?: string } }).data?.detail || "Vendor data could not be loaded.")
    : "Vendor data could not be loaded.";

  if (!listingMaintenance && !data && (query.isLoading || !preferencesLoaded)) {
    return (
      <PageLoadingBoundary skeletonKey="vendor_tracker" name="Vendor overview" loading error={!!query.error} scope={embedded ? "local" : "page"} tab={tab}>
        <div className={embedded ? "space-y-4" : "mx-auto max-w-[1600px] space-y-5 p-4 md:p-6"}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><StatCardSkeleton /><StatCardSkeleton /><StatCardSkeleton /><StatCardSkeleton /></div>
          <TableSkeleton rows={8} cols={7} />
        </div>
      </PageLoadingBoundary>
    );
  }

  const refreshing = manualSyncing;
  const vendorLabel = (key: ColumnKey) => vendorColumnStyles[`vendor:${key}`]?.label || VENDOR_COLUMNS.find(column => column.key === key)?.label || key;
  const vendorKeyForLabel = (label: string) => VENDOR_COLUMNS.find(column => vendorLabel(column.key) === label)?.key;
  const vendorColumnsConfig: FiltersColumnsConfig = {
    disabled: !preferencesLoaded,
    columns: orderedVendorColumns.map(column => vendorLabel(column.key)),
    visibleColumns: visibleColumns.map(vendorLabel), lockedColumns: [vendorLabel("vendor")],
    onToggleColumn: label => { const key = vendorKeyForLabel(label); if (key) toggleColumn(key); },
    onShowAll: () => setVisibleColumns(DEFAULT_VISIBLE_COLUMNS),
    onReset: () => { setVisibleColumns(DEFAULT_VISIBLE_COLUMNS); setVendorColumnOrder(DEFAULT_VISIBLE_COLUMNS); setVendorPins([]); },
    onReorder: (source, target) => { const from = vendorKeyForLabel(source), to = vendorKeyForLabel(target); if (!from || !to || from === "vendor" || to === "vendor" || vendorPins.includes(from) || vendorPins.includes(to)) return; const order = orderedVendorColumns.map(column => column.key); const targetIndex = order.indexOf(to); order.splice(order.indexOf(from), 1); order.splice(targetIndex, 0, from); setVendorColumnOrder(order); },
    columnOverrides: Object.fromEntries(orderedVendorColumns.map(column => [vendorLabel(column.key), vendorColumnStyles[`vendor:${column.key}`] || {}])),
    onUpdateOverride: (label, patch) => { const key = vendorKeyForLabel(label); if (key) updateVendorColumnStyle(`vendor:${key}`, { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }); },
    onDeleteColumn: label => { const key = vendorKeyForLabel(label); if (key && key !== "vendor") setVisibleColumns(previous => previous.filter(item => item !== key)); },
  };
  const actionsMarkup = (
    <FilterToolbar updatedAt={data?.source?.synced_at}
      pinned={<PinnedColumnsDropdown tabs={[{ value: "overview", label: "Overview" }]} selectedTab="overview" columns={orderedVendorColumns.filter(column => visibleColumns.includes(column.key))} pinned={vendorPins} onTabChange={() => {}} onToggle={key => setVendorPins(previous => previous.includes(key) ? previous.filter(item => item !== key) : previous.length < 2 ? [...previous, key] : previous)} onClear={() => setVendorPins([])} />}
      columns={<PC.MasterToolbar native={vendorColumnsConfig} onRenameNative={canEditDetails ? (label, next) => { const key = vendorKeyForLabel(label); if (key) updateVendorColumnStyle(`vendor:${key}`, { label: next }); } : undefined} />}
      period={{ value: reportingRange ? null : reportingDays, options: reportingWindows, onChange: days => { setReportingRange(undefined); setReportingDays(days); }, label: "Vendor reporting period" }}
      dateRange={listingMaintenance ? {
        startDate: calendarRange.start, endDate: calendarRange.end, presetsInCalendar: true,
        ariaLabel: "Vendor reporting date range",
        onChange: (start, end) => setReportingRange(start && end ? { start, end } : undefined),
      } : undefined}
      csvExport={{ tableIds: ["VendorTrackerPage-1"], filename: "vendor-overview-current-page.csv" }}
      actions={<button type="button" onClick={() => canManageVisibility && setVisibilityOpen(true)} disabled={!canManageVisibility || !preferencesLoaded} className="btn-secondary inline-flex h-8 min-w-[92px] items-center justify-center gap-1.5 whitespace-nowrap px-2.5 text-[11px]">
        <Settings2 size={12} /> Vendors
        {preferencesLoaded && hiddenCount > 0 && <span className="rounded-full bg-dark-bg3 px-1.5 py-0.5 text-[9px] text-dark-text3">{hiddenCount} hidden</span>}
      </button>}
      refresh={{ onRefresh: handleRefresh, refreshing, disabled: !canSync, label: "Sync sheet", busyLabel: "Syncing..." }}
    />
  );

  const statCards = [
    { label: "Competitors checked", value: sourcesPending || gapsPending ? "Loading…" : workflowErrors.sources ? "Unavailable" : `${summary.checked}/${summary.total}`, hint: `Last check ${workflowErrors.sources ? "unavailable" : displayDateTime(workflow.lastRun?.finished_at)}` },
    { label: "Gaps to review", value: gapsPending ? "Loading…" : workflowErrors.gaps ? "Unavailable" : formatCount(summary.gaps), hint: "Missing styles or colour variants" },
    { label: `Inventory added (${reportingLabel})`, value: metricsPending ? "Loading…" : workflowErrors.listings ? "Unavailable" : formatCount(summary.inventoryAdded), hint: metricsPending ? "Loading Shopify metrics" : `${formatCount(summary.inventory)} units available now` },
    { label: `Listed (${reportingLabel})`, value: metricsPending ? "Loading…" : workflowErrors.listings ? "Unavailable" : formatCount(summary.listed), hint: metricsPending ? "Loading Shopify metrics" : `${formatCount(summary.activeProducts)} active products` },
  ];

  const healthOn = listingMaintenance && tab === "overview" && view === "health" && preferencesLoaded;
  const viewSwitch = null;
  return (
    <PC.Provider panelKey="product_errors.vendor_tracker" user={columnUser} columnStyles={vendorColumnStyles} onColumnStyleChange={updateVendorColumnStyle}>
    <PageLoadingBoundary skeletonKey="vendor_tracker" name="Vendor overview" loading={false} error={!!query.error && !data} scope={embedded ? "local" : "page"} tab={tab}>
      <div className={embedded ? "space-y-3" : "mx-auto max-w-[1600px] space-y-5 p-4 md:p-6"}>
        {listingMaintenance && !healthOn && <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-dark-text3">
          <span>Vendor sheet: {displayDateTime(data?.source?.synced_at)}</span>
          <span>Shopify metrics: {displayDateTime(metricsSnapshot.snapshot?.updated_at)}</span>
          {manualSyncing && <span>Syncing saved snapshots…</span>}
          {!trackerSnapshot.loading && !trackerSnapshot.data && !data && <span>No saved vendor data. Click Sync sheet to load it.</span>}
          {(trackerSnapshot.error || metricsSnapshot.error || backgroundError) && <span className="text-amber-600 dark:text-amber-400">Some updates failed. Last successful values are retained.</span>}
        </div>}
        {embedded && portalEl && !healthOn && createPortal(actionsMarkup, portalEl)}
        {!embedded && <div className="flex flex-wrap items-start justify-between gap-4"><div><PanelTitle className="text-xl font-bold text-dark-text">Listing and competitor overview</PanelTitle><p className="mt-1 text-sm text-dark-text3">See when data was checked, what is missing, and what was listed.</p></div>{actionsMarkup}</div>}

        {error && <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-200"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><div><div className="font-semibold">Vendor source failed</div><div className="mt-0.5 opacity-80">{errorMessage}</div></div></div>}
        {workflowPartial && <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">Some competitor or listing metrics could not be loaded. Those values are marked unavailable.</div>}
        {preferencesFailed && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">Saved visibility settings could not be loaded. Changes stay in this browser; reload to retry.</p>}

        {!embedded && <div className="flex gap-1 border-b border-dark-border">{(["overview", "connections"] as const).map((item) => <button key={item} type="button" onClick={() => setTab(item)} className={`rounded-t-lg border-x border-t px-4 py-2 text-xs font-semibold capitalize ${tab === item ? "-mb-px border-dark-border bg-dark-bg2 text-dark-text" : "border-transparent text-dark-text3 hover:text-dark-text2"}`}>{item}</button>)}</div>}

        {healthOn ? (
          <VendorHealth rows={workflowRows} onOpen={setSelected} fetchedAt={data?.source?.synced_at ?? null} refreshing={refreshing}
            onRefresh={() => void handleRefresh()} headerActions={viewSwitch} />
        ) : tab === "overview" ? (
          <>
            {listingMaintenance && <div className="flex justify-end">{viewSwitch}</div>}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {workflowLoading || !preferencesLoaded
                ? Array.from({ length: 4 }, (_, index) => <StatCardSkeleton key={index} />)
                : statCards.map((card) => <div key={card.label} className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-3 shadow-sm"><div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">{card.label}</div><div className="mt-1 text-xl font-bold tabular-nums text-dark-text">{card.value}</div><div className="mt-0.5 truncate text-[10px] text-dark-text3" title={card.hint}>{card.hint}</div></div>)}
            </div>

            <div className="tdo-query-controls flex flex-wrap items-center justify-start gap-2">
              <div className="relative w-full max-w-sm">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
                <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search vendor..." className="input-field h-9 w-full pl-9 pr-9 text-xs" />
                {search && <button type="button" onClick={() => setSearch("")} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 text-dark-text3 hover:text-dark-text"><X size={13} /></button>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <CustomDropdown appearance="input" value={statusFilter} onChange={value => setStatusFilter(value as WorkflowStatus | "all")} ariaLabel="Filter data status" options={[{ value: "all", label: "All data statuses" }, { value: "gaps", label: "Gaps found" }, { value: "checked", label: "Checked, no gaps" }, { value: "not_checked", label: "Not checked" }, { value: "not_configured", label: "Not configured" }, { value: "unavailable", label: "Unavailable" }]} portal matchTriggerWidth className="min-w-[170px]" />
                {(search || statusFilter !== "all") && <button type="button" onClick={() => { setSearch(""); setStatusFilter("all"); }} className="btn-secondary h-9">Reset</button>}

              </div>
            </div>

            <div ref={setTableCard} style={{ height: tableHeight, maxHeight: tableHeight }} className="card flex min-h-0 flex-col overflow-hidden p-0 mb-1">
              <div className="flex items-center justify-between gap-3 border-b border-dark-border px-4 py-3 text-[10px] text-dark-text3"><span>{!preferencesLoaded ? "Loading vendor visibility…" : `${filteredRows.length} of ${rows.length} vendors shown${hiddenCount ? ` - ${hiddenCount} hidden` : ""}`}</span><span>Click a row for competitor links and details</span></div>
              {allVendorsHidden && <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-dark-border px-4 py-3 text-xs text-dark-text3">All vendors are hidden by your visibility settings.{canManageVisibility && <button type="button" className="font-semibold text-indigo-600 hover:underline dark:text-indigo-300" onClick={() => setHiddenVendors([])}>Show all vendors</button>}</div>}
              <div className="min-h-0 flex-1 overflow-auto">
                <AdjustableColumnsProvider scope="vendorTracker" columns={orderedVendorColumns} order={orderedVendorColumns.map(column => column.key)} onOrderChange={keys => setVendorColumnOrder(keys as ColumnKey[])} locked={["vendor", ...vendorPins]}>
                <ColorableTable id="VendorTrackerPage-1" className="product-table-view"><table className="w-max min-w-full table-fixed border-separate border-spacing-0 text-xs" style={{ minWidth: Math.max(1100, visibleColumns.length * 165 + 54) }}>
                  <colgroup>{[...vendorPins.filter(key => visibleColumns.includes(key as ColumnKey)), ...orderedVendorColumns.filter(column => visibleColumns.includes(column.key) && !vendorPins.includes(column.key)).map(column => column.key)].map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={180} />)}</colgroup>
                  <thead className="sticky top-0 z-30 bg-dark-bg2"><PinnedTableRow columnKeys={orderedVendorColumns.filter(column => visibleColumns.includes(column.key)).map(column => column.key)} order={orderedVendorColumns.map(column => column.key)} pinned={vendorPins}>{orderedVendorColumns.filter((column) => visibleColumns.includes(column.key)).map((column) => SortableHeader({ appearance: vendorColumnStyles[`vendor:${column.key}`], column: column.key, label: column.label, sortKey, sortDirection, onSort: toggleSort }))}<PC.Headers /><th scope="col" className={`${PRODUCT_TABLE_HEADER_CELL} w-24`}><span className={PRODUCT_TABLE_HEADER_PILL}>Actions</span></th></PinnedTableRow></thead>
                  <tbody className="divide-y divide-dark-border/50">
                    {showWorkflowSkeleton ? Array.from({ length: 8 }, (_, rowIndex) => <tr key={rowIndex} className="h-[56px]">
                      {Array.from({ length: visibleColumns.length + 1 }, (_, cellIndex) => <td key={cellIndex} className="px-2 py-2"><Skeleton className="h-3 w-full max-w-28" /></td>)}
                    </tr>) : pagedRows.map((row) => <VendorDataRow pinned={vendorPins} order={orderedVendorColumns.map(column => column.key)} styles={vendorColumnStyles} key={row.vendor} onClick={() => canViewDetails && !detailsPending && setSelected(row)} className="h-[56px] cursor-pointer text-dark-text2 transition-colors hover:bg-indigo-50/70 dark:hover:bg-dark-bg3/70">
                      {visibleColumns.includes("vendor") && <td data-col="vendor" className="px-2 py-2 text-center font-semibold text-dark-text">{row.vendor}</td>}
                      {visibleColumns.includes("workflow_status") && <td data-col="workflow_status" className="px-2 py-2 text-center">{sourcesPending || gapsPending ? "Loading…" : <span className={`inline-flex whitespace-nowrap rounded-md border px-2.5 py-1 text-[10px] font-semibold ${STATUS_META[row.workflow_status].classes}`}>{STATUS_META[row.workflow_status].label}</span>}</td>}
                      {visibleColumns.includes("competitor_inventory") && <td data-col="competitor_inventory" className="px-2 py-2 text-center font-semibold tabular-nums">{sourcesPending ? "Loading…" : competitorInventoryValue(row, workflowErrors)}</td>}
                      {visibleColumns.includes("competitor_checked") && <td data-col="competitor_checked" className="whitespace-nowrap px-2 py-2 text-center text-dark-text3">{sourcesPending ? "Loading…" : competitorCheckedValue(row, workflow.lastRun, workflowErrors)}</td>}
                      {visibleColumns.includes("competitor_gaps") && <td data-col="competitor_gaps" className="px-2 py-2 text-center"><span className={row.gaps?.total ? "font-bold text-amber-700 dark:text-amber-300" : "text-dark-text3"}>{gapsPending || sourcesPending ? "Loading…" : competitorGapValue(row, workflowErrors)}</span></td>}
                      {visibleColumns.includes("listed") && <td data-col="listed" className="px-2 py-2 text-center">{metricsPending ? "Loading…" : <FreshnessCell days={row.listing?.days_since_listing} unavailable={workflowErrors.listings} />}</td>}
                      {visibleColumns.includes("active_products") && <td data-col="active_products" className="px-2 py-2 text-center tabular-nums">{metricsPending ? "Loading…" : formatCount(row.active_products)}</td>}
                      {visibleColumns.includes("inventory_checked") && <td data-col="inventory_checked" className="px-2 py-2 text-center">{metricsPending ? "Loading…" : <FreshnessCell days={row.listing?.days_since_inventory_update} unavailable={workflowErrors.listings} />}</td>}
                      {visibleColumns.includes("available_inventory") && <td data-col="available_inventory" className={`px-2 py-2 text-center font-semibold tabular-nums ${row.available_inventory < 0 ? "text-rose-500" : ""}`}>{metricsPending ? "Loading…" : formatCount(row.available_inventory)}</td>}
                      <PC.Cells rowId={row.vendor} />
                      <td className="px-2 py-2"><button type="button" disabled={!canManageVisibility} title={`Hide ${row.vendor} from this table. Restore it from Vendors.`} aria-label={`Hide ${row.vendor} from this table`} onClick={(event) => { event.stopPropagation(); setVendorVisible(row.vendor, false); }} className="rounded-md p-1.5 text-dark-text3 hover:bg-dark-bg hover:text-dark-text"><EyeOff size={13} /></button></td>
                    </VendorDataRow>)}
                    {!showWorkflowSkeleton && !allVendorsHidden && filteredRows.length === 0 && <tr><td colSpan={visibleColumns.length + 1} className="px-4 py-12 text-center text-dark-text3">{listingMaintenance && detailsPending ? "Loading vendor data…" : "No vendors match the current search and filter."}</td><PC.Spacer /></tr>}
                  </tbody>
                </table></ColorableTable>
                </AdjustableColumnsProvider>
              </div>
              <ProductTablePagination page={page} totalPages={totalPages} pageSize={pageSize} totalCount={filteredRows.length} noun="vendors" pageSizeOptions={[25, 50, 100]} onPageChange={setPage} onPageSizeChange={setPageSize} />
            </div>
          </>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            <ConnectionCard icon={FileSpreadsheet} color="emerald" title="Vendor tracker sheet" subtitle="Notes and vendor roster" status={data ? "Connected" : "Unavailable"}><p>Provides saved notes and additional vendor names. Shopify overrides its product and inventory metrics.</p><a href={data?.source?.url} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-1 font-semibold text-emerald-600 hover:underline">Open source sheet <ExternalLink size={11} /></a></ConnectionCard>
            <ConnectionCard icon={Database} color="indigo" title="Shopify catalog data" subtitle="Four live vendor metrics" status={workflowLoading ? "Loading" : workflowErrors.listings ? "Unavailable" : "Connected"}><p>Provides listing age, active products, meaningful inventory-update age, and available inventory. Webhooks update the local Shopify projection automatically.</p></ConnectionCard>
            <ConnectionCard icon={Eye} color="sky" title="Competitor tracker" subtitle="Verified sources and gaps" status={workflowLoading ? "Loading" : workflowErrors.sources || workflowErrors.gaps ? "Unavailable" : workflow.lastRun?.outcome || "Connected"}><p>Provides competitor source links, last successful check, missing styles, and missing colour variants.</p></ConnectionCard>
          </div>
        )}

        {visibilityOpen && canManageVisibility && <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-4" onMouseDown={() => setVisibilityOpen(false)}><div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onMouseDown={(event) => event.stopPropagation()}><div className="flex items-start justify-between border-b border-dark-border p-4"><div><h2 className="text-sm font-semibold text-dark-text">Choose visible vendors</h2><p className="mt-1 text-[11px] text-dark-text3">Changes save automatically to your account.</p></div><button type="button" onClick={() => setVisibilityOpen(false)} className="rounded-lg p-1.5 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"><X size={16} /></button></div><div className="border-b border-dark-border p-3"><div className="relative"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input value={visibilitySearch} onChange={(event) => setVisibilitySearch(event.target.value)} placeholder="Find vendor..." className="w-full rounded-lg border border-dark-border bg-dark-bg py-2 pl-8 pr-3 text-xs text-dark-text outline-none focus:border-indigo-500/50" /></div>{visibilityRows.length > 0 && <div className="mt-2 flex items-center justify-between text-[10px] text-dark-text3"><span>{visibilityRows.length - visibilityHiddenCount} shown - {visibilityHiddenCount} hidden</span>{visibilityHiddenCount > 0 && <button type="button" onClick={() => setHiddenVendors([])} className="font-semibold text-indigo-500 hover:underline">Show all</button>}</div>}</div><div className="overflow-y-auto p-2">{visibilityRows.length === 0 && <p role="status" className="px-3 py-6 text-center text-xs text-dark-text3">No vendors match your search.</p>}{visibilityRows.map((row) => { const visible = !hiddenSet.has(vendorKey(row.vendor)); return <label key={row.vendor} className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-xs text-dark-text2 hover:bg-dark-bg3"><input type="checkbox" checked={visible} onChange={(event) => setVendorVisible(row.vendor, event.target.checked)} className="h-3.5 w-3.5 rounded border-dark-border bg-dark-bg text-indigo-600 focus:ring-indigo-500" /><span className="flex-1 font-medium">{row.vendor}</span><span className="text-[10px] text-dark-text3">{visible ? "Shown" : "Hidden"}</span></label>; })}</div><div className="flex items-center justify-between border-t border-dark-border px-4 py-3 text-[10px] text-dark-text3"><span>{preferencesFailed ? "Changes saved in this browser only" : preferenceStatus === "saving" ? "Saving..." : preferenceStatus === "error" ? "Could not save preference" : "Saved to your account"}</span><button type="button" onClick={() => setVisibilityOpen(false)} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500">Done</button></div></div></div></PageOverlay>}

        {selected && canViewDetails && <VendorDetailModal reportingLabel={reportingLabel} key={selected.vendor} selectedTab={vendorModalTab} onSelectedTabChange={setVendorModalTab} navigation={<div className="inline-flex h-8 shrink-0 items-center rounded-lg border border-dark-border bg-dark-bg"><button type="button" aria-label="Previous vendor" title="Previous vendor" disabled={selectedVendorIndex <= 0} onClick={() => navigateVendor(-1)} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button><span className="min-w-8 border-x border-dark-border px-2 text-center text-[11px] text-dark-text3" title={`${selectedVendorIndex + 1} of ${filteredRows.length}`}>{selectedVendorIndex + 1}</span><button type="button" aria-label="Next vendor" title="Next vendor" disabled={selectedVendorIndex < 0 || selectedVendorIndex >= filteredRows.length - 1} onClick={() => navigateVendor(1)} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button></div>} canEdit={canEditDetails} row={selected} lastRun={workflow.lastRun} errors={workflowErrors} sourceSheetUrl={data?.source?.url || ""} onClose={() => setSelected(null)} />}
      </div>
    </PageLoadingBoundary>
    </PC.Provider>
  );
}

function VendorDetailModal({ row, lastRun, errors, sourceSheetUrl, onClose, canEdit, navigation, selectedTab, onSelectedTabChange, reportingLabel }: {
  row: WorkflowRow;
  reportingLabel: string;
  canEdit: boolean;
  navigation: React.ReactNode; selectedTab: string; onSelectedTabChange: (tab: string) => void;
  lastRun: CompetitorRun | null;
  errors: WorkflowErrors;
  sourceSheetUrl: string;
  onClose: () => void;
}) {
  const [vendorNotes, setVendorNotes] = useUserPreferenceState<Record<string, string>>("productErrors.vendorNotes", {}, canEdit);
  const [items, setItems] = useState<GapItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(Boolean(row.gaps?.total));
  const [itemsError, setItemsError] = useState(false);

  useEffect(() => {
    if (!row.gaps?.total) return;
    let active = true;
    api.missingItems.list({ vendor: row.vendor, page_size: 500 })
      .then((response: { items?: GapItem[] }) => { if (active) setItems(response.items || []); })
      .catch(() => { if (active) setItemsError(true); })
      .finally(() => { if (active) setItemsLoading(false); });
    return () => { active = false; };
  }, [row.vendor, row.gaps?.total]);

  const tabs = [
    { key: "summary" as const, label: "Overview" },
    { key: "competitors" as const, label: `Competitor gaps (${formatCount(row.gaps?.total)})` },
    { key: "inventory" as const, label: "Inventory" },
    { key: "listings" as const, label: "Listings" },
    { key: "sources" as const, label: "Sources" },
  ];

  return <ProductErrorDetailModal navigation={navigation} selectedTab={selectedTab} onSelectedTabChange={onSelectedTabChange} issueKey={JSON.stringify(["vendor", row.vendor])} title={row.vendor} content="" contextLabel="Vendor overview" canEdit={canEdit} onClose={onClose}
    badge={<span className={`inline-flex rounded-md border px-2 py-1 text-[10px] font-semibold ${STATUS_META[row.workflow_status].classes}`}>{STATUS_META[row.workflow_status].label}</span>}
    extraTabs={tabs.map(item => ({ ...item, icon: null }))}
    renderExtraTab={tab => <>
          {tab === "summary" && <div><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[
            ["Competitor checked", competitorCheckedValue(row, lastRun, errors)],
            ["Competitor inventory", competitorInventoryValue(row, errors)],
            ["Gaps found", competitorGapValue(row, errors)],
            [`Inventory added (${reportingLabel})`, listingCountValue(row.listing, errors, "inventory_added_in_period")],
            [`Listed (${reportingLabel})`, listingCountValue(row.listing, errors, "new_in_period")],
            ["Active products", formatCount(row.active_products)],
            ["Available inventory", formatCount(row.available_inventory)],
            ["Days since last new listing", freshnessLabel(row.listing?.days_since_listing, errors.listings)],
            ["Days since last inventory update", freshnessLabel(row.listing?.days_since_inventory_update, errors.listings)],
          ].map(([label, value]) => <div key={label} className="rounded-xl border border-white/80 bg-white/60 px-3 py-3 shadow-sm backdrop-blur-xl dark:border-dark-border dark:bg-dark-bg2/60"><div className="text-[10px] font-semibold text-slate-500 dark:text-dark-text3">{label}</div><div className="mt-1 text-sm font-medium text-dark-text2">{value}</div></div>)}</div><div className="mt-5 border-t border-dark-border pt-4"><NotesBox value={vendorNotes[row.vendor] ?? (row.notes || "").replaceAll("\u00c2\u00b1", "\u00b1")} disabled={!canEdit} label={`Notes for ${row.vendor}`} onSave={async text => { if (!canEdit) return false; setVendorNotes(previous => ({ ...previous, [row.vendor]: text })); return true; }} /></div></div>}

          {tab === "competitors" && <div>{itemsLoading ? <TableSkeleton rows={4} cols={4} /> : itemsError ? <p className="py-10 text-center text-xs text-rose-600">Competitor gap details could not be loaded.</p> : items.length === 0 ? <p className="py-10 text-center text-xs text-slate-500 dark:text-dark-text3">No open competitor gaps are recorded for this vendor.</p> : <div className="overflow-hidden rounded-2xl border border-white/80 bg-white/60 shadow-sm backdrop-blur-xl dark:border-dark-border dark:bg-dark-bg2/60"><div className="overflow-x-auto"><ColorableTable id="VendorTrackerPage-2"><table className="w-full min-w-[720px] text-xs"><thead className="sticky top-0 z-10 bg-dark-bg2 text-left text-[10px] uppercase tracking-[0.08em] text-slate-500 backdrop-blur-xl dark:text-dark-text3"><tr><th className="px-2 py-2.5">Style</th><th className="px-2 py-2.5">What is missing</th><th className="px-2 py-2.5">Competitor</th><th className="px-2 py-2.5">Links</th></tr></thead><tbody className="divide-y divide-dark-border/50">{items.map((item) => <tr key={item.id} className="transition-colors hover:bg-dark-bg3/50 h-10"><td className="px-2 py-2 font-semibold text-slate-900 dark:text-dark-text"><div>{item.style_number}</div><div className="mt-0.5 max-w-[260px] truncate text-[10px] font-normal text-slate-500 dark:text-dark-text3" title={item.title}>{item.title || "No title"}</div></td><td className="px-2 py-2 text-slate-700 dark:text-dark-text2">{item.status === "not_carried" ? "Style not carried" : item.missing_colors?.length ? item.missing_colors.join(", ") : "Missing colours"}</td><td className="px-2 py-2 text-slate-700 dark:text-dark-text2">{item.competitor_name || "Competitor"}</td><td className="px-2 py-2"><div className="flex gap-3">{item.competitor_url && <a href={item.competitor_url} target="_blank" rel="noreferrer" className="font-semibold text-indigo-600 hover:underline">Competitor</a>}{item.source_url && <a href={item.source_url} target="_blank" rel="noreferrer" className="font-semibold text-indigo-600 hover:underline">Our listing</a>}{!item.competitor_url && !item.source_url && <span className="text-slate-400">No link</span>}</div></td></tr>)}</tbody></table></ColorableTable></div></div>}</div>}

          {tab === "inventory" && <DetailGrid rows={[
            ["Available inventory", formatCount(row.available_inventory)],
            [`Inventory added (${reportingLabel})`, listingCountValue(row.listing, errors, "inventory_added_in_period")],
            ["Days since last inventory update", freshnessLabel(row.listing?.days_since_inventory_update, errors.listings)],
            ["Last Shopify inventory update", displayDate(row.listing?.last_inventory_updated)],
            ["Inventory change", row.inventory_change || "Not checked"],
          ]} />}

          {tab === "listings" && <DetailGrid rows={[
            [`Listed (${reportingLabel})`, listingCountValue(row.listing, errors, "new_in_period")],
            ["Active products", formatCount(row.active_products)],
            ["Last new listing", displayDate(row.listing?.last_listing_date || row.last_new_listing_added)],
            ["Days since last new listing", freshnessLabel(row.listing?.days_since_listing, errors.listings)],
            ["TDO / WDO / KOS / IM", errors.listings ? "Unavailable" : row.listing ? `${formatCount(row.listing.store_counts.tdo)} / ${formatCount(row.listing.store_counts.wdo)} / ${formatCount(row.listing.store_counts.kos)} / ${formatCount(row.listing.store_counts.im)}` : "No listing data"],
          ]} />}

          {tab === "sources" && <div className="space-y-3"><DetailGrid rows={[
            ["Tracking status", errors.sources ? "Unavailable" : !row.source ? "Not configured" : row.source.is_tracked ? "Checked in latest competitor run" : "Not checked in latest competitor run"],
            ["Last competitor check", competitorCheckedValue(row, lastRun, errors)],
            ["Competitor inventory", competitorInventoryValue(row, errors)],
            ["TDO listings in source", errors.sources ? "Unavailable" : row.source ? String(row.source.tdo_listings ?? 0) : "Not configured"],
            ["Tracker result", errors.sources ? "Unavailable" : !row.source ? "Not configured" : row.source.is_tracked ? lastRun?.outcome || "Checked" : "Not checked"],
          ]} />{[row.source?.source_1, row.source?.source_2, sourceSheetUrl].filter(Boolean).map((url, index) => <a key={`${url}-${index}`} href={url} target="_blank" rel="noreferrer" className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 dark:border-dark-border dark:text-indigo-300 dark:hover:bg-indigo-500/10"><span className="truncate">{index < 2 ? `Competitor source ${index + 1}` : "Vendor tracker sheet"}</span><ExternalLink size={14} className="shrink-0" /></a>)}{!row.source?.source_1 && !row.source?.source_2 && <p className="rounded-lg border border-slate-200 px-4 py-4 text-xs text-slate-500 dark:border-dark-border dark:text-dark-text3">No competitor source link is configured for this vendor.</p>}</div>}
    </>} />;
}

function DetailGrid({ rows }: { rows: [string, string][] }) {
  return <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{rows.map(([label, value]) => <div key={label} className="rounded-xl border border-white/80 bg-white/60 px-4 py-3 shadow-sm backdrop-blur-xl dark:border-dark-border dark:bg-dark-bg2/60"><dt className="text-[10px] font-semibold text-slate-500 dark:text-dark-text3">{label}</dt><dd className="mt-1 text-sm font-medium" style={{ color: "rgb(var(--text-secondary))" }}>{value}</dd></div>)}</dl>;
}

function ConnectionCard({ icon: Icon, color, title, subtitle, status, children }: {
  icon: typeof Database;
  color: "emerald" | "indigo" | "sky";
  title: string;
  subtitle: string;
  status: string;
  children: React.ReactNode;
}) {
  const tones = { emerald: "bg-emerald-500/10 text-emerald-500", indigo: "bg-indigo-500/10 text-indigo-500", sky: "bg-sky-500/10 text-sky-500" }[color];
  return <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 text-[11px] leading-relaxed text-dark-text3 shadow-sm"><div className="mb-4 flex items-center justify-between gap-3"><div className="flex items-center gap-2"><div className={`grid h-8 w-8 place-items-center rounded-lg ${tones}`}><Icon size={15} /></div><div><h3 className="text-xs font-bold text-dark-text">{title}</h3><p className="text-[9px] text-dark-text3">{subtitle}</p></div></div><span className="rounded-md border border-indigo-500/20 bg-indigo-500/10 px-2 py-0.5 text-[9px] font-bold text-indigo-600 dark:text-indigo-300">{status}</span></div>{children}</div>;
}
