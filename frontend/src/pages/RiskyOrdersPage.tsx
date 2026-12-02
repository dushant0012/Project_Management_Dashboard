import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar, calendarDateFilters } from "../components/custom-pages/Filters";
import { matchesTableDateRange } from "../lib/tableDateRange";
import { PinnableTable } from "../components/table/PinnableTable";
import { OrdersFilters } from "../components/orders/OrdersToolbar";
import ProductErrorDetailModal from "../components/products/ProductErrorDetailModal";
import RecordTools from "../components/record-tools/RecordTools";
import ProductSelect from "../components/products/ProductSelect";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import type { PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import { Plus, ChevronLeft } from "lucide-react";
import ColorableTable from "../components/table/ColorableTable";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import "../components/table/productTableView.css";
import { orderTools } from "../components/record-tools/model";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrderRecordSurface } from "../components/orders/OrderRecordSurface";
import { OrdersToolbar, OrdersPageTitle } from "../components/orders/OrdersToolbar";
import { TableLoadingBoundary } from "../components/ui/TableLoadingBoundary";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { SkTable } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { PageOverlay } from "../components/ui/PageOverlay";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Clock,
  ChevronRight,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Info,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import WorkOrderPanel from "../components/workorders/WorkOrderPanel";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";

export type RiskyOrderRow = {
  id: string;
  sheet_row: number;
  values: string[];
  date_flagged: string;
  order_number: string;
  customer: string;
  risk_level: string;
  why_flagged: string;
  warning_signs: string;
  review_items: string;
  order_value: string;
  review_status: string;
  reviewer_notes: string;
  resolution_date: string;
};

type SheetColumn = {
  name: string;
  col_index: number;
  letter: string;
};

export type RiskyOrdersPayload = {
  spreadsheet_id: string;
  sheet_gid: number;
  sheet_name: string;
  sheet_url: string;
  range: string;
  headers: string[];
  columns: SheetColumn[];
  rows: RiskyOrderRow[];
  summary: {
    total: number;
    pending_review: number;
    high_risk: number;
    risk_counts: Record<string, number>;
    status_counts: Record<string, number>;
  };
  fetched_at: string;
  last_sync_at: string;
};

type TabKey = "overview" | "connection_sheet" | "connection";

const RISK_LEVEL_OPTIONS = ["Low", "Medium", "High", "Critical"];

const REVIEW_STATUS_OPTIONS = [
  "Pending review",
  "In review",
  "Approved",
  "Hold shipment",
  "Cancelled",
  "Resolved",
];

const EXPECTED_HEADERS = [
  "Date Flagged",
  "Order #",
  "Customer",
  "Risk Level",
  "Why it was flagged",
  "Warning signs",
  "What we should review",
  "Order value",
  "Review status",
  "Reviewer notes",
  "Resolution date",
];

function formatDateTime(value: string | null | undefined) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function normalize(value: string | null | undefined) {
  return String(value || "").trim();
}

function riskTone(value: string) {
  const v = value.toLowerCase();
  if (v.includes("critical") || v.includes("high")) return "border-rose-500/25 bg-rose-500/10 text-rose-300";
  if (v.includes("medium")) return "border-amber-500/25 bg-amber-500/10 text-amber-300";
  if (v.includes("low")) return "border-emerald-500/25 bg-emerald-500/10 text-emerald-300";
  return "border-dark-border bg-dark-bg3 text-dark-text3";
}

function statusTone(value: string) {
  const v = value.toLowerCase();
  if (!v || v.includes("pending")) return "border-indigo-500/25 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300";
  if (v.includes("hold") || v.includes("cancel")) return "border-rose-500/25 bg-rose-500/10 text-rose-300";
  if (v.includes("resolved") || v.includes("approved")) return "border-emerald-500/25 bg-emerald-500/10 text-emerald-300";
  return "border-dark-border bg-dark-bg3 text-dark-text2";
}

