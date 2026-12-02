import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar, TemplateDateControls } from "../components/custom-pages/Filters";
import { OrdersActions, OrdersFilters, OrdersPageTitle, OrdersToolbar, OrdersToolbarContext } from "../components/orders/OrdersToolbar";
import ReturnsDetailModal from "../components/returns/ReturnsDetailModal";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import type { PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import ColorableTable from "../components/table/ColorableTable";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import PageSkeleton from "../components/ui/PageSkeleton";
import { SkTable } from "../components/ui/SkeletonPrimitives";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import HealthDashboard from "../components/ops_health/HealthDashboard";
import { lazy, useState, useMemo, useCallback, useEffect, useContext, Fragment, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import {
  RotateCcw, ChevronDown, ChevronUp,
  AlertCircle, BarChart2, PieChart, RefreshCw,
  ArrowUp, ArrowDown, ArrowUpDown, Package, TrendingDown,
  Clock, Hash, Tag, Layers, CheckCircle2, Info, ExternalLink, Shield, Download, FileText, X, Settings2
} from "lucide-react";
import { api, request } from "../lib/api";
import { LazyPane } from "../lib/lazyPane";

const TemplateSheetPage = lazy(() => import("./TemplateSheetPage"));
const ReturnAnalysisPage = lazy(() => import("./ReturnAnalysisPage"));
import RedoReturnTab, { REDO_RETURN_COLUMNS, RedoRawDataRes } from "../components/returns/RedoReturnTab";
import ManualReturnsQueue from "../components/returns/ManualReturnsQueue";
import ReturnDateFilter from "../components/returns/ReturnDateFilter";
import { businessToday, returnDateRange, type ReturnDatePreset } from "../lib/returnDates";
import { returnsWorkspaceApi } from "../lib/returnsWorkspaceApi";
import { ConfigurableRowModal, SectionCustomizationWorkspace, ensureDataWorkspace, resolveSectionWorkspacePreset } from "../components/data-workspace";
import { DashboardCustomizationModal } from "../components/dashboard-customization/DashboardCustomizationModal";
import { type ColumnColorRule, type RowModalTabCustomization } from "../features/dashboardCustomization";
import { useSectionCustomization } from "../features/sectionCustomizationRegistry";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";

const RETURN_ANALYSIS_SHEET_URL = "https://docs.google.com/spreadsheets/d/1OuRT1i5MgsxXNiJ9WTbAmkWwmhL1hTq8yvya8VPRrvs/edit?gid=0#gid=0";

// ── Types ──────────────────────────────────────────────────────────────────
interface StyleRow {
  style: string;
  count: number;
  pct: number;
  image_src?: string;
}
interface ReasonRow {
  reason: string;
  count: number;
  pct: number;
}
interface ReturnDetail {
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
}
interface StyleGroup {
  style: string;
  count: number;
  last_return_date: string;
  image_src?: string;
  details: ReturnDetail[];
}
interface TopStylesRes {
  start_date: string;
  end_date: string;
  total_items: number;
  styles: StyleRow[];
}
interface TopReasonsRes {
  start_date: string;
  end_date: string;
  total_items: number;
  reasons: ReasonRow[];
}
interface ByStyleRes {
  start_date: string;
  end_date: string;
  total_items: number;
  total_orders?: number;
  sold_orders?: number;
  return_rate_returned_orders?: number;
  return_rate?: number | null;
  by_style: StyleGroup[];
}
interface RedoSyncStatus {
  last_sync_at: string | null;
  sync_start_date?: string | null;
  sync_end_date?: string | null;
  is_syncing?: boolean;
  sync_started_at?: string | null;
  sync_finished_at?: string | null;
  sync_error?: string;
  total_items: number;
  total_orders: number;
  min_date: string | null;
  max_date: string | null;
  has_data: boolean;
}

interface ManualReturnsSheetMeta {
  headers: string[];
  columns?: { name: string; col_index: number }[];
  rows: any[];
  spreadsheet_id: string;
  sheet_name: string;
}

interface Props {
  auth: {
    sections?: SectionAccess | null;
    user: { id?: number; name: string; role: string } | null;
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
    canSubEditDetails: (s: string) => boolean;
    canSubViewReturnsReturnsRedo?: (s: string) => boolean;
    canSubViewReturnsManualReturns?: (s: string) => boolean;
  };
}

// ── Date Presets & Helpers ──────────────────────────────────────────────────
const PRESETS = [
  { label: "24h", days: 1 },
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
  { label: "60d", days: 60 },
  { label: "90d", days: 90 },
];

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function todayISO(): string {
  return isoDay(new Date());
}

function daysAgoISO(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return isoDay(d);
}

function diffDays(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
}

export function statusColor(status: string) {
  const s = status.toLowerCase();
  if (s === "complete" || s === "completed") return "bg-emerald-500/15 text-emerald-400";
  if (s === "open") return "bg-sky-500/15 text-sky-400";
  if (s === "in_transit") return "bg-amber-500/15 text-amber-400";
  if (s === "delivered") return "bg-violet-500/15 text-violet-400";
  if (s.includes("review")) return "bg-orange-500/15 text-orange-400";
  return "bg-dark-bg3 text-dark-text3";
}

// Palette for reasons donut
const REASON_COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#f59e0b",
  "#10b981", "#3b82f6", "#f97316", "#14b8a6",
  "#e11d48", "#a78bfa",
];

function analyticsDateControls(preset: string, startDate: string, endDate: string, onChange: (preset: string, start: string, end: string) => void, ariaLabel: string) {
  const applyPreset = (label: string, days: number) => onChange(label, daysAgoISO(days - 1), todayISO());
  return {
    presets: [
      ...PRESETS.map(({ label, days }) => ({ key: label, label, active: preset === label, onSelect: () => applyPreset(label, days) })),
      ...([["Today", 0], ["Yesterday", 1]] as const).map(([label, back]) => ({
        key: label, label, active: preset === label, onSelect: () => {
          const day = daysAgoISO(back);
          onChange(label, day, day);
        },
      })),
    ],
    dateRange: {
      startDate, endDate, presetsInCalendar: true, ariaLabel, onChange: (start: string, end: string) => {
        if (start && end) onChange("custom", start, end);
        else applyPreset("30d", 30);
      }
    },
  };
}

// ── Skeleton loader ──────────────────────────────────────────────────────────
export function Skeleton({ rows = 5 }: { rows?: number }) {
  return (
    <PageSkeleton name="Return breakdown" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-8 rounded-lg bg-dark-bg3/60" style={{ width: `${90 - i * 5}%` }} />
      ))}
    </div></PageSkeleton>
  );
}

// ── Shared micro-components ───────────────────────────────────────────────────
export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-6 text-center">
      <div className="w-10 h-10 rounded-full bg-red-500/10 flex items-center justify-center">
        <AlertCircle size={20} className="text-red-400" />
      </div>
      <p className="text-xs font-semibold text-red-400">Error fetching data</p>
      <p className="text-[11px] text-dark-text3 max-w-xs leading-relaxed">{message}</p>
    </div>
  );
}

export function EmptyBox({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      <Package size={28} className="text-dark-text3/40" />
      <p className="text-xs text-dark-text3">{label}</p>
    </div>
  );
}

// ── Section 1: Top 20 Returned Styles ────────────────────────────────────────
interface TopStylesCardProps {
  data: TopStylesRes | null;
  loading: boolean;
  error: string | null;
  dateFilter: ReactNode;
}

function TopStylesCard({
  data, loading, error, dateFilter
}: TopStylesCardProps) {
  const maxCount = data?.styles?.[0]?.count ?? 1;

  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl overflow-hidden flex flex-col">
      <div className="px-4 py-3 border-b border-dark-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-indigo-500/15 flex items-center justify-center">
            <TrendingDown size={13} className="text-indigo-400" />
          </div>
          <div>
            <h2 className="text-xs font-bold text-dark-text">Top 20 Returned Styles</h2>
            {data && (
              <p className="text-[10px] text-dark-text3">{data.total_items} returns total</p>
            )}
          </div>
        </div>

        {dateFilter}
      </div>

      <div className="p-4 flex-1 overflow-y-auto max-h-[420px] custom-scrollbar">
        {error ? (
          <ErrorBox message={error} />
        ) : <PageLoadingBoundary loading={Boolean(loading && !data)} compact skeleton={<Skeleton rows={8} />}>{!data?.styles?.length ? (
          <EmptyBox label="No return data for this period" />
        ) : (
          <div className="space-y-2">
            {data.styles.map((row, i) => (
              <div key={row.style} className="group">
                <div className="flex items-center gap-2 mb-0.5">
                  <span className="text-[10px] font-bold text-dark-text3 w-4 shrink-0 text-right">{i + 1}</span>
                  {row.image_src && (
                    <img
                      src={row.image_src}
                      alt={row.style}
                      className="w-6 h-6 rounded bg-dark-bg3 border border-dark-border object-cover shrink-0"
                    />
                  )}
                  <span className="text-xs font-semibold text-dark-text truncate flex-1">{row.style}</span>
                  <span className="text-xs font-bold text-indigo-400 shrink-0">{row.count}</span>
                  <span className="text-[10px] text-dark-text3 shrink-0 w-10 text-right">{row.pct != null ? `${row.pct}%` : '—'}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-4 shrink-0" />
                  <div className="flex-1 h-1.5 rounded-full bg-dark-bg3 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-all duration-700"
                      style={{ width: `${(row.count / maxCount) * 100}%` }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}</PageLoadingBoundary>}
      </div>
    </div>
  );
}

// ── Section 2: Top Return Reasons ─────────────────────────────────────────────
interface TopReasonsCardProps {
  data: TopReasonsRes | null;
  loading: boolean;
  error: string | null;
  dateFilter: ReactNode;
}

function TopReasonsCard({
  data, loading, error, dateFilter
}: TopReasonsCardProps) {
  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl overflow-hidden flex flex-col">
      <div className="px-4 py-3 border-b border-dark-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-violet-500/15 flex items-center justify-center">
            <PieChart size={13} className="text-violet-400" />
          </div>
          <div>
            <h2 className="text-xs font-bold text-dark-text">Top 20 Return Reasons</h2>
            {data && (
              <p className="text-[10px] text-dark-text3">
                {data.reasons.length} reason{data.reasons.length !== 1 ? "s" : ""} shown · {data.total_items} total returns
              </p>
            )}
          </div>
        </div>

        {dateFilter}
      </div>

      <div className="p-4 flex-1 overflow-y-auto max-h-[420px] custom-scrollbar">
        {error ? (
          <ErrorBox message={error} />
        ) : <PageLoadingBoundary loading={Boolean(loading && !data)} compact skeleton={<Skeleton rows={7} />}>{!data?.reasons?.length ? (
          <EmptyBox label="No return data for this period" />
        ) : (
          <div className="space-y-3">
            {data.reasons.map((row, i) => (
              <div key={row.reason} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: REASON_COLORS[i % REASON_COLORS.length] }}
                    />
                    <span className="font-semibold text-dark-text truncate">{row.reason}</span>
                  </div>
                  <span className="font-bold text-dark-text shrink-0">
                    {row.count}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-2.5 shrink-0" />
                  <div className="flex-1 h-1.5 rounded-full bg-dark-bg3 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-700"
                      style={{
                        width: `${row.pct}%`,
                        backgroundColor: REASON_COLORS[i % REASON_COLORS.length],
                      }}
                    />
                  </div>
                  <span className="text-[10px] text-dark-text3 w-8 text-right">{row.pct != null ? `${row.pct}%` : '—'}</span>
                </div>
              </div>
            ))}
          </div>
        )}</PageLoadingBoundary>}
      </div>
    </div>
  );
}

// ── Section 3: Returns by Style table ────────────────────────────────────────
type SortKey = "style" | "count" | "last_return_date";

interface ByStyleTableProps {
  data: ByStyleRes | null;
  loading: boolean;
  error: string | null;
  dateFilter: ReactNode;
  onExportCSV: () => void;
  canOpenDetails: boolean;
  canExport: boolean;
  canCustomize: boolean;
  showSearch?: boolean;
  showFilters?: boolean;
  showColumns?: boolean;
}

type ReturnsPanelColumn = { id: number; label: string; type: "text" | "date" | "dropdown"; options: string[] };
type ReturnsPanelData = { columns: ReturnsPanelColumn[]; values: Record<string, Record<string, string>>; can_edit: boolean };
type ReturnsModalWorkspace = {
  tabs_by_source: Record<string, RowModalTabCustomization[]>;
  color_rules_by_source: Record<string, Record<string, ColumnColorRule[]>>;
};

function ByStyleTable({
  data, loading, error, dateFilter, onExportCSV, canOpenDetails, canExport, canCustomize,
  showSearch = true, showFilters = true, showColumns = true,
}: ByStyleTableProps) {
  const [customStyleGroup, setCustomStyleGroup] = useState<StyleGroup | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [panelData, setPanelData] = useState<ReturnsPanelData>({ columns: [], values: {}, can_edit: false });
  const [modalWorkspace, setModalWorkspace] = useState<ReturnsModalWorkspace>({ tabs_by_source: {}, color_rules_by_source: {} });
  useEffect(() => { if (!canOpenDetails) setCustomStyleGroup(null); }, [canOpenDetails]);
  const [sortKey, setSortKey] = useState<SortKey>("count");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [search, setSearch] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("search") || params.get("style") || "";
  });

  const loadPanelData = useCallback(async () => {
    try { setPanelData(await request<ReturnsPanelData>("/panel-columns/returns")); }
    catch { setPanelData(current => ({ ...current, can_edit: false })); }
  }, []);

  useEffect(() => { void loadPanelData(); }, [loadPanelData]);
  useEffect(() => {
    if (!canOpenDetails) return;
    let cancelled = false;
    const preset = resolveSectionWorkspacePreset("returns");
    ensureDataWorkspace("returns", preset.title, preset.columns)
      .then(async id => {
        if (cancelled) return;
        setWorkspaceId(id);
        const response = await api.customPages.getWorkspace(id);
        if (cancelled) return;
        setModalWorkspace({
          tabs_by_source: response.config.tabs_by_source || {},
          color_rules_by_source: response.config.color_rules_by_source || {},
        });
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [canOpenDetails]);

  const saveModalWorkspace = useCallback(async (next: ReturnsModalWorkspace) => {
    if (!workspaceId) throw new Error("The Returns customization workspace is still loading.");
    setModalWorkspace(next);
    const response = await api.customPages.saveWorkspace(workspaceId, next);
    setModalWorkspace({
      tabs_by_source: response.config.tabs_by_source || {},
      color_rules_by_source: response.config.color_rules_by_source || {},
    });
  }, [workspaceId]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("search") || params.get("style");
    if (q) {
      setSearch(q);
    }
  }, [window.location.search]);

  const handleSort = (k: SortKey) => {
    if (sortKey === k) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(k); setSortDir("desc"); }
  };

  const sorted = useMemo(() => {
    if (!data?.by_style) return [];
    let rows = [...data.by_style];
    if (search.trim()) {
      const q = search.toLowerCase();
      rows = rows.filter(r =>
        r.style.toLowerCase().includes(q) ||
        r.details?.some(d =>
          (d.return_id || "").toLowerCase().includes(q) ||
          (d.order_id || "").toLowerCase().includes(q) ||
          (d.order_number || "").toLowerCase().includes(q) ||
          (d.product_name || "").toLowerCase().includes(q) ||
          (d.sku || "").toLowerCase().includes(q) ||
          (d.size || "").toLowerCase().includes(q) ||
          (d.customer_email || "").toLowerCase().includes(q) ||
          (d.reason || "").toLowerCase().includes(q) ||
          (d.status || "").toLowerCase().includes(q)
        )
      );
    }
    rows.sort((a, b) => {
      let valA: any = a[sortKey];
      let valB: any = b[sortKey];
      if (sortKey === "count") {
        return sortDir === "desc" ? valB - valA : valA - valB;
      }
      valA = String(valA);
      valB = String(valB);
      return sortDir === "desc" ? valB.localeCompare(valA) : valA.localeCompare(valB);
    });
    return rows;
  }, [data, search, sortKey, sortDir]);

  const SortIcon = ({ k }: { k: SortKey }) => {
    if (sortKey !== k) return <ArrowUpDown size={11} className="text-dark-text3" />;
    return sortDir === "desc"
      ? <ArrowDown size={11} className="text-indigo-400" />
      : <ArrowUp size={11} className="text-indigo-400" />;
  };

  const modalSourceKey = "returns-by-style";
  const modalHeaders = ["Style", "Return Count", "Last Return", ...panelData.columns.map(column => column.label)];
  const modalRows = sorted.map(group => ({
    _row_id: group.style,
    Style: group.style,
    "Return Count": String(group.count),
    "Last Return": group.last_return_date || "",
    ...Object.fromEntries(panelData.columns.map(column => [column.label, panelData.values[group.style]?.[String(column.id)] || ""])),
  }));
  const saveModalField = async (style: string, header: string, value: string) => {
    const column = panelData.columns.find(item => item.label === header);
    if (!column) throw new Error(`${header} is supplied by Returns and cannot be overwritten here.`);
    await request(`/panel-columns/returns/${column.id}/value`, { method: "PUT", body: JSON.stringify({ row_key: style, value }) });
    setPanelData(current => ({ ...current, values: { ...current.values, [style]: { ...current.values[style], [String(column.id)]: value } } }));
  };
  const addModalColumn = async (name: string, type: "dropdown" | "text" | "date" | "url", options: string[]) => {
    await request("/panel-columns/returns", { method: "POST", body: JSON.stringify({ label: name, type: type === "url" ? "text" : type, options }) });
    await loadPanelData();
    window.dispatchEvent(new CustomEvent("tdo:panel-columns-changed", { detail: { panelKey: "returns" } }));
  };

  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-dark-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-emerald-500/15 flex items-center justify-center">
            <Layers size={13} className="text-emerald-400" />
          </div>
          <div>
            <h2 className="text-xs font-bold text-dark-text">Returns by Style</h2>
            {data && (
              <p className="text-[10px] text-dark-text3">
                {sorted.length} styles · {data.total_items} total returns
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-end sm:self-center">
          <OrdersFilters>          {/* Search */}
            {showSearch && <div className="relative">
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search Order #, SKU, Product..."
                className="input-field h-9 text-xs pl-3 pr-3 w-52"
              />
            </div>}
            {showFilters && dateFilter}
          </OrdersFilters>
          {showColumns && <OrdersToolbar><PC.MasterToolbar /></OrdersToolbar>}
          <OrdersActions>          <button
            onClick={() => { if (canExport) onExportCSV(); }}
            disabled={!canExport || loading || !data?.by_style?.length}
            className="flex items-center gap-1.5 px-2.5 py-1 bg-dark-bg3 hover:bg-dark-bg3/80 border border-dark-border rounded-lg text-xs text-dark-text2 hover:text-dark-text font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            title="Export CSV"
          >
            <Download size={12} className="text-dark-text3" />
            <span>Export CSV</span>
          </button></OrdersActions>
        </div>
      </div>

      <div className="overflow-auto max-h-[620px] custom-scrollbar">
        {error ? (
          <div className="p-6"><ErrorBox message={error} /></div>
        ) : <PageLoadingBoundary loading={Boolean(loading && !data)} compact skeleton={<PageSkeleton name="Returns by style" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={6} rowHeight={40} columns={["Style", "# Returns", "Last Return"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "33.33%" }))} /></PageSkeleton>}>{!sorted.length ? (
          <div className="p-6"><EmptyBox label="No returns found" /></div>
        ) : (
          <ColorableTable id="ReturnsPage-1"><table className="w-full text-xs">
            <thead className="sticky top-0 bg-dark-bg2 z-10">
              <tr className="border-b-2 border-dark-border bg-dark-bg2">
                <PC.Headers>
                  {([
                    { key: "style" as SortKey, label: "Style", icon: Tag },
                    { key: "count" as SortKey, label: "# Returns", icon: Hash },
                    { key: "last_return_date" as SortKey, label: "Last Return", icon: Clock },
                  ] as { key: SortKey; label: string; icon: any }[]).map(col => (
                    <th
                      key={col.key}
                      onClick={() => handleSort(col.key)}
                      className="px-2 py-2.5 text-left font-semibold text-dark-text3 cursor-pointer hover:text-dark-text transition-colors select-none"
                    >
                      <span className="flex items-center gap-1.5">
                        <col.icon size={11} />
                        {col.label}
                        <SortIcon k={col.key} />
                      </span>
                    </th>
                  ))}
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3">Details</th>
                </PC.Headers>
              </tr>
            </thead>
            <tbody className="divide-y divide-dark-border/50">
              {sorted.map(row => (
                <tr
                  key={row.style}
                  onClick={() => {
                    if (canOpenDetails) setCustomStyleGroup(row);
                  }}
                  className={`transition-colors ${canOpenDetails ? "cursor-pointer hover:bg-dark-bg3/50" : "cursor-not-allowed opacity-70"} h-[52px]`}
                >
                  <PC.Cells rowId={row.style} styleNo={row.style}>
                    <td className="px-2 py-2 font-semibold text-dark-text">
                      {/* inline-flex, not flex: index.css left-aligns ".flex" cells that start with an image, and this column is centred like the rest. */}
                      <div className="inline-flex items-center justify-center gap-2">
                        {row.image_src ? (
                          <img
                            src={row.image_src}
                            alt={row.style}
                            className="w-8 h-8 rounded bg-dark-bg3 border border-dark-border object-cover shrink-0"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded bg-dark-bg3 border border-dark-border flex items-center justify-center shrink-0">
                            <Package size={14} className="text-dark-text3/50" />
                          </div>
                        )}
                        <span>{row.style}</span>
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-400 font-bold">
                        <RotateCcw size={10} />
                        {row.count}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-dark-text2">{row.last_return_date || "—"}</td>
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap items-center gap-2"><button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (canOpenDetails) setCustomStyleGroup(row);
                        }}
                        disabled={!canOpenDetails}
                        className="flex items-center gap-1 text-indigo-400 hover:text-indigo-300 text-[10px] font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed"
                        title={!canOpenDetails ? "Insufficient permissions to view return details" : undefined}
                      >
                        <ExternalLink size={11} />
                        View details ({row.count})
                      </button>{canCustomize && <button type="button" onClick={event => { event.stopPropagation(); setCustomStyleGroup(row); }} className="text-[10px] font-semibold text-emerald-400 transition hover:text-emerald-300">Customize row</button>}</div>
                    </td>
                  </PC.Cells>
                </tr>
              ))}
            </tbody>
          </table></ColorableTable>
        )}</PageLoadingBoundary>}
      </div>

      {customStyleGroup && canOpenDetails && (() => {
        const modalRow = modalRows.find(row => row.Style === customStyleGroup.style) || modalRows[0];
        if (!modalRow) return null;
        return <ReturnsDetailModal id="returns.byStyle" title={`Return history - ${customStyleGroup.style}`} rowId={customStyleGroup.style} rows={modalRows} headers={modalHeaders} canEdit={canCustomize} details={<div className="overflow-hidden rounded-xl border border-dark-border">
          <div className="overflow-x-auto rounded-lg border border-dark-border">
            <ColorableTable id="ReturnsPage-2"><table className="w-full text-xs">
              <thead>
                <tr className="border-b-2 border-dark-border bg-dark-bg2">
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 whitespace-nowrap">Date</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 whitespace-nowrap">Order ID</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 whitespace-nowrap">Order #</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 min-w-48">Product</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 whitespace-nowrap">SKU</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 whitespace-nowrap">Size</th>
                  <th className="px-2 py-2.5 text-center font-semibold text-dark-text3 whitespace-nowrap">Qty</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 whitespace-nowrap">Price</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 whitespace-nowrap">Currency</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3">Email</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3">Reason</th>
                  <th className="px-2 py-2.5 text-left font-semibold text-dark-text3 whitespace-nowrap">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-dark-border/50">
                {customStyleGroup.details.map((d, di) => (
                  <tr key={d.return_id || di} className="hover:bg-dark-bg3/50 transition-colors h-10">
                    <td className="px-2 py-2 text-dark-text2 font-mono whitespace-nowrap">{d.date}</td>
                    <td className="px-2 py-2 text-dark-text2 font-mono max-w-[130px] truncate" title={d.order_id || d.return_id || ""}>
                      {d.order_id || d.return_id || "—"}
                    </td>
                    <td className="px-2 py-2 text-dark-text2 whitespace-nowrap">
                      {d.order_number ? (
                        <a
                          href={`https://admin.shopify.com/store/thedressoutlet/orders?query=${d.order_number.replace("#", "")}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-indigo-400 hover:text-indigo-300 hover:underline font-semibold inline-flex items-center gap-0.5"
                        >
                          {d.order_number}
                          <ExternalLink size={10} className="opacity-70 shrink-0" />
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-2 py-2 text-dark-text2 min-w-48 max-w-72">
                      <span className="block truncate" title={d.product_name || ""}>
                        {d.product_name || "—"}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-dark-text font-mono whitespace-nowrap">{d.sku || "—"}</td>
                    <td className="px-2 py-2 max-w-[120px]">
                      <span className="px-1.5 py-0.5 rounded bg-dark-bg3 text-dark-text3 font-mono block truncate" title={d.size}>
                        {d.size}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-dark-text2 font-mono text-center whitespace-nowrap">{d.quantity ?? "—"}</td>
                    <td className="px-2 py-2 text-dark-text2 font-mono whitespace-nowrap">{d.price ?? "—"}</td>
                    <td className="px-2 py-2 text-dark-text2 font-mono whitespace-nowrap">{d.currency || "—"}</td>
                    <td className="px-2 py-2 text-dark-text2 max-w-48">
                      <span className="block truncate" title={d.customer_email || ""}>
                        {d.customer_email || "—"}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-dark-text2 max-w-52">
                      <span className="block truncate" title={d.reason || ""}>
                        {d.reason || "—"}
                      </span>
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${statusColor(d.status)}`}>
                        {d.status.replace(/_/g, " ")}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></ColorableTable>
          </div>
        </div>} onClose={() => setCustomStyleGroup(null)} onNavigate={row => { const group = sorted.find(item => item.style === row._row_id); if (group) setCustomStyleGroup(group); }} tools={<ConfigurableRowModal key={customStyleGroup.style} embedded openAddToolOnMount
          tabTitle={modalSourceKey}
          contextLabel="Returns"
          row={modalRow}
          headers={modalHeaders}
          rows={modalRows}
          tabs={modalWorkspace.tabs_by_source[modalSourceKey] || []}
          columnColorRules={modalWorkspace.color_rules_by_source[modalSourceKey] || {}}
          canEdit={canCustomize && panelData.can_edit}
          canConfigure={canCustomize && panelData.can_edit}
          onClose={() => setCustomStyleGroup(null)}
          onSaveField={(header, value) => saveModalField(customStyleGroup.style, header, value)}
          onAddColumn={addModalColumn}
          onTabsChange={tabs => saveModalWorkspace({ ...modalWorkspace, tabs_by_source: { ...modalWorkspace.tabs_by_source, [modalSourceKey]: tabs } })}
          onColumnColorRulesChange={rules => saveModalWorkspace({ ...modalWorkspace, color_rules_by_source: { ...modalWorkspace.color_rules_by_source, [modalSourceKey]: rules } })}
          loadContent={() => workspaceId ? api.customPages.getRowContent(workspaceId, modalSourceKey, customStyleGroup.style) : Promise.resolve({ items: {} })}
          saveStoredContent={(content, value) => {
            if (!workspaceId) return Promise.reject(new Error("The Returns customization workspace is still loading."));
            return api.customPages.saveRowContent(workspaceId, { source_key: modalSourceKey, row_id: customStyleGroup.style, content_id: content.id, content_kind: content.kind, value });
          }}
        />} />;
      })()}
    </div>
  );
}


// ── Summary KPI Strip ─────────────────────────────────────────────────────────
function KpiStrip({
  topStylesData, byStyleData, loading,
}: {
  topStylesData: TopStylesRes | null;
  byStyleData: ByStyleRes | null;
  loading: boolean;
}) {
  const hasData = !!byStyleData || !!topStylesData;
  const totalReturns = byStyleData?.total_items ?? 0;
  const uniqueStyles = byStyleData?.by_style?.length ?? 0;
  const topStyle = topStylesData?.styles?.[0];
  const totalOrders = byStyleData?.total_orders ?? 0;
  const returnRate = byStyleData?.return_rate;

  const showLoading = loading && !hasData;
  const kpis = [
    { label: "Total Returns", value: showLoading ? "…" : String(totalReturns), icon: RotateCcw, color: "text-indigo-400", bg: "bg-indigo-500/10" },
    { label: "Unique Styles", value: showLoading ? "…" : String(uniqueStyles), icon: Tag, color: "text-violet-400", bg: "bg-violet-500/10" },
    { label: "Top Style", value: showLoading ? "…" : (topStyle?.style ?? "—"), icon: BarChart2, color: "text-amber-400", bg: "bg-amber-500/10" },
    { label: "Top Style Returns", value: showLoading ? "…" : (topStyle ? String(topStyle.count) : "—"), icon: Hash, color: "text-emerald-400", bg: "bg-emerald-500/10" },
    { label: "Returned Orders", value: showLoading ? "…" : totalOrders.toLocaleString(), icon: Package, color: "text-sky-400", bg: "bg-sky-500/10" },
    { label: "Return Rate", value: showLoading ? "…" : (returnRate == null ? "N/A" : `${returnRate}%`), icon: TrendingDown, color: "text-rose-400", bg: "bg-rose-500/10" },
  ];

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
      {kpis.map(k => (
        <div key={k.label} className="bg-dark-bg2 border border-dark-border rounded-xl px-4 py-3 flex items-center gap-3">
          <div className={`w-9 h-9 rounded-lg ${k.bg} flex items-center justify-center shrink-0`}>
            <k.icon size={16} className={k.color} />
          </div>
          <div className="min-w-0">
            <div className={`text-xs font-bold ${k.color} truncate`}>{k.value}</div>
            <div className="text-[10px] text-dark-text3 truncate">{k.label}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function ReturnsPage({ auth }: Props) {
  const { registration: sectionCustomization, customization } = useSectionCustomization("returns");
  const returnsUi = customization.config;
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "returns");
  const canFeature = useCallback((name: string) => canUseDashboardFeature(
    dashboard, `can_feature_returns_${name}`, auth.user?.role, auth.sections?.returns, dashboards,
  ), [dashboard, dashboards, auth.user?.role, auth.sections?.returns]);
  const tabOn = useCallback((key: string) => isDashboardTabOn(dashboards, "returns", key), [dashboards]);
  const canViewMain = canFeature("returns") && tabOn("returns");
  const canViewRedo = (auth.canSubViewReturnsReturnsRedo?.("returns") ?? false) && tabOn("redo_return");
  const canViewManual = (auth.canSubViewReturnsManualReturns?.("returns") ?? false) && tabOn("manual_returns");
  const canViewAnalysis = canFeature("return_analysis") && tabOn("return_analysis");
  // Returns Health: the Returns Bot's Grok sheet; anyone who can open Returns can read it.
  const canViewHealth = auth.canView("returns") && tabOn("returns_health");
  const canViewConnectionSheet = canFeature("connection_sheet") && tabOn("connection_sheet");
  const canViewConnections = canFeature("connections") && tabOn("connections");
  const canSync = (canViewMain || canViewRedo) && canFeature("sync")
    && ["returns", "products"].some(section => auth.canView(section) && auth.canEdit(section));
  const canAssignAnalysis = canViewAnalysis && canFeature("analysis_assign");
  const canExport = canViewMain && canFeature("export");
  const canDetails = canViewMain && auth.canSubEditDetails("returns");
  const canCustomizeReturns = customization.canCustomize || auth.canEdit("returns") || String(auth.user?.role || "").toLowerCase() === "admin";
  const canViewSyncStatus = canViewMain || canViewRedo || canViewConnectionSheet || canViewConnections;
  const livePermissions = useRef({ canViewManual, canSync });
  livePermissions.current = { canViewManual, canSync };
  const location = useLocation();
  const appliedUrlRangeRef = useRef("");
  type ReturnsTab = "returns" | "redo_return" | "manual_returns" | "return_analysis" | "returns_health" | "connection_sheet" | "connections";
  const [requestedTab, setActiveTab] = useState<ReturnsTab>("returns");
  const [connectionSheetView, setConnectionSheetView] = useState<"returns_by_style" | "redo_logs" | "manual_returns" | "return_analysis">("returns_by_style");

  const tabChoices: { id: ReturnsTab; label: string; allowed: boolean }[] = [
    { id: "returns", label: "Returns", allowed: canViewMain },
    { id: "redo_return", label: "Redo Return", allowed: canViewRedo },
    { id: "manual_returns", label: "Manual Returns", allowed: canViewManual },
    { id: "return_analysis", label: "Return Analysis", allowed: canViewAnalysis },
    { id: "returns_health", label: "Returns Health", allowed: canViewHealth },
    { id: "connection_sheet", label: "Connection Sheet", allowed: canViewConnectionSheet },
    { id: "connections", label: "Connections", allowed: canViewConnections },
  ];
  const permittedTabs = tabChoices.filter(tab => tab.allowed);
  const tabs = permittedTabs
    .filter(tab => !returnsUi.hidden_tabs.includes(tab.id))
    .map(tab => ({ ...tab, label: returnsUi.tab_labels[tab.id] || tab.label }))
    .sort((a, b) => {
      if (!returnsUi.tab_order?.length) return 0;
      const orderA = returnsUi.tab_order.indexOf(a.id);
      const orderB = returnsUi.tab_order.indexOf(b.id);
      return (orderA === -1 ? 999 : orderA) - (orderB === -1 ? 999 : orderB);
    });
  const activeTab = tabs.some(tab => tab.id === requestedTab) ? requestedTab : tabs[0]?.id;
  const hideLocalHeader = Boolean(useContext(OrdersToolbarContext)) || activeTab === "returns_health";
  const inPanel = useWorkspaceSubtabs(tabs.map(item => ({ key: item.id, label: item.label })), activeTab, key => setActiveTab(key as never));
  const activeTools = activeTab ? (returnsUi.tools_by_tab[activeTab] || returnsUi.tools) : returnsUi.tools;

  useEffect(() => {
    if (activeTab && activeTab !== requestedTab) setActiveTab(activeTab);
  }, [requestedTab, activeTab]);

  useEffect(() => {
    if (new URLSearchParams(location.search).get("tab") === "return-analysis") setActiveTab("return_analysis");
  }, [location.search]);

  // Global Page Header Dates
  const [globalPreset, setGlobalPreset] = useState("30d");
  const [globalStart, setGlobalStart] = useState(() => daysAgoISO(29));
  const [globalEnd, setGlobalEnd] = useState(() => todayISO());

  // Section 1: Styles Dates
  const [stylesPreset, setStylesPreset] = useState("30d");
  const [stylesStart, setStylesStart] = useState(() => daysAgoISO(29));
  const [stylesEnd, setStylesEnd] = useState(() => todayISO());

  // Section 2: Reasons Dates
  const [reasonsPreset, setReasonsPreset] = useState("30d");
  const [reasonsStart, setReasonsStart] = useState(() => daysAgoISO(29));
  const [reasonsEnd, setReasonsEnd] = useState(() => todayISO());

  // Section 3: By Style Table Dates
  const [byStylePreset, setByStylePreset] = useState("30d");
  const [byStyleStart, setByStyleStart] = useState(() => daysAgoISO(29));
  const [byStyleEnd, setByStyleEnd] = useState(() => todayISO());
  const [reloadToken, setReloadToken] = useState(0);

  // Section 4: Redo Return Tab State
  const [redoReturnPreset, setRedoReturnPreset] = useState("30d");
  const [redoReturnStart, setRedoReturnStart] = useState(() => daysAgoISO(29));
  const [redoReturnEnd, setRedoReturnEnd] = useState(() => todayISO());
  const [redoReturnData, setRedoReturnData] = useState<RedoRawDataRes | null>(null);
  const [redoReturnLoading, setRedoReturnLoading] = useState(false);
  const [redoReturnError, setRedoReturnError] = useState<string | null>(null);
  const [redoReturnLiveLoading, setRedoReturnLiveLoading] = useState(false);
  const [redoTimezone, setRedoTimezone] = useState("America/New_York");
  const redoToday = businessToday(redoTimezone);
  useEffect(() => {
    if (redoReturnPreset !== "custom") {
      const range = returnDateRange(redoReturnPreset === "24h" ? "today" : redoReturnPreset as ReturnDatePreset, redoToday);
      setRedoReturnStart(range.start);
      setRedoReturnEnd(range.end);
    }
  }, [redoToday, redoReturnPreset]);

  const fetchRedoReturnData = useCallback((start: string, end: string, live = false) => {
    if (!canViewRedo) {
      setRedoReturnData(null);
      setRedoReturnLoading(false);
      setRedoReturnLiveLoading(false);
      return () => { };
    }
    let cancelled = false;
    if (live) setRedoReturnLiveLoading(true);
    else setRedoReturnLoading(true);
    setRedoReturnError(null);

    const dSpan = diffDays(start, end);
    (live ? api.returns.rawData(start, end, Math.min(365, dSpan || 30), live).then(() => returnsWorkspaceApi.redo({ start, end })) : returnsWorkspaceApi.redo({ start, end }))
      .then(d => {
        if (!cancelled) {
          setRedoReturnData(d);
          if ('timezone' in d && typeof d.timezone === 'string') setRedoTimezone(d.timezone);
        }
      })
      .catch(err => {
        if (!cancelled) setRedoReturnError(err?.message || "Failed to load Redo return raw data");
      })
      .finally(() => {
        if (!cancelled) {
          setRedoReturnLoading(false);
          setRedoReturnLiveLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [canViewRedo]);

  useEffect(() => {
    let cancel = fetchRedoReturnData(redoReturnStart, redoReturnEnd, false);
    const interval = window.setInterval(() => {
      if (activeTab === "redo_return" && document.visibilityState === "visible") {
        cancel();
        cancel = fetchRedoReturnData(redoReturnStart, redoReturnEnd, false);
      }
    }, 60000);
    return () => { cancel(); window.clearInterval(interval); };
  }, [redoReturnStart, redoReturnEnd, reloadToken, fetchRedoReturnData, activeTab]);

  const handleRedoReturnPreset = (label: string) => {
    setRedoReturnPreset(label);
    const p = PRESETS.find(x => x.label === label);
    if (p) {
      setRedoReturnStart(daysAgoISO(p.days - 1));
      setRedoReturnEnd(todayISO());
    }
  };

  const handleRedoReturnLiveSync = () => {
    fetchRedoReturnData(redoReturnStart, redoReturnEnd, true);
  };

  const [returnColumnStyles, setReturnColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("returns.columnStyles", {});

  // Diagnostics Connection Status
  const [connectionInfo, setConnectionInfo] = useState<{
    status: string;
    api_name: string;
    base_url: string;
    store_id: string;
    token_configured: boolean;
  } | null>(null);
  const [connectionLoading, setConnectionLoading] = useState(false);
  const [manualSheetMeta, setManualSheetMeta] = useState<ManualReturnsSheetMeta | null>(null);
  const [manualSheetLoadedAt, setManualSheetLoadedAt] = useState<Date | null>(null);
  const [manualSheetError, setManualSheetError] = useState<string | null>(null);

  // Independent loading/error/data state per section
  const [topStylesData, setTopStylesData] = useState<TopStylesRes | null>(null);
  const [topStylesLoading, setTopStylesLoading] = useState(false);
  const [topStylesError, setTopStylesError] = useState<string | null>(null);

  const [topReasonsData, setTopReasonsData] = useState<TopReasonsRes | null>(null);
  const [topReasonsLoading, setTopReasonsLoading] = useState(false);
  const [topReasonsError, setTopReasonsError] = useState<string | null>(null);

  const [byStyleData, setByStyleData] = useState<ByStyleRes | null>(null);
  const [byStyleLoading, setByStyleLoading] = useState(false);
  const [byStyleError, setByStyleError] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<RedoSyncStatus | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const isAnyLoading = topStylesLoading || topReasonsLoading || byStyleLoading || syncLoading;

  const currentSpan = diffDays(globalStart, globalEnd);

  // Fetch Styles
  useEffect(() => {
    if (!canViewMain) { setTopStylesData(null); setTopStylesLoading(false); return; }
    let cancelled = false;
    setTopStylesLoading(true);
    setTopStylesError(null);
    api.returns.topStyles(stylesStart, stylesEnd)
      .then(d => {
        if (!cancelled) setTopStylesData(d);
      })
      .catch(err => {
        if (!cancelled) setTopStylesError(err?.message || "Failed to load top styles");
      })
      .finally(() => {
        if (!cancelled) setTopStylesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stylesStart, stylesEnd, reloadToken, canViewMain]);

  // Fetch Reasons
  useEffect(() => {
    if (!canViewMain) { setTopReasonsData(null); setTopReasonsLoading(false); return; }
    let cancelled = false;
    setTopReasonsLoading(true);
    setTopReasonsError(null);
    api.returns.topReasons(reasonsStart, reasonsEnd)
      .then(d => {
        if (!cancelled) setTopReasonsData(d);
      })
      .catch(err => {
        if (!cancelled) setTopReasonsError(err?.message || "Failed to load reasons");
      })
      .finally(() => {
        if (!cancelled) setTopReasonsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reasonsStart, reasonsEnd, reloadToken, canViewMain]);

  // Fetch By Style Table
  useEffect(() => {
    if (!canViewMain) { setByStyleData(null); setByStyleLoading(false); return; }
    let cancelled = false;
    setByStyleLoading(true);
    setByStyleError(null);
    api.returns.byStyle(byStyleStart, byStyleEnd)
      .then(d => {
        if (!cancelled) setByStyleData(d);
      })
      .catch(err => {
        if (!cancelled) setByStyleError(err?.message || "Failed to load style data");
      })
      .finally(() => {
        if (!cancelled) setByStyleLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [byStyleStart, byStyleEnd, reloadToken, canViewMain, canDetails, canExport]);

  useEffect(() => {
    if (!canViewSyncStatus) { setSyncStatus(null); setSyncLoading(false); return; }
    let cancelled = false;
    api.returns.syncStatus()
      .then(d => {
        if (cancelled) return;
        setSyncStatus(d);
        setSyncLoading(Boolean(d.is_syncing));
      })
      .catch(e => console.error("Failed to load Redo sync status", e));
    return () => { cancelled = true; };
  }, [reloadToken, canViewSyncStatus]);

  useEffect(() => {
    if (!canViewSyncStatus || !syncStatus?.is_syncing) return;
    let cancelled = false;
    const id = window.setInterval(() => {
      api.returns.syncStatus()
        .then(d => {
          if (cancelled) return;
          setSyncStatus(d);
          setSyncLoading(Boolean(d.is_syncing));
          if (!d.is_syncing) {
            setReloadToken(v => v + 1);
          }
        })
        .catch(e => { if (!cancelled) setSyncError(e?.message || "Failed to load sync status"); });
    }, 5000);
    return () => { cancelled = true; window.clearInterval(id); };
  }, [syncStatus?.is_syncing, canViewSyncStatus]);

  // Fetch Connection Diagnostics Info on mount
  useEffect(() => {
    if (!canViewConnections) { setConnectionInfo(null); setConnectionLoading(false); return; }
    let cancelled = false;
    setConnectionLoading(true);
    api.returns.connection()
      .then(d => { if (!cancelled) setConnectionInfo(d); })
      .catch(e => console.error("Failed to load connection info", e))
      .finally(() => { if (!cancelled) setConnectionLoading(false); });
    return () => { cancelled = true; };
  }, [canViewConnections]);

  const loadManualSheetMeta = useCallback(() => {
    if (!canViewManual || !(canViewConnectionSheet || canViewConnections)) {
      setManualSheetMeta(null);
      setManualSheetError(null);
      return;
    }
    api.manualReturnsSheet.get()
      .then(d => {
        if (!livePermissions.current.canViewManual) return;
        setManualSheetMeta(d);
        setManualSheetLoadedAt(new Date());
        setManualSheetError(null);
      })
      .catch(e => {
        if (!livePermissions.current.canViewManual) return;
        setManualSheetError(e?.message || "Failed to load Manual Returns sheet");
      });
  }, [canViewManual, canViewConnectionSheet, canViewConnections]);

  useEffect(() => {
    loadManualSheetMeta();
  }, [loadManualSheetMeta]);

  useEffect(() => {
    if (activeTab === "connection_sheet" || activeTab === "connections") {
      loadManualSheetMeta();
    }
  }, [activeTab, loadManualSheetMeta]);

  const handleSyncRedo = async (
    forceFull = false,
    range?: { days: number; startDate: string; endDate: string },
  ) => {
    if (!canSync) return;
    setSyncLoading(true);
    setSyncError(null);
    const selectedRedoStart = redoReturnStart || syncStatus?.min_date || daysAgoISO(89);
    const selectedRedoEnd = redoReturnEnd || redoToday;
    const syncRange = range ?? (!forceFull && activeTab === "redo_return" ? {
      days: Math.min(365, Math.max(1, diffDays(selectedRedoStart, selectedRedoEnd))),
      startDate: selectedRedoStart,
      endDate: selectedRedoEnd,
    } : {
      days: forceFull ? 90 : currentSpan,
      startDate: forceFull ? daysAgoISO(89) : globalStart,
      endDate: forceFull ? todayISO() : globalEnd,
    });
    try {
      const result = await api.returns.sync(forceFull, syncRange);
      if (!livePermissions.current.canSync) return;
      setSyncStatus({
        ...result.status,
        is_syncing: Boolean(result.queued || result.status?.is_syncing),
      });
      setSyncLoading(Boolean(result.queued || result.status?.is_syncing));
      if (!result.queued && !result.status?.is_syncing) {
        setReloadToken(v => v + 1);
      }
    } catch (e: any) {
      setSyncError(e?.message || "Redo sync failed");
      setSyncLoading(false);
    }
  };

  const changeStylesDates = (label: string, start: string, end: string) => {
    setStylesPreset(label);
    setStylesStart(start);
    setStylesEnd(end);
  };
  const changeReasonsDates = (label: string, start: string, end: string) => {
    setReasonsPreset(label);
    setReasonsStart(start);
    setReasonsEnd(end);
  };
  const changeByStyleDates = (label: string, start: string, end: string) => {
    setByStylePreset(label);
    setByStyleStart(start);
    setByStyleEnd(end);
  };
  const changeAnalyticsDates = (label: string, start: string, end: string) => {
    setGlobalPreset(label);
    setGlobalStart(start);
    setGlobalEnd(end);
    changeStylesDates(label, start, end);
    changeReasonsDates(label, start, end);
    changeByStyleDates(label, start, end);
  };

  const applyGlobalPreset = (label: string, days: number) => {
    const start = daysAgoISO(days - 1);
    const end = todayISO();
    changeAnalyticsDates(label, start, end);
    setRedoReturnPreset(label);
    setRedoReturnStart(start);
    setRedoReturnEnd(end);
  };

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const range = params.get("range");
    if (range === "90d" && appliedUrlRangeRef.current !== location.search) {
      appliedUrlRangeRef.current = location.search;
      applyGlobalPreset("90d", 90);
      setActiveTab("returns");
    }
  }, [location.search]);

  const handleExportCSV = () => {
    if (!canExport) return;
    if (!byStyleData?.by_style?.length) return;

    const csvRows = [
      ["Style", "Return Date", "Order ID", "Order Number", "Product Name", "Quantity", "Price", "Currency", "Customer Email", "SKU", "Size", "Reason", "Status"]
    ];

    byStyleData.by_style.forEach(group => {
      group.details.forEach(item => {
        csvRows.push([
          group.style,
          item.date,
          item.order_id || item.return_id,
          item.order_number,
          item.product_name || "",
          item.quantity != null ? String(item.quantity) : "",
          item.price != null ? String(item.price) : "",
          item.currency || "",
          item.customer_email || "",
          item.sku,
          item.size,
          item.reason,
          item.status
        ]);
      });
    });

    const csvContent = csvRows.map(e => e.map(val => `"${String(val || "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `returns_report_${byStyleData.start_date}_to_${byStyleData.end_date}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const formatTimePreset = (dateStr: string | null | undefined) => {
    if (!dateStr) return "Never synced";
    try {
      const date = new Date(dateStr);
      return date.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      });
    } catch {
      return "Never synced";
    }
  };

  const redoSyncTime = useMemo(() => formatTimePreset(syncStatus?.last_sync_at), [syncStatus?.last_sync_at]);
  const manualSheetSyncTime = useMemo(
    () => manualSheetLoadedAt
      ? manualSheetLoadedAt.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      })
      : (manualSheetError ? "Connection error" : "Not loaded"),
    [manualSheetLoadedAt, manualSheetError]
  );

  interface ConnectionSheetSection {
    id: "returns_by_style" | "redo_logs" | "manual_returns" | "return_analysis";
    title: string;
    tabLabel: string;
    subTabs?: { id: string; label: string }[];
    activeTabId?: string;
    onTabChange?: (id: string) => void;
    headers: string[];
    connection: string[];
    updatedAt: string;
    sourceUrl?: string;
  }

  const sections = useMemo<ConnectionSheetSection[]>(() => {
    const baseSections: ConnectionSheetSection[] = [
      {
        id: "returns_by_style",
        title: "Returns by Style",
        tabLabel: "Returns",
        headers: [
          "Style", "# Returns", "Last Return", "Details",
          "Date", "Order ID", "Order #", "Product",
          "SKU", "Size", "Qty", "Price",
          "Currency", "Email", "Reason", "Status"
        ],
        connection: [
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Dashboard UI",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API",
          "Redo Returns API"
        ],
        updatedAt: redoSyncTime,
      },
      {
        id: "redo_logs",
        title: "Redo Return Logs",
        tabLabel: "Redo Return",
        headers: REDO_RETURN_COLUMNS.map(col => col.label),
        connection: REDO_RETURN_COLUMNS.map(col => col.key === "image" ? "data.db Product Images" : "Redo Returns API"),
        updatedAt: redoSyncTime,
      }
    ];

    if (manualSheetMeta?.headers?.length) {
      baseSections.push({
        id: "manual_returns",
        title: "Manual Returns Google Sheet",
        tabLabel: "Manual Returns",
        headers: manualSheetMeta.headers,
        connection: manualSheetMeta.headers.map(() => "Google Sheets API"),
        updatedAt: manualSheetSyncTime,
      });
    } else {
      baseSections.push({
        id: "manual_returns",
        title: "Manual Returns Google Sheet",
        tabLabel: "Manual Returns",
        headers: ["Spreadsheet", "Sheet Tab", "Rows", "Status"],
        connection: ["Google Sheets API", "Google Sheets API", "Google Sheets API", "Google Sheets API"],
        updatedAt: manualSheetSyncTime,
      });
    }

    baseSections.push({
      id: "return_analysis",
      title: "Return Analysis Google Sheet",
      tabLabel: "Return Analysis",
      headers: ["Vendor & Style Performance"],
      connection: ["Google Sheets API"],
      updatedAt: "Live cached source",
      sourceUrl: RETURN_ANALYSIS_SHEET_URL,
    });

    return baseSections.filter(section =>
      (section.id !== "returns_by_style" || (canViewMain && tabOn("connection_returns"))) &&
      (section.id !== "redo_logs" || (canViewRedo && tabOn("connection_redo"))) &&
      (section.id !== "manual_returns" || (canViewManual && tabOn("connection_manual"))) &&
      (section.id !== "return_analysis" || (canViewAnalysis && tabOn("connection_analysis"))));
  }, [redoSyncTime, manualSheetMeta, manualSheetSyncTime, canViewMain, canViewRedo, canViewManual, canViewAnalysis, tabOn]);
  const activeConnectionSheetSection = sections.find(sec => sec.id === connectionSheetView) ?? sections[0];

  return (
    <PageLoadingBoundary skeletonKey="returns" name="Returns" loading={activeTab === "returns" && !byStyleData && !topStylesData && !topReasonsData && isAnyLoading} error={!!(byStyleError || topStylesError || topReasonsError)} scope="page" tab={activeTab}>
      <div className="w-full max-w-none p-6 space-y-6">

        {/* ── Page Header (styled matching SEO Page) ── */}
        {/* Portalled controls and Returns Health leave this row empty; exclude it from sibling spacing. */}
        <div hidden={hideLocalHeader} className={`${hideLocalHeader ? "hidden" : "flex"} flex-col md:flex-row md:items-center justify-between gap-4`}>
          <OrdersPageTitle><div>
            <PanelTitle className="text-xl font-bold flex items-center gap-2 text-dark-text">
              <RotateCcw size={20} className="text-indigo-400" />
              {returnsUi.general.display_name}
            </PanelTitle>
            <p className="text-xs text-dark-text3 mt-0.5">
              Live return analytics powered by Redo · Merchandising
            </p>
          </div></OrdersPageTitle>

          <OrdersToolbar>
            {(activeTab === "returns" || activeTab === "redo_return") && (
              <FilterToolbar
                {...(activeTab === "returns" ? analyticsDateControls(globalPreset, globalStart, globalEnd, changeAnalyticsDates, "Returns analytics date range") : undefined)}
                actions={<>
                  {activeTab === "redo_return" && activeTools.filter && <ReturnDateFilter
                    preset={redoReturnPreset === "24h" ? "today" : redoReturnPreset as ReturnDatePreset}
                    range={{ start: redoReturnStart, end: redoReturnEnd }} today={redoToday} timezone={redoTimezone}
                    onChange={(preset, range) => { setRedoReturnPreset(preset); setRedoReturnStart(range.start); setRedoReturnEnd(range.end); }}
                  />}
                  {activeTools.show_sync && !syncStatus?.has_data && (
                    <button
                      onClick={() => handleSyncRedo(true)}
                      disabled={!canSync || syncLoading}
                      className="flex items-center gap-1.5 bg-dark-bg2 hover:bg-dark-bg3 border border-dark-border rounded-lg px-2.5 py-1 text-[11px] font-semibold text-dark-text2 transition disabled:opacity-60"
                      title="Force full 90-day Redo sync"
                    >
                      90d Full
                    </button>
                  )}

                  {canCustomizeReturns && <button type="button" onClick={() => setCustomizeOpen(true)} className="btn-secondary inline-flex h-9 items-center gap-2 px-3 text-xs font-semibold"><Settings2 size={14} />Customize</button>}
                </>}
                refresh={activeTools.show_sync ? { onRefresh: () => handleSyncRedo(false), refreshing: syncLoading, disabled: !canSync, label: "Sync", busyLabel: "Syncing", title: "Sync selected Redo date range and return reasons" } : undefined}
              />
            )}
            {activeTab && activeTab !== "returns" && activeTab !== "redo_return" && activeTab !== "returns_health" && canCustomizeReturns && <div className="ml-auto flex flex-wrap items-center gap-2">
              {activeTab === "manual_returns" && <div id="manual-returns-header-actions" />}
              {activeTab === "return_analysis" && <div id="return-analysis-header-actions" />}
              <button type="button" onClick={() => setCustomizeOpen(true)} className="btn-secondary inline-flex h-9 items-center gap-2 px-3 text-xs font-semibold"><Settings2 size={14} />Customize</button>
            </div>}
          </OrdersToolbar>
        </div>

        {activeTab === "returns" && (syncStatus?.is_syncing || syncError || syncStatus?.sync_error) && (
          <div className="flex flex-wrap items-center gap-2 text-[10px] text-dark-text3">
            {syncStatus?.is_syncing && <span className="text-indigo-300">Sync running...</span>}
            {(syncError || syncStatus?.sync_error) && <span className="text-red-400">{syncError || syncStatus?.sync_error}</span>}
          </div>
        )}

        {/* Tabs share one permission-filtered source for controls and content. */}
        {!inPanel && <div className="flex gap-1 border-b border-dark-border pb-0">
          {tabs.map(tab => <button key={tab.id} onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${activeTab === tab.id
              ? "bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px"
              : "text-dark-text3 hover:text-dark-text2"}`}>
            {tab.label}
          </button>)}
        </div>}
        {!activeTab && <div className="p-6 text-xs text-dark-text3">No Returns tabs are shared with your account.</div>}

        {activeTab === "returns" ? (
          /* RETURNS TAB CONTENT */
          <div className="space-y-6">
            {/* KPI Strip */}
            <KpiStrip
              topStylesData={topStylesData}
              byStyleData={byStyleData}
              loading={isAnyLoading}
            />

            {/* Row 1: Top Styles (50%) + Top Reasons (50%) */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <TopStylesCard
                data={topStylesData}
                loading={topStylesLoading}
                error={topStylesError}
                dateFilter={<TemplateDateControls {...analyticsDateControls(stylesPreset, stylesStart, stylesEnd, changeStylesDates, "Returned styles date range")} />}
              />
              <TopReasonsCard
                data={topReasonsData}
                loading={topReasonsLoading}
                error={topReasonsError}
                dateFilter={<TemplateDateControls {...analyticsDateControls(reasonsPreset, reasonsStart, reasonsEnd, changeReasonsDates, "Return reasons date range")} />}
              />
            </div>

            {/* Row 2: Returns by Style Table (100%) */}
            <PC.Provider panelKey="returns" user={auth.user} baseVisibility resizable columnStyles={returnColumnStyles} onColumnStyleChange={(id, patch) => setReturnColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }))}>
              <ByStyleTable
                data={byStyleData}
                loading={byStyleLoading}
                error={byStyleError}
                dateFilter={<TemplateDateControls {...analyticsDateControls(byStylePreset, byStyleStart, byStyleEnd, changeByStyleDates, "Returns by style date range")} />}
                onExportCSV={handleExportCSV}
                canExport={canExport && activeTools.show_export}
                canOpenDetails={canDetails || auth.canEdit("returns")}
                canCustomize={auth.canEdit("returns")}
                showSearch={activeTools.search}
                showFilters={activeTools.filter}
                showColumns={activeTools.columns}
              />
            </PC.Provider>
          </div>
        ) : activeTab === "redo_return" ? (
          <div className="space-y-4">
            <RedoReturnTab
              canOpenImage={canViewRedo && canFeature("redo_image")}
              canManageColumns={canViewRedo && canFeature("redo_columns") && activeTools.columns}
              canExport={canViewRedo && canFeature("redo_export") && activeTools.show_export}
              data={redoReturnData}
              loading={redoReturnLoading}
              error={redoReturnError}
              customizationKey="returns.redo"
              canCustomize={auth.canEdit("returns")}
              showSearch={activeTools.search}
              showColumns={activeTools.columns}
            />
          </div>
        ) : activeTab === "manual_returns" ? (
          <ManualReturnsQueue
            canEdit={canViewManual && canFeature("manual_edit") && auth.canEdit("returns")}
            canOpenImage={canViewManual && canFeature("manual_image")}
            canRefresh={canViewManual && canFeature("manual_refresh") && activeTools.show_sync}
            canManageColumns={canViewManual && canFeature("manual_columns") && activeTools.columns}
            showSearch={activeTools.search}
            showFilters={activeTools.filter}
            sourceEditor={
              <LazyPane label="template sheet page"><TemplateSheetPage
                canEditSheet={canViewManual && canFeature("manual_edit")}
                canViewImage={canViewManual && canFeature("manual_image")}
                canRefresh={canViewManual && canFeature("manual_refresh")}
                canManageColumns={canViewManual && canFeature("manual_columns")}
                auth={auth}
                sheetApi={api.manualReturnsSheet}
                editSection="returns"
                embedded
                showHeader
                showInternalTabs={false}
                headerActionsPortalId="manual-returns-header-actions"
                copy={{
                  title: "Manual Returns",
                  description: "Manual returns tracker - live bidirectional sync with Google Sheets",
                  connectionSheetTitle: "Manual Returns Connection Sheet",
                  connectionSubtitle: "Manual Returns Sheet Connection",
                  connectionLinkLabel: "Manual Returns Sheet Link:",
                  connectionDescription:
                    "Pulls manual return tracking rows directly from the connected Google Sheet. Edits saved here are pushed immediately to Google Sheets, and polling brings sheet edits back into the dashboard.",
                  usedIn: ["Returns Dashboard", "Manual Returns Tab", "Bidirectional Sync"],
                  configEnvName: "MANUAL_RETURNS_SHEET_URL",
                  lightboxFilename: "manual-returns-sheet-image",
                }}
              /></LazyPane>
            }
          />
        ) : activeTab === "returns_health" ? (
          <HealthDashboard kind="returns" skeletonKey="returns_health" title="Returns Health" sheetName="Grok Returns sheet" embedded />
        ) : activeTab === "return_analysis" ? (
          <LazyPane label="return analysis page"><ReturnAnalysisPage embedded headerActionsPortalId="return-analysis-header-actions"
            canViewDetails={canViewAnalysis && canFeature("analysis_details")}
            canViewImage={canViewAnalysis && canFeature("analysis_image")}
            canManageColumns={canViewAnalysis && canFeature("analysis_columns") && activeTools.columns}
            canExport={canViewAnalysis && canFeature("analysis_export") && activeTools.show_export}
            canRefresh={canViewAnalysis && canFeature("analysis_refresh") && activeTools.show_sync}
            canAssign={canAssignAnalysis}
            showSearch={activeTools.search}
            showFilters={activeTools.filter}
          /></LazyPane>
        ) : activeTab === "connection_sheet" ? (
          /* CONNECTION SHEET TAB CONTENT */
          <div className="space-y-6 mt-1">
            <style>{`
            .connection-sheet-table th {
              border-bottom: 1px solid rgba(255,255,255,0.05);
            }
            .connection-sheet-table td {
              border-bottom: 1px solid rgba(255,255,255,0.05);
            }
            .connection-sheet-table tr:last-child td {
              border-bottom: none;
            }
          `}</style>

            {activeConnectionSheetSection && (
              <div className="card p-0 border-dark-border overflow-hidden">
                {/* Header Banner */}
                <div className="bg-dark-bg2/90 border-b border-dark-border px-5 py-3.5 flex flex-col gap-3 select-none md:flex-row md:items-center md:justify-between">
                  <div className="flex items-center gap-2">
                    <Shield size={14} className="text-indigo-400" />
                    <h4 className="text-xs font-bold text-dark-text">{activeConnectionSheetSection.title}</h4>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {sections.map(sec => (
                      <button
                        key={sec.id}
                        type="button"
                        onClick={() => setConnectionSheetView(sec.id)}
                        className={`rounded-md border px-3 py-1.5 text-[11px] font-semibold transition-colors ${activeConnectionSheetSection.id === sec.id
                          ? "border-indigo-400/60 bg-indigo-500/15 text-indigo-200"
                          : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text2"
                          }`}
                      >
                        {sec.tabLabel}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Grid / Table */}
                <div className="overflow-x-auto custom-scrollbar">
                  <ColorableTable id="ReturnsPage-3"><table className="w-full text-left border-collapse text-xs connection-sheet-table">
                    <thead>
                      <tr className="bg-dark-bg2">
                        <th className="py-2.5 px-2 font-semibold text-dark-text3 uppercase tracking-wider w-36 select-none border-r border-dark-border bg-dark-bg2">
                          Column
                        </th>
                        {activeConnectionSheetSection.headers.map((h) => (
                          <th key={h} className="py-2.5 px-2 font-semibold text-dark-text3 uppercase tracking-wider min-w-[130px] whitespace-nowrap">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="hover:bg-dark-bg3/50 transition-colors duration-150 h-10">
                        <td className="py-2 px-2 font-bold text-dark-text select-none border-r border-dark-border/50 bg-dark-bg2/40">
                          Connection
                        </td>
                        {activeConnectionSheetSection.connection.map((conn, idx) => {
                          const match = conn.match(/^([^(]+)(?:\(([^)]+)\))?$/);
                          const main = match ? match[1].trim() : conn;
                          const sub = match && match[2] ? match[2].trim() : null;
                          return (
                            <td key={idx} className="py-2 px-2 whitespace-nowrap">
                              <div className="flex flex-col gap-0.5">
                                <span className="text-dark-text2 font-semibold">{main}</span>
                                {sub && (
                                  <span className="text-[10px] text-dark-text3 font-medium opacity-85 leading-tight">
                                    {sub}
                                  </span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                      <tr className="hover:bg-dark-bg3/50 transition-colors duration-150 h-10">
                        <td className="py-2 px-2 font-bold text-dark-text select-none border-r border-dark-border/50 bg-dark-bg2/40">
                          Updated At
                        </td>
                        {activeConnectionSheetSection.headers.map((_, idx) => (
                          <td key={idx} className="py-2 px-2 text-dark-text2 whitespace-nowrap">
                            {activeConnectionSheetSection.updatedAt}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table></ColorableTable>
                </div>
                {activeConnectionSheetSection.sourceUrl && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-dark-border px-5 py-3.5 text-xs">
                    <span className="text-dark-text3">Google Sheet URL</span>
                    <a href={activeConnectionSheetSection.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-indigo-400 hover:text-indigo-300 hover:underline">Open Return Analysis Sheet <ExternalLink size={11} /></a>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : activeTab === "connections" ? (
          /* CONNECTIONS TAB CONTENT (styled matching SEO Page) */
          <div className="space-y-4">
            <SectionCustomizationWorkspace sectionKey="returns" />
            {false && <><div className="flex items-center gap-2 mb-5">
              <CheckCircle2 size={14} className="text-emerald-400" />
              <span className="text-xs text-dark-text3">3 connections</span>
            </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="card border-dark-border hover:border-indigo-500/30 transition-all">
                  <div className="flex items-start gap-3 mb-4">
                    <div className="w-9 h-9 rounded-lg flex items-center justify-center border bg-indigo-500/10 text-indigo-300 border-indigo-500/20 shrink-0">
                      <RotateCcw size={16} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-xs font-bold text-dark-text truncate">Redo Returns API</h4>
                        {connectionLoading ? (
                          <span className="text-[10px] text-dark-text3 shrink-0">Checking...</span>
                        ) : connectionInfo?.status === "connected" ? (
                          <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2.5 py-0.5 rounded-full font-bold shrink-0">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                            Connected
                          </div>
                        ) : (
                          <div className="flex items-center gap-1 bg-red-500/10 text-red-400 border border-red-500/20 text-[9px] px-2.5 py-0.5 rounded-full font-bold shrink-0">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                            Not Configured
                          </div>
                        )}
                      </div>
                      <p className="text-[11px] text-dark-text3">Returns Integration API</p>
                    </div>
                  </div>
                  <p className="text-xs text-dark-text3 mb-4 leading-relaxed">
                    Synchronizes returns from the Redo platform. Used to analyze top returned styles, return reasons, and inspect specific items returned.
                  </p>
                  <div className="mb-4">
                    <div className="text-[11px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">
                        Returns Dashboard
                      </span>
                    </div>
                  </div>
                  <div className="border-t border-dark-border/40 pt-3 space-y-2 text-xs">
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">Base URL:</span>
                      <span className="text-dark-text2 font-semibold text-right break-all">{connectionInfo?.base_url || "https://api.getredo.com/v2.2"}</span>
                    </div>
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">Store ID:</span>
                      <span className="text-dark-text2 font-semibold font-mono text-[10px] text-right break-all">{connectionInfo?.store_id || "—"}</span>
                    </div>
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">API Token:</span>
                      <span className="text-dark-text2 font-semibold text-right">
                        {connectionInfo?.token_configured ? "Configured (Secret)" : "Not Configured"}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="card border-dark-border hover:border-indigo-500/30 transition-all">
                  <div className="flex items-start gap-3 mb-4">
                    <div className="w-9 h-9 rounded-lg flex items-center justify-center border bg-emerald-500/10 text-emerald-300 border-emerald-500/20 shrink-0">
                      <FileText size={16} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-xs font-bold text-dark-text truncate">Manual Returns Google Sheet</h4>
                        <div className={`flex items-center gap-1 border text-[9px] px-2.5 py-0.5 rounded-full font-bold shrink-0 ${manualSheetError
                          ? "bg-red-500/10 text-red-400 border-red-500/20"
                          : "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                          }`}>
                          <span className="w-1.5 h-1.5 rounded-full bg-current" />
                          {manualSheetError ? "Read Error" : "Configured"}
                        </div>
                      </div>
                      <p className="text-[11px] text-dark-text3">Google Sheets API</p>
                    </div>
                  </div>
                  <p className="text-xs text-dark-text3 mb-4 leading-relaxed">
                    Powers the editable Manual Returns tab. Dashboard edits write to Google Sheets, and sheet edits are pulled back through polling.
                  </p>
                  <div className="mb-4">
                    <div className="text-[11px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">
                        Manual Returns
                      </span>
                      <span className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">
                        Bidirectional Sync
                      </span>
                    </div>
                  </div>
                  <div className="border-t border-dark-border/40 pt-3 space-y-2 text-xs">
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">Sheet:</span>
                      <a
                        href={`https://docs.google.com/spreadsheets/d/${manualSheetMeta?.spreadsheet_id || "1rQEsnBgiHXPusQo0RQPQp3Kk0I2s5jsZQeJXfaiqxrY"}/edit#gid=96362075`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-emerald-400 hover:text-emerald-300 font-semibold inline-flex items-center gap-1 underline"
                      >
                        Open <ExternalLink size={10} />
                      </a>
                    </div>
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">Spreadsheet ID:</span>
                      <span className="text-dark-text2 font-semibold font-mono text-[10px] text-right truncate max-w-[220px]">
                        {manualSheetMeta?.spreadsheet_id || "1rQEsnBgiHXPusQo0RQPQp3Kk0I2s5jsZQeJXfaiqxrY"}
                      </span>
                    </div>
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">Sheet Tab:</span>
                      <span className="text-dark-text2 font-semibold text-right">{manualSheetMeta?.sheet_name || "MANUAL RETURNS"}</span>
                    </div>
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-dark-text3">Config env:</span>
                      <span className="text-dark-text2 font-semibold font-mono text-right">MANUAL_RETURNS_SHEET_URL</span>
                    </div>
                    {manualSheetError && (
                      <div className="flex justify-between items-start gap-3">
                        <span className="text-dark-text3">Status:</span>
                        <span className="text-red-400 font-semibold text-right">{manualSheetError}</span>
                      </div>
                    )}
                  </div>
                </div>
                <div className="card border-dark-border hover:border-indigo-500/30 transition-all">
                  <div className="mb-4 flex items-start gap-3"><div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-indigo-500/20 bg-indigo-500/10 text-indigo-300"><BarChart2 size={16} /></div><div className="min-w-0 flex-1"><div className="flex items-center justify-between gap-2"><h4 className="truncate text-xs font-bold text-dark-text">Return Analysis Google Sheet</h4><span className="flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-0.5 text-[9px] font-bold text-emerald-400"><span className="h-1.5 w-1.5 rounded-full bg-current" />Configured</span></div><p className="text-[11px] text-dark-text3">Google Sheets API</p></div></div>
                  <p className="mb-4 text-xs leading-relaxed text-dark-text3">Powers the Vendor and Style Performance analysis available in the Return Analysis tab.</p>
                  <div className="mb-4"><div className="mb-2 text-[11px] uppercase tracking-wider text-dark-text3">Used In</div><span className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">Return Analysis</span></div>
                  <div className="space-y-2 border-t border-dark-border/40 pt-3 text-xs"><div className="flex items-center justify-between gap-3"><span className="text-dark-text3">Sheet:</span><a href={RETURN_ANALYSIS_SHEET_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-indigo-400 underline hover:text-indigo-300">Open <ExternalLink size={10} /></a></div><div className="flex items-center justify-between gap-3"><span className="text-dark-text3">Spreadsheet ID:</span><span className="max-w-[220px] truncate text-right font-mono text-[10px] font-semibold text-dark-text2">1OuRT1i5MgsxXNiJ9WTbAmkWwmhL1hTq8yvya8VPRrvs</span></div></div>
                </div>
              </div></>}
          </div>
        ) : null}
        <DashboardCustomizationModal
          open={customizeOpen}
          config={returnsUi}
          definition={sectionCustomization.customization}
          availableTabs={permittedTabs.map(tab => ({ key: tab.id, label: returnsUi.tab_labels[tab.id] || tab.label }))}
          saving={customization.saving}
          onClose={() => setCustomizeOpen(false)}
          onSave={customization.save}
          onReset={customization.reset}
        />
      </div>
    </PageLoadingBoundary>
  );
}