function parseMoney(value: string) {
  const n = Number(value.replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function columnIndex(data: RiskyOrdersPayload | null, header: string) {
  const idx = data?.headers.findIndex(h => h.trim().toLowerCase() === header.toLowerCase()) ?? -1;
  return idx >= 0 ? idx : EXPECTED_HEADERS.indexOf(header);
}

function RiskBadge({ value }: { value: string }) {
  return (
    <span className={`inline-flex rounded-md border px-2 py-0.5 text-[10px] font-bold ${riskTone(value)}`}>
      {value || "Unspecified"}
    </span>
  );
}

function StatusBadge({ value }: { value: string }) {
  return (
    <span className={`inline-flex rounded-md border px-2 py-0.5 text-[10px] font-bold ${statusTone(value)}`}>
      {value || "Pending review"}
    </span>
  );
}

function uniqueOptions(options: string[], value: string, fallback: string) {
  const current = value || fallback;
  return Array.from(new Set([current, ...options].filter(Boolean)));
}

function RiskLevelSelect({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  const current = value || "Low";
  return (
    <ProductSelect
      value={current}
      disabled={disabled}
      onChange={e => onChange(e.target.value)}
      className={`max-w-[112px] rounded-md border px-2 py-1 text-[10px] font-bold outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${riskTone(current)}`}
    >
      {uniqueOptions(RISK_LEVEL_OPTIONS, current, "Low").map(option => <option key={option} value={option}>{option}</option>)}
    </ProductSelect>
  );
}

function ReviewStatusSelect({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  const current = value || "Pending review";
  return (
    <ProductSelect
      value={current}
      disabled={disabled}
      onChange={e => onChange(e.target.value)}
      className={`max-w-[132px] cursor-pointer rounded-md border px-2 py-1 text-[10px] font-semibold outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-60 [&>option]:bg-white [&>option]:text-slate-800 dark:[&>option]:bg-dark-bg2 dark:[&>option]:text-dark-text ${statusTone(current)}`}
    >
      {uniqueOptions(REVIEW_STATUS_OPTIONS, current, "Pending review").map(option => <option key={option} value={option}>{option}</option>)}
    </ProductSelect>
  );
}

function riskyOrderWorkItemId(order: RiskyOrderRow) {
  return `Risky Order: ${order.order_number || `Row ${order.sheet_row}`}`;
}

function riskyOrderWorkDescription(order: RiskyOrderRow) {
  return [
    `Create a risky order review task for order #${order.order_number || order.sheet_row}.`,
    order.customer ? `Customer: ${order.customer}` : "",
    order.risk_level ? `Risk level: ${order.risk_level}` : "",
    order.order_value ? `Order value: ${order.order_value}` : "",
    order.review_status ? `Review status: ${order.review_status}` : "",
    order.why_flagged ? `Why flagged: ${order.why_flagged}` : "",
    order.warning_signs ? `Warning signs: ${order.warning_signs}` : "",
    order.review_items ? `Review needed: ${order.review_items}` : "",
  ].filter(Boolean).join("\n");
}

export function RiskyOrderModal({
  embedded = false,
  order,
  data,
  canEdit,
  saving,
  onClose,
  onSave,
  canUseFeature = () => true,
  position = 1, total = 1, onPrevious, onNext, selectedTab, onTabChange,
}: {
  position?: number; total?: number; onPrevious?: () => void; onNext?: () => void; selectedTab?: string; onTabChange?: (tab: string) => void;
  embedded?: boolean;
  order: RiskyOrderRow;
  data: RiskyOrdersPayload | null;
  canEdit: boolean;
  saving: boolean;
  onClose: () => void;
  onSave: (header: string, value: string, canContinue?: () => boolean) => Promise<void>;
  canUseFeature?: (name: string) => boolean;
}) {
  const [status, setStatus] = useState(order.review_status || "Pending review");
  const [notes, setNotes] = useState(order.reviewer_notes || "");
  const [resolutionDate, setResolutionDate] = useState(order.resolution_date || "");
  const dirty = status !== (order.review_status || "Pending review") || notes !== (order.reviewer_notes || "") || resolutionDate !== (order.resolution_date || "");
  const [showWorkPanel, setShowWorkPanel] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const editScope = useMemo(() => ({ canEdit }), [canEdit, order.sheet_row]);
  const liveEditRef = useRef(editScope);
  liveEditRef.current = editScope;
  const featureRef = useRef(canUseFeature);
  featureRef.current = canUseFeature;
  const mountedRef = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const canWork = canUseFeature("work");
  useEffect(() => { if (!canWork) setShowWorkPanel(false); }, [canWork]);
  const beginSave = () => () => mountedRef.current && liveEditRef.current === editScope && editScope.canEdit;

  useEffect(() => {
    setStatus(order.review_status || "Pending review");
    setNotes(order.reviewer_notes || "");
    setResolutionDate(order.resolution_date || "");
  }, [order]);

  const workItemId = riskyOrderWorkItemId(order);
  const workDescription = riskyOrderWorkDescription(order);

  const saveReview = async () => {
    const canContinue = beginSave();
    if (!canContinue()) return;
    setReviewError("");
    try {
      await onSave("Review status", status, canContinue);
      if (!canContinue()) return;
      await onSave("Reviewer notes", notes, canContinue);
      if (!canContinue()) return;
      await onSave("Resolution date", resolutionDate, canContinue);
    } catch (error: any) { if (mountedRef.current) setReviewError(error?.message || "Could not save this review."); }
  };

  const info = <>
    {reviewError && <p role="alert" className="rounded-lg border border-red-300 p-3 text-xs text-red-600">{reviewError}</p>}
    <div className={`flex min-w-0 flex-col gap-4 ${canWork && showWorkPanel ? "lg:flex-row" : ""}`}>
        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 custom-scrollbar sm:p-5 lg:grid-cols-[minmax(0,1fr)_minmax(260px,320px)]">
          <div className="space-y-4">

            <section className="rounded-xl border border-dark-border bg-dark-bg p-4">
              <div className="mb-3 text-xs font-bold text-dark-text">Sheet Row Values</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {(data?.headers || EXPECTED_HEADERS).map((header, idx) => ({ header, idx })).filter(({ header }) => !["Review status", "Reviewer notes", "Resolution date"].includes(header)).map(({ header, idx }) => (
                  <div key={header || idx} className="rounded-lg border border-dark-border/60 bg-dark-bg2 px-3 py-2">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-dark-text3">{header || `Column ${idx + 1}`}</div>
                    {header === "Risk Level" ? (
                      <RiskLevelSelect
                        value={order.risk_level}
                        disabled={!canEdit || saving}
                        onChange={value => { const canContinue = beginSave(); if (canContinue()) void onSave("Risk Level", value, canContinue).catch(error => { if (mountedRef.current) setReviewError(error?.message || "Could not save risk level."); }); }}
                      />
                    ) : (
                      <div className="break-words text-xs font-semibold text-dark-text2">{order.values?.[idx] || "-"}</div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>

          <aside className="space-y-4">

            <section className="rounded-xl border border-dark-border bg-dark-bg p-4">
              <div className="mb-3 text-xs font-bold text-dark-text">Review</div>
              <label className="mb-3 block">
                <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-dark-text3">Review status</div>
                <ProductSelect
                  value={status}
                  disabled={!canEdit || saving}
                  onChange={e => setStatus(e.target.value)}
                  className="input-field w-full text-xs disabled:opacity-60"
                >
                  {REVIEW_STATUS_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                </ProductSelect>
              </label>
              <label className="mb-3 block">
                <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-dark-text3">Reviewer notes</div>
                <textarea
                  value={notes}
                  disabled={!canEdit || saving}
                  onChange={e => setNotes(e.target.value)}
                  className="input-field min-h-[120px] w-full resize-y text-xs disabled:opacity-60"
                  placeholder="Add review notes..."
                />
              </label>
              <label className="block">
                <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-dark-text3">Resolution date</div>
                <input
                  value={resolutionDate}
                  disabled={!canEdit || saving}
                  onChange={e => setResolutionDate(e.target.value)}
                  className="input-field w-full text-xs disabled:opacity-60"
                  placeholder="YYYY-MM-DD"
                />
              </label>
              <button
                type="button"
                onClick={saveReview}
                disabled={!canEdit || saving}
                className="btn-primary mt-4 w-full justify-center text-xs disabled:opacity-60"
              >
                {saving ? "Saving..." : "Save Review"}
              </button>
            </section>
          </aside>
        </div>
          {canWork && showWorkPanel && (
            <div className="min-h-[520px] shrink-0 overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/20 lg:w-[400px]">
              <WorkOrderPanel
                key={order.sheet_row}
                canEdit={canUseFeature("work_actions")}
                itemId={workItemId}
                itemType="general"
                initialDescription={workDescription}
                titlePrefix="Risky Order Task: "
                onClose={() => setShowWorkPanel(false)}
                version={order.sheet_row}
              />
            </div>
          )}
    </div>
  </>;
  const tools = orderTools("risky-orders", order.order_number, order.values[(data?.headers || []).findIndex(header => /^(store|channel|shop)$/i.test(header.trim()))] || "", [order]);
  const badges = <div className="flex flex-wrap items-center gap-2"><RiskBadge value={order.risk_level} /><StatusBadge value={order.review_status} />{canWork && <button type="button" className="btn-secondary" onClick={() => setShowWorkPanel(value => !value)}>Work</button>}</div>;
  if (embedded) return <OrderRecordSurface embedded label="Risky Orders" tools={tools} title={`Order #${order.order_number || order.sheet_row}`} subtitle={order.customer || "Customer not listed"} onClose={onClose} headerExtra={badges}>{info}</OrderRecordSurface>;
  return <ProductErrorDetailModal issueKey={JSON.stringify(["risky-orders", data?.spreadsheet_id, order.sheet_row])}
    title={`Order #${order.order_number || order.sheet_row}`} content="" contextLabel="Risky Orders" canEdit={canEdit} onClose={onClose} badge={badges}
    selectedTab={selectedTab} onSelectedTabChange={onTabChange}
    navigation={<div className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg">
      <button type="button" aria-label="Previous risky order" title={dirty ? "Save review before moving to another order" : "Previous order"} disabled={!onPrevious || saving || dirty} onClick={onPrevious} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button>
      <span className="min-w-8 border-x border-dark-border px-2 text-center text-[11px] text-dark-text3" title={`${position} of ${total}`}>{position} / {total}</span>
      <button type="button" aria-label="Next risky order" title={dirty ? "Save review before moving to another order" : "Next order"} disabled={!onNext || saving || dirty} onClick={onNext} className="flex h-full w-8 items-center justify-center text-dark-text3 hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button>
    </div>}
    layoutKey="riskyOrders.modalSections.v1" sizeStorageKey="tdo.riskyOrders.dialogSize.v1"
    extraTabs={[{ key: "info", label: "Info", icon: <Info size={14} /> }]}
    trailingTabs={[{ key: "tools", label: "Add tool", icon: <Plus size={14} /> }]}
    renderExtraTab={tab => tab === "info" ? info : tab === "tools" ? <RecordTools context={tools} directAdd /> : null}
    footerContent={<span className="text-xs text-dark-text3">Use Save Review to save status, reviewer notes, and resolution date.</span>} />;
}

export default function RiskyOrdersPage({ auth }: { auth: any }) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "risky_orders");
  const canFeature = useCallback((name: string) => {
    if (!canUseDashboardFeature(dashboard, `can_feature_risky_${name}`, auth.user?.role, auth.sections?.risky_orders, dashboards)) return false;
    const visited = new Set<string>();
    let key: string | null | undefined = `can_feature_risky_${name}`;
    while (key) {
      if (visited.has(key) || !isDashboardTabOn(dashboards, "risky_orders", key.replace(/^can_feature_risky_/, ""))) return false;
      visited.add(key);
      const feature = dashboard?.features?.find(item => item.key === key);
      if (!feature) return false;
      key = feature.parent_key;
    }
    return true;
  }, [dashboard, dashboards, auth.user?.role, auth.sections?.risky_orders]);
  const canOverview = canFeature("overview");
  const canConnectionSheet = canFeature("connection_sheet");
  const canConnection = canFeature("connection");
  const canRead = canOverview || canConnectionSheet || canConnection;
  const canEdit = auth?.canEdit?.("risky_orders") === true && canFeature("edit_rows");
  const canRefresh = canRead && canFeature("refresh");
  const tabs = ([
    { key: "overview", label: "Sheet Data" },
    { key: "connection_sheet", label: "Connection Sheet" },
    { key: "connection", label: "Connection" },
  ] as { key: TabKey; label: string }[]).filter(item => canFeature(item.key));
  const [requestedTab, setTab] = useState<TabKey>("overview");
  const tab = tabs.some(item => item.key === requestedTab) ? requestedTab : tabs[0]?.key;
  const inPanel = useWorkspaceSubtabs(tabs, tab, key => setTab(key as never));
  useEffect(() => { if (tab && tab !== requestedTab) setTab(tab); }, [tab, requestedTab]);
  const readScope = useMemo(() => ({ canRead, metadata: !canOverview }), [canRead, canOverview, auth.user?.id]);
  const editScope = useMemo(() => ({ canEdit }), [canEdit, readScope, tab]);
  const refreshScope = useMemo(() => ({ canRefresh }), [canRefresh, readScope]);
  const liveRef = useRef({ readScope, editScope, refreshScope, tab, canFeature, selectedRow: null as number | null });
  const mountedRef = useRef(false);
  const loadVersionRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; loadVersionRef.current += 1; };
  }, []);
  const [loadedData, setLoadedData] = useState<{ scope: typeof readScope; payload: RiskyOrdersPayload } | null>(null);
  const data = loadedData?.scope === readScope ? loadedData.payload : null;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [flaggedRange, setFlaggedRange] = useState({ start: "", end: "" });
  const [columnStyles, setColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("riskyOrders.columnStyles", {});
  const updateColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  const [riskFilter, setRiskFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [modalTab, setModalTab] = useState("info");
  const [selectedOrder, setSelectedOrder] = useState<RiskyOrderRow | null>(null);
  liveRef.current = { readScope, editScope, refreshScope, tab, canFeature, selectedRow: selectedOrder?.sheet_row ?? null };
  const canNow = (name: string) => mountedRef.current && liveRef.current.canFeature(name);
  useEffect(() => {
    if (!canFeature("details") || tab !== "overview") setSelectedOrder(null);
  }, [canFeature, tab]);
  useEffect(() => { setSaving(false); }, [editScope, selectedOrder?.sheet_row]);

  const load = useCallback(async (force = false) => {
    const scope = liveRef.current.readScope;
    const refresh = liveRef.current.refreshScope;
    if (!mountedRef.current || !scope.canRead || (force && !refresh.canRefresh)) return;
    const version = ++loadVersionRef.current;
    const canContinue = () => mountedRef.current && liveRef.current.readScope === scope && loadVersionRef.current === version
      && (!force || (liveRef.current.refreshScope === refresh && refresh.canRefresh));
    if (force) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const payload = await api.riskyOrders.getData(force, scope.metadata) as RiskyOrdersPayload;
      if (!canContinue()) return;
      setLoadedData({ scope, payload });
      setSelectedOrder(current => current && liveRef.current.canFeature("details") && liveRef.current.tab === "overview"
        ? payload.rows?.find(row => row.sheet_row === current.sheet_row) || null : null);
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "Failed to load Risky Orders.");
    } finally {
      if (canContinue()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    setLoadedData(null);
    setSelectedOrder(null);
    setError("");
    setLoading(false);
    setRefreshing(false);
    if (readScope.canRead) void load();
  }, [readScope, load]);
  useEffect(() => {
    if (!canRefresh && refreshing) {
      setRefreshing(false);
      if (liveRef.current.readScope.canRead) void load(false);
    }
  }, [canRefresh, load]);

  const rows = data?.rows || [];
  const riskOptions = useMemo(() => Object.keys(data?.summary?.risk_counts || {}).sort(), [data]);
  const statusOptions = useMemo(() => Object.keys(data?.summary?.status_counts || {}).sort(), [data]);
  const totalValue = useMemo(() => rows.reduce((sum, row) => sum + parseMoney(row.order_value), 0), [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(row => {
      if (!matchesTableDateRange(row.date_flagged, flaggedRange)) return false;
      if (riskFilter !== "ALL" && (row.risk_level || "Unspecified") !== riskFilter) return false;
      if (statusFilter !== "ALL" && (row.review_status || "Unspecified") !== statusFilter) return false;
      if (!q) return true;
      return [
        row.order_number,
        row.customer,
        row.risk_level,
        row.why_flagged,
        row.warning_signs,
        row.review_items,
        row.review_status,
      ].some(value => normalize(value).toLowerCase().includes(q));
    });
  }, [rows, search, riskFilter, statusFilter, flaggedRange]);

  const updateOrderCell = async (row: RiskyOrderRow, header: string, value: string, canSource: () => boolean = () => true) => {
    const scope = editScope;
    const canContinue = () => mountedRef.current && liveRef.current.editScope === scope && scope.canEdit
      && liveRef.current.tab === "overview" && canSource();
    if (!data || !canContinue()) return;
    const idx = columnIndex(data, header);
    if (idx < 0) {
      setError(`Column not found: ${header}`);
      return;
    }

    const fieldByHeader: Partial<Record<string, keyof RiskyOrderRow>> = {
      "Risk Level": "risk_level",
      "Review status": "review_status",
      "Reviewer notes": "reviewer_notes",
      "Resolution date": "resolution_date",
    };
    const field = fieldByHeader[header];
    const previousData = loadedData;
    const previousSelectedOrder = selectedOrder;

    const updateLocalRow = (current: RiskyOrderRow): RiskyOrderRow => {
      const nextValues = [...(current.values || [])];
      nextValues[idx] = value;
      return {
        ...current,
        values: nextValues,
        ...(field ? { [field]: value } : {}),
      };
    };

    setError("");
    setSaving(true);
    setRefreshing(false);
    setLoading(false);
    let version = ++loadVersionRef.current;
    setLoadedData(current => current?.scope === readScope ? {
      ...current,
      payload: { ...current.payload, rows: current.payload.rows.map(existing => existing.sheet_row === row.sheet_row ? updateLocalRow(existing) : existing) },
    } : current);
    setSelectedOrder(current => current?.sheet_row === row.sheet_row ? updateLocalRow(current) : current);

    try {
      await api.riskyOrders.updateCell({
        sheet_row: row.sheet_row,
        col_index: idx,
        value,
      });
      if (!canContinue()) return;
      version = ++loadVersionRef.current;
      setRefreshing(false);
      const payload = await api.riskyOrders.getData(false) as RiskyOrdersPayload;
      if (!canContinue() || loadVersionRef.current !== version) return;
      setLoadedData({ scope: readScope, payload });
      setSelectedOrder(current => current ? payload.rows.find(next => next.sheet_row === current.sheet_row) || null : current);
    } catch (err: any) {
      if (!canContinue() || loadVersionRef.current !== version) return;
      setLoadedData(previousData);
      setSelectedOrder(previousSelectedOrder);
      setError(err?.message || `Failed to update ${header}.`);
    } finally {
      if (canContinue()) setSaving(false);
    }
  };

  const saveModalField = async (header: string, value: string, canContinue: () => boolean = () => true) => {
    const canSource = () => canContinue() && canNow("details") && liveRef.current.selectedRow === selectedOrder?.sheet_row;
    if (!selectedOrder || !canSource()) return;
    await updateOrderCell(selectedOrder, header, value, canSource);
  };

  const openOrder = (row: RiskyOrderRow) => {
    if (canNow("details") && liveRef.current.readScope === readScope && liveRef.current.tab === "overview") setSelectedOrder(row);
  };

  const selectedIndex = filteredRows.findIndex(row => row.sheet_row === selectedOrder?.sheet_row);

  const sheetColumns = data?.columns?.length
    ? data.columns
    : EXPECTED_HEADERS.map((name, index) => ({
      name,
      col_index: index,
      letter: String.fromCharCode(65 + index),
    }));

  const sheetUrl = data?.sheet_url || "https://docs.google.com/spreadsheets/d/1h04g2YrRJwbbLnLfDUfoLDDLUHKKkijD7CWzkCH_o0Q/edit?gid=887408492#gid=887408492";
  const spreadsheetId = data?.spreadsheet_id || "1h04g2YrRJwbbLnLfDUfoLDDLUHKKkijD7CWzkCH_o0Q";
  const sheetName = data?.sheet_name || "RISKEY";
  const lastSyncLabel = data?.last_sync_at ? formatDateTime(data.last_sync_at) : loading ? "Loading..." : "-";

  return (
    <PageLoadingBoundary skeletonKey="risky_orders" name="Risky Orders" loading={canRead && loading && !data} error={!!error && !data} scope="page" tab={tab}>
<PC.Provider panelKey="risky_orders" pinScope={tab === "overview" ? "overview" : undefined} user={auth.user} baseVisibility resizable defaultWidths={Object.fromEntries(EXPECTED_HEADERS.map(label => [label, Math.max(180, label.length * 8 + 110)]))} columnStyles={columnStyles} onColumnStyleChange={updateColumnStyle}>
<div className="flex h-full w-full max-w-none min-w-0 flex-col gap-3 overflow-hidden p-4 md:p-5">
      <div className="z-30 shrink-0 -mx-4 bg-dark-bg/95 px-4 backdrop-blur-md md:-mx-5 md:px-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
        <OrdersPageTitle><div>
          <PanelTitle className="text-xl font-bold text-dark-text">Risky Orders</PanelTitle>
          <p className="mt-1 text-xs text-dark-text3">Sheet-backed order review queue for flagged customer risk signals.</p>
        </div></OrdersPageTitle>
        <OrdersToolbar><FilterToolbar
          updatedAt={data?.last_sync_at}
          pinned={tab === "overview" && <PC.Pinned />}
          columns={tab === "overview" && <PC.MasterToolbar />}
          {...(tab === "overview" ? calendarDateFilters(flaggedRange.start, flaggedRange.end, (start, end) => setFlaggedRange({ start, end }), { allowAll: true, presetsInCalendar: true, ariaLabel: "Filter by date flagged" }) : undefined)}
          refresh={{ onRefresh: () => load(true), refreshing, disabled: !canRefresh, label: "Sync Sheet", busyLabel: "Syncing..." }}
        /></OrdersToolbar>
      </div>

        {!inPanel && <div className="mt-3 flex gap-4 border-b border-dark-border">
          {tabs.map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => { if (canNow(t.key)) setTab(t.key); }}
              className={`border-b-2 pb-2.5 text-xs font-semibold transition-colors ${
                tab === t.key
                  ? "border-dark-accent text-dark-text"
                  : "border-transparent text-dark-text3 hover:text-dark-text2"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>}
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-xs text-red-300">
          {error}
        </div>
      )}

      {!tab && <div className="rounded-xl border border-dark-border bg-dark-bg2 p-6 text-xs text-dark-text3">No Risky Orders tabs are available for your access.</div>}

      {tab === "overview" && (
        <div className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="grid shrink-0 gap-3 md:grid-cols-4">
            {[
              { label: "Flagged orders", value: data?.summary.total || 0, icon: ShieldAlert, tone: "text-amber-300" },
              { label: "Pending review", value: data?.summary.pending_review || 0, icon: Clock, tone: "text-indigo-300" },
              { label: "High risk", value: data?.summary.high_risk || 0, icon: AlertTriangle, tone: "text-rose-300" },
              { label: "Order value", value: `$${Math.round(totalValue).toLocaleString()}`, icon: Database, tone: "text-emerald-300" },
            ].map(card => {
              const Icon = card.icon;
              return (
                <div key={card.label} className="rounded-xl border border-dark-border bg-dark-bg2 px-3 py-2.5">
                  <div className="flex items-center justify-between">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-dark-text3">{card.label}</div>
                    <Icon size={14} className={card.tone} />
                  </div>
                  <div className="mt-1 text-xl font-bold leading-tight text-dark-text">{card.value}</div>
                </div>
              );
            })}
          </div>


          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
            <div className="flex shrink-0 flex-wrap items-center justify-start gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="shrink-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-dark-text">
                    <FileSpreadsheet size={16} className="text-indigo-400" /> RISKEY Sheet
                  </div>
                  <div className="mt-1 text-xs text-dark-text3">
                    Showing {filteredRows.length.toLocaleString()} of {rows.length.toLocaleString()} rows | Last sync {formatDateTime(data?.last_sync_at)}
                  </div>
                </div>
              </div>
              <OrdersFilters><div className="orders-filter-row flex flex-wrap items-center gap-2">
                <div className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-lg border border-dark-border bg-dark-bg px-3 transition-colors focus-within:border-violet-400 focus-within:ring-2 focus-within:ring-violet-500/10 sm:w-[360px] sm:max-w-full">
                  <Search size={15} aria-hidden="true" className="shrink-0 text-dark-text3" />
                  <input
                    type="search"
                    aria-label="Search risky orders"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    className="h-full w-full min-w-0 flex-1 border-0 bg-transparent p-0 text-xs text-dark-text outline-none placeholder:text-dark-text3 focus:ring-0"
                    placeholder="Search order, customer, flag reason..."
                  />
                </div>
                <CustomDropdown ariaLabel="Filter risk level" value={riskFilter} onChange={setRiskFilter} options={[{ value: "ALL", label: "All risk levels" }, ...riskOptions.map(value => ({ value, label: value }))]} className="[&>div:first-child]:h-9" portal matchTriggerWidth />
                <CustomDropdown ariaLabel="Filter review status" value={statusFilter} onChange={setStatusFilter} options={[{ value: "ALL", label: "All statuses" }, ...statusOptions.map(value => ({ value, label: value }))]} className="[&>div:first-child]:h-9" portal matchTriggerWidth />

              </div></OrdersFilters>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-dark-border bg-dark-bg2 custom-scrollbar">
              <ColorableTable id="RiskyOrdersPage-1" className="product-table-view risky-orders-table"><table className="w-full min-w-[1280px] border-separate border-spacing-0 text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-dark-border bg-dark-bg2 text-[10px] uppercase tracking-wide text-dark-text3">
                  <tr>
                    <PC.Headers>
                    <th className="px-2 py-2.5">Date Flagged</th>
                    <th className="px-2 py-2.5">Order #</th>
                    <th className="px-2 py-2.5">Customer</th>
                    <th className="px-2 py-2.5">Risk Level</th>
                    <th className="px-2 py-2.5">Why it was flagged</th>
                    <th className="px-2 py-2.5">Warning signs</th>
                    <th className="px-2 py-2.5">What we should review</th>
                    <th className="px-2 py-2.5 text-right">Order value</th>
                    <th className="px-2 py-2.5">Review status</th>
                    <th className="px-2 py-2.5">Reviewer notes</th>
                    <th className="px-2 py-2.5">Resolution date</th>
                    </PC.Headers>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dark-border/50 text-dark-text2">
                  {<TableLoadingBoundary loading={Boolean(loading && !data)} colSpan={11} skeleton={<PageSkeleton name="risky orders" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={5} rowHeight={40} columns={["Date Flagged","Order #","Customer","Risk Level","Why it was flagged","Warning signs","What we should review","Order value","Review status","Reviewer notes","Resolution date"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "9.09%" }))} /></PageSkeleton>}>{filteredRows.length === 0 ? (
                    <tr><PC.Span><td colSpan={11} className="px-4 py-16 text-center text-dark-text3">No risky orders match the current filters.</td></PC.Span></tr>
                  ) : filteredRows.map(row => (
                    <tr key={`${row.sheet_row}-${row.order_number}`} className="hover:bg-dark-bg3/50 h-10">
                      <PC.Cells rowId={String(row.sheet_row)}>
                      <td className="px-2 py-2 font-semibold text-dark-text2">{row.date_flagged || "-"}</td>
                      <td className="px-2 py-2">
                        <button
                          type="button"
                          disabled={!canFeature("details")}
                          onClick={() => openOrder(row)}
                          className="font-bold text-indigo-200 hover:text-indigo-100 hover:underline"
                        >
                          {row.order_number || `Row ${row.sheet_row}`}
                        </button>
                      </td>
                      <td className="px-2 py-2 font-semibold text-dark-text">{row.customer || "-"}</td>
                      <td className="px-2 py-2"><RiskLevelSelect value={row.risk_level} disabled={!canEdit || saving} onChange={value => updateOrderCell(row, "Risk Level", value)} /></td>
                      <td className="max-w-[260px] px-2 py-2"><div className="line-clamp-2" title={row.why_flagged}>{row.why_flagged || "-"}</div></td>
                      <td className="max-w-[260px] px-2 py-2"><div className="line-clamp-2" title={row.warning_signs}>{row.warning_signs || "-"}</div></td>
                      <td className="max-w-[260px] px-2 py-2"><div className="line-clamp-2" title={row.review_items}>{row.review_items || "-"}</div></td>
                      <td className="px-2 py-2 text-right font-bold text-emerald-200">{row.order_value || "-"}</td>
                      <td className="px-2 py-2"><ReviewStatusSelect value={row.review_status} disabled={!canEdit || saving} onChange={value => updateOrderCell(row, "Review status", value)} /></td>
                      <td className="max-w-[220px] px-2 py-2"><div className="line-clamp-2" title={row.reviewer_notes}>{row.reviewer_notes || "-"}</div></td>
                      <td className="px-2 py-2 font-semibold text-dark-text2">{row.resolution_date || "-"}</td>
                      </PC.Cells>
                    </tr>
                  ))}</TableLoadingBoundary>}
                </tbody>
              </table></ColorableTable>
            </div>
          </div>

        </div>
      )}

      {tab === "connection_sheet" && (
        <div className="card relative min-h-0 flex-1 overflow-auto border-dark-border p-0 custom-scrollbar">
          <div className="flex items-center justify-between gap-2 border-b border-dark-border bg-dark-bg2/90 px-5 py-2 select-none">
            <div className="flex items-center gap-2">
              <Info size={14} className="text-indigo-400" />
              <h4 className="text-xs font-bold text-dark-text">Risky Orders Connection Sheet</h4>
            </div>
            <span className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] font-semibold text-dark-text2">
              {data?.range || "'RISKEY'!A:K"}
            </span>
          </div>
          <div className="relative">
            
            <div className="overflow-x-auto custom-scrollbar">
              <ColorableTable id="RiskyOrdersPage-2"><PinnableTable pinScope={"risky-orders:connection"} columns={[{ key: "__row", label: "Row" }, ...sheetColumns.map(column => ({ key: String(column.col_index), label: column.name }))]} className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-dark-bg2">
                    <th className="w-36 border-r border-dark-border bg-dark-bg2 px-2 py-2.5 font-semibold uppercase tracking-wider text-dark-text3 select-none">
                      Row
                    </th>
                    {sheetColumns.map(col => (
                      <th key={`connection-header-${col.col_index}`} className="min-w-[150px] whitespace-nowrap px-2 py-2.5 font-semibold uppercase tracking-wider text-dark-text3">
                        {col.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="transition-colors duration-150 hover:bg-dark-bg3/50 h-10">
                    <td className="border-r border-dark-border/50 bg-dark-bg2/40 px-2 py-2 font-bold text-dark-text select-none">
                      Connection
                    </td>
                    {sheetColumns.map(col => (
                      <td key={`connection-source-${col.col_index}`} className="whitespace-nowrap px-2 py-2 font-semibold text-dark-text2">
                        Google Sheets API
                      </td>
                    ))}
                  </tr>
                  <tr className="transition-colors duration-150 hover:bg-dark-bg3/50 h-10">
                    <td className="border-r border-dark-border/50 bg-dark-bg2/40 px-2 py-2 font-bold text-dark-text select-none">
                      Updated At
                    </td>
                    {sheetColumns.map(col => (
                      <td key={`connection-updated-${col.col_index}`} className="whitespace-nowrap px-2 py-2 text-dark-text2">
                        {lastSyncLabel}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </PinnableTable></ColorableTable>
            </div>
          </div>
        </div>
      )}

      {tab === "connection" && (
        <div className="w-full max-w-[790px] min-h-0 min-w-0 flex-1 overflow-auto custom-scrollbar">
          <div className="mb-5 flex items-start gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
            <Info size={16} className="mt-0.5 shrink-0 text-indigo-400" />
            <div>
              <h4 className="font-sans text-xs font-semibold tracking-wide text-indigo-400">Live Google Sheet Sync</h4>
              <p className="mt-1 text-xs leading-relaxed text-dark-text3">
                This page utilizes the system's Google Workspace integration to establish a live connection to the specified tracker sheet. Edits saved here are pushed immediately to Google Sheets. Polling ensures sheets edits show up instantly.
              </p>
            </div>
          </div>

          <div className="card border-dark-border transition-all duration-300 hover:border-indigo-500/30">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/20 bg-emerald-500/10 text-emerald-300">
                  <FileText size={16} />
                </div>
                <div className="min-w-0">
                  <h4 className="truncate text-xs font-bold text-dark-text">Google Sheets API</h4>
                  <p className="text-[11px] text-dark-text3">Risky Orders Sheet Connection</p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-current" />
                Configured
              </div>
            </div>

            <p className="mb-4 text-xs leading-relaxed text-dark-text3">
              Pulls live spreadsheet data from the connected Google Sheet. Review updates saved in Risky Orders are pushed back to the RISKEY tab.
            </p>

            <div className="mb-4">
              <div className="mb-2 text-[11px] uppercase tracking-wider text-dark-text3">Used In</div>
              <div className="flex flex-wrap gap-1.5">
                {["Risky Orders", "Review Modal", "Connection Sheet"].map(item => (
                  <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">
                    {item}
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-2 border-t border-dark-border/40 pt-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="font-sans text-dark-text3">Risky Orders Sheet Link:</span>
                <a
                  href={sheetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 font-semibold text-emerald-400 underline transition-colors hover:text-emerald-300"
                >
                  Open <ExternalLink size={10} />
                </a>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="font-sans text-dark-text3">Spreadsheet ID:</span>
                <span className="max-w-[260px] truncate text-right font-mono font-semibold text-dark-text2">
                  {spreadsheetId}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="font-sans text-dark-text3">Sheet Tab Name:</span>
                <span className="text-right font-semibold text-dark-text2">{sheetName}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="font-sans text-dark-text3">Config env:</span>
                <span className="text-right font-mono font-semibold text-dark-text2">RISKY_ORDERS_SHEET_LINK</span>
              </div>
            </div>
          </div>
        </div>
      )}
      {tab === "overview" && canFeature("details") && selectedOrder && data && (
        <RiskyOrderModal
          key={selectedOrder.sheet_row}
          order={selectedOrder}
          data={data}
          canEdit={canEdit}
          saving={saving}
          onClose={() => setSelectedOrder(null)}
          selectedTab={modalTab} onTabChange={setModalTab}
          position={selectedIndex >= 0 ? selectedIndex + 1 : 0} total={filteredRows.length}
          onPrevious={selectedIndex > 0 ? () => openOrder(filteredRows[selectedIndex - 1]) : undefined}
          onNext={selectedIndex >= 0 && selectedIndex < filteredRows.length - 1 ? () => openOrder(filteredRows[selectedIndex + 1]) : undefined}
          onSave={saveModalField}
          canUseFeature={canFeature}
        />
      )}
    </div>
</PC.Provider>
</PageLoadingBoundary>
  );
}
