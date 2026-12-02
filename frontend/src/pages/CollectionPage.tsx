import { PanelTitle } from "../components/products/PanelTitle";
import { createPortal } from "react-dom";
import { ProductPopupTabs } from "../components/products/ProductPopupHeader";
import { PopupHeader } from "../components/ui/PopupHeader";
import { FilterToolbar, RefreshButton } from "../components/custom-pages/Filters";
import ColorableTable from "../components/table/ColorableTable";
import { PRODUCT_TABLE_HEADER_CELL, ProductTablePagination, ProductTableSortButton } from "../components/ProductTableChrome";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { SkBlock, SkCardGrid, SkChart } from "../components/ui/SkeletonPrimitives";
import { AdjustableCol, AdjustableColumnsProvider, FiltersColumnsDropdown, PinnedColumnsDropdown, PinnedTableRow, useTableColumnPins, type FiltersColumnsConfig } from "../components/custom-pages/Filters";
import { useAdjustableTableWidth } from "../components/table/AdjustableColumns";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { useStyleHubColumns } from "../components/stylehub/StyleHubColumnManager";
import PageSkeleton from "../components/ui/PageSkeleton";
import { useEffect, useMemo, useRef, useState, useCallback, type ReactNode } from "react";
import { api } from "../lib/api";
import { daysAgoISO, diffDays } from "../lib/dateRange";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { AnchoredPopover } from "../components/ui/AnchoredPopover";
import { BarChart3, Check, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Database, Edit2, ExternalLink, Eye, FileText, ImageIcon, Layers, RefreshCw, Search, Shield, ShoppingBag, StickyNote, TrendingUp, UserRound, Users, X } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import WorkOrderKanban from "../components/workorders/WorkOrderKanban";
import WorkOrderDetail from "../components/workorders/WorkOrderDetail";
import CollectionWorkOrderModal from "../components/workorders/CollectionWorkOrderModal";
import WorkOrderPanel from "../components/workorders/WorkOrderPanel";
import { useAuth } from "../hooks/useAuth";
import type { WorkOrderOut } from "../types/workOrders";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";

type CollectionRow = {
  store_name: string;
  collection_gid: string;
  collection_id: string;
  name: string;
  handle: string;
  url: string;
  product_count: number;
  ga4_views: number;
  ga4_rank: number;
  ga4_rank_change: number;
  ga4_views_7: number;
  ga4_rank_7: number;
  ga4_rank_change_7: number;
  ga4_views_14: number;
  ga4_rank_14: number;
  ga4_rank_change_14: number;
  ga4_views_30: number;
  ga4_rank_30: number;
  ga4_rank_change_30: number;
  ga4_views_60: number;
  ga4_rank_60: number;
  ga4_rank_change_60: number;
  ga4_synced_at: string;
  semrush_views: number;
  semrush_views_7: number;
  semrush_views_14: number;
  semrush_views_30: number;
  semrush_views_60: number;
  semrush_rank: number;
  semrush_rank_change: number;
  semrush_rank_change_7: number;
  semrush_rank_change_14: number;
  semrush_rank_change_30: number;
  semrush_rank_change_60: number;
  semrush_synced_at: string;
  product_condition: string;
  collection_type: string;
  image_url: string;
  image_alt: string;
  image_alt_available: number;
  updated_at_shopify: string;
  synced_at: string;
  ga4_period?: { views: number; rank: number; rank_change: number };
};

type Ga4DateRange = { start: string; end: string };
type CollectionPayload = { store: string; total: number; rows: CollectionRow[]; last_synced_at?: string; ga4_period?: Ga4DateRange; timestamps?: { shopify: string; ga4: string; semrush: string } };
type MetricChartPoint = { date: string; views: number; rank: number };
type MetricChartState = {
  row: CollectionRow;
  source: "ga4" | "semrush";
  metric: "rank" | "views";
  days: number;
  customRange?: boolean;
  loading: boolean;
  error: string;
  points: MetricChartPoint[];
  startDate?: string;
  endDate?: string;
} | null;
type SortKey = "ga4_rank" | "ga4_views" | "semrush_rank" | "semrush_views" | "products";
type SortDir = "asc" | "desc";

type HotyonFrontendSyncRun = {
  id: number;
  mode: string;
  status: string;
  started_at: string;
  finished_at?: string | null;
  duration_ms?: number | null;
  message?: string | null;
  stdout?: string | null;
  stderr?: string | null;
  triggered_by?: string | null;
};

const GA4_WINDOWS = [7, 14, 30, 60] as const;

function collectionChartParams(url: string, days: number, range?: Ga4DateRange | null, refresh = false) {
  const params = new URLSearchParams({ url, days: String(days) });
  if (range) {
    params.set("date_from", range.start);
    params.set("date_to", range.end);
  }
  if (refresh) params.set("refresh", "true");
  return params;
}

function authHeaders(): HeadersInit {
  const token = localStorage.getItem("tdo_token") || "";
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function formatDate(value: string) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString();
}

function formatDateTime(value: string) {
  if (!value) return "Loading...";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "Loading...";
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatDurationMs(value?: number | null) {
  const ms = Number(value || 0);
  if (!Number.isFinite(ms) || ms <= 0) return "-";
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function collectionAdminLink(row: CollectionRow) {
  const id = String(row.collection_id || "").trim();
  return id ? `https://admin.shopify.com/store/thedressoutlet/collections/${id}` : "";
}
function formatCondition(value: string) {
  if (!value) return "-";
  return value.replace(/\s+AND\s+/g, " + ").replace(/\s+OR\s+/g, " / ");
}

function formatRankChange(value: number) {
  const n = Math.round(Number(value || 0));
  if (!Number.isFinite(n) || n === 0) return "0";
  return n > 0 ? `+${n}` : String(n);
}

function rankChangeTone(value: number) {
  const n = Number(value || 0);
  if (n > 0) return "border-emerald-500/25 bg-emerald-500/10 text-emerald-300";
  if (n < 0) return "border-red-500/25 bg-red-500/10 text-red-300";
  return "border-dark-border bg-dark-bg3 text-dark-text3";
}

function getGa4Metric(row: CollectionRow, days: number, metric: "views" | "rank" | "rank_change") {
  if (row.ga4_period) return row.ga4_period[metric];
  const key = `ga4_${metric}_${days}` as keyof CollectionRow;
  const value = Number(row[key] || 0);
  if (days === 30 && value === 0) {
    if (metric === "views") return Number(row.ga4_views || 0);
    if (metric === "rank") return Number(row.ga4_rank || 0);
    return Number(row.ga4_rank_change || 0);
  }
  return value;
}


function getSemrushViews(row: CollectionRow, _days?: number) {
  return Number(row.semrush_views || 0);
}
function getSemrushRankChange(row: CollectionRow, _days?: number) {
  return Number(row.semrush_rank_change || 0);
}

type CollectionAccessRule = { can_view: boolean; can_edit: boolean };
type CollectionAccessUserPrefs = {
  user_id: number;
  name: string;
  email: string;
  role?: string;
  is_active?: boolean;
  prefs: Record<string, any>;
};

type CollectionPageProps = {
  auth?: any;
};

// Leave room for the shared palette, the label, and the sort indicator where present.
const COLLECTION_COLUMNS = [
  { key: "image", label: "Image", width: 112 },
  { key: "collection", label: "Collection", width: 250 },
  { key: "products", label: "Products", width: 144 },
  { key: "conditions", label: "Product Conditions", width: 250 },
  { key: "id", label: "ID", width: 112 },
  { key: "alt", label: "Image Alt", width: 185 },
  { key: "ga4_rank", label: "GA4 Ranking", width: 164 },
  { key: "ga4_views", label: "GA4 Views", width: 152 },
  { key: "semrush_rank", label: "Semrush Ranking", width: 192 },
  { key: "semrush_views", label: "Semrush Views", width: 176 },
];

const COLLECTION_COLUMNS_BY_KEY = new Map(COLLECTION_COLUMNS.map(column => [column.key, column]));

/** Overview table sized from the shared Master column widths (drag-to-resize updates it live). */
function CollectionOverviewTable({ keys, children }: { keys: string[]; children: ReactNode }) {
  const width = useAdjustableTableWidth(keys.map(key => ({ key, width: COLLECTION_COLUMNS_BY_KEY.get(key)?.width ?? 120 })));
  return <table className="w-full table-fixed border-separate border-spacing-0 text-left text-xs" style={{ minWidth: `max(100%, ${width}px)` }}>{children}</table>;
}
const CONNECTION_COLUMNS = [
  "Name", "Image", "Collection", "Shopify Admin Link", "Products", "Product Conditions", "ID",
  "Image Alt", "GA4 Ranking", "GA4 Rank Change Badge", "GA4 Views", "Semrush Ranking",
  "Semrush Rank Change Badge", "Semrush Views",
].map(label => ({ key: label, label }));

function collectionColumnConfig(manager: ReturnType<typeof useStyleHubColumns>): FiltersColumnsConfig {
  const keyFor = (label: string) => manager.orderedColumns.find(column => column.label === label)?.key ?? label;
  return {
    columns: manager.orderedColumns.map(column => column.label),
    visibleColumns: manager.visibleColumns.map(column => column.label),
    lockedColumns: manager.visibleColumns.length === 1 ? [manager.visibleColumns[0].label] : [],
    onToggleColumn: label => {
      if (manager.visibleColumns.length > 1 || !manager.isVisible(keyFor(label))) manager.toggle(keyFor(label));
    },
    onShowAll: () => manager.orderedColumns.forEach(column => {
      if (!manager.isVisible(column.key)) manager.toggle(column.key);
    }),
    onReset: manager.reset,
    onReorder: (source, target) => manager.move(keyFor(source), keyFor(target)),
  };
}

export default function CollectionPage({ auth: authProp }: CollectionPageProps = {}) {
  const collectionColumns = useStyleHubColumns(COLLECTION_COLUMNS, "collection.overview.columns");
  const connectionColumns = useStyleHubColumns(CONNECTION_COLUMNS, "collection.connectionSheet.columns");
  const collectionPins = useTableColumnPins("collection.columnPins", "overview", collectionColumns.visibleColumns);
  const connectionPins = useTableColumnPins("collection.connectionColumnPins", "connection_sheet", connectionColumns.visibleColumns);
  const collectionRowProps = { ...collectionPins.rowProps, visibleKeys: collectionPins.rowProps.columnKeys, columnKeys: COLLECTION_COLUMNS.map(column => column.key) };
  const connectionRowProps = { ...connectionPins.rowProps, visibleKeys: connectionPins.rowProps.columnKeys, columnKeys: CONNECTION_COLUMNS.map(column => column.key) };
  const fallbackAuth = useAuth();
  const auth = authProp || fallbackAuth;
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "collection");
  const canFeature = useCallback((name: string) => {
    if (!canUseDashboardFeature(dashboard, `can_feature_collection_${name}`, auth.user?.role, auth.sections?.collection, dashboards)) return false;
    const visited = new Set<string>();
    let key: string | null | undefined = `can_feature_collection_${name}`;
    while (key) {
      if (visited.has(key) || !isDashboardTabOn(dashboards, "collection", key.replace(/^can_feature_collection_/, ""))) return false;
      visited.add(key);
      const feature = dashboard?.features?.find(item => item.key === key);
      if (!feature) return false;
      key = feature.parent_key;
    }
    if ((name === "notes_edit" || name === "frontend_sync") && !(auth.canEdit?.("collection") || auth.canEdit?.("products"))) return false;
    if ((name === "access" || name === "access_edit") && auth.user?.role !== "admin") return false;
    return true;
  }, [dashboard, dashboards, auth.user?.role, auth.sections, auth.canEdit]);
  const canOverview = canFeature("overview");
  const canRead = canOverview || canFeature("connection_sheet") || canFeature("connections");
  const [ga4Range, setGa4Range] = useState<Ga4DateRange | null>(null);
  const readScope = useMemo(() => ({ canRead, metadata: !canOverview, ga4Range: canOverview ? ga4Range : null }), [canRead, canOverview, ga4Range, auth.user?.id]);
  const featureScopesRef = useRef<Record<string, { allowed: boolean; userId: unknown }>>({});
  const featureScopes: typeof featureScopesRef.current = {};
  for (const feature of dashboard?.features || []) {
    const name = feature.key.replace(/^can_feature_collection_/, "");
    const allowed = canFeature(name);
    const previous = featureScopesRef.current[name];
    featureScopes[name] = previous?.allowed === allowed && previous.userId === auth.user?.id
      ? previous : { allowed, userId: auth.user?.id };
  }
  featureScopesRef.current = featureScopes;
  const permissionSignature = (dashboard?.features || []).map(feature => `${feature.key}:${canFeature(feature.key.replace(/^can_feature_collection_/, ""))}`).join("|");
  const permissionScope = useMemo(() => ({}), [permissionSignature, auth.user?.id]);
  const [loadedData, setLoadedData] = useState<{ scope: typeof readScope; payload: CollectionPayload } | null>(null);
  const data = loadedData?.scope === readScope ? loadedData.payload : null;
  const [search, setSearch] = useState("");
  const [ga4Days, setGa4Days] = useState(30);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncingGa4, setSyncingGa4] = useState(false);
  const [syncingSemrush, setSyncingSemrush] = useState(false);
  const [frontendSyncing, setFrontendSyncing] = useState(false);
  const [frontendSyncLatest, setFrontendSyncLatest] = useState<HotyonFrontendSyncRun | null>(null);
  const [frontendSyncLogs, setFrontendSyncLogs] = useState<HotyonFrontendSyncRun[]>([]);
  const [frontendSyncLogsOpen, setFrontendSyncLogsOpen] = useState(false);
  const frontendSyncLogsButtonRef = useRef<HTMLButtonElement>(null);
  const closeFrontendSyncLogs = useCallback(() => setFrontendSyncLogsOpen(false), []);
  const [frontendSyncMessage, setFrontendSyncMessage] = useState("");
  const [error, setError] = useState("");
  const [enlargedImg, setEnlargedImg] = useState<string | null>(null);
  const [ga4Chart, setGa4Chart] = useState<MetricChartState>(null);
  const [collectionInlineChart, setCollectionInlineChart] = useState<MetricChartState>(null);
  const [sortKey, setSortKey] = useState<SortKey>("ga4_rank");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [requestedTab, setTab] = useState<"overview" | "connection_sheet" | "connections">("overview");
  const availableTabs = (["overview", "connection_sheet", "connections"] as const).filter(canFeature);
  const tab = availableTabs.includes(requestedTab) ? requestedTab : availableTabs[0];
  const inPanel = useWorkspaceSubtabs(availableTabs.map(key => ({ key, label: key === "overview" ? "Overview" : key === "connection_sheet" ? "Connection Sheet" : "Connection" })), tab, key => setTab(key as never));
  const [selectedCollection, setSelectedCollection] = useState<CollectionRow | null>(null);
  const [requestedModalTab, setCollectionModalTab] = useState<"overview" | "work_order" | "analytics" | "notes">("overview");
  const detailTabFeature = (name: string) => `detail_${name === "work_order" ? "work" : name}`;
  const availableDetailTabs = (["overview", "work_order", "analytics", "notes"] as const).filter(name => canFeature(detailTabFeature(name)));
  const collectionModalTab = availableDetailTabs.includes(requestedModalTab) ? requestedModalTab : availableDetailTabs[0];
  const [collectionWorkOrders, setCollectionWorkOrders] = useState<WorkOrderOut[]>([]);
  const [collectionWorkOrdersLoading, setCollectionWorkOrdersLoading] = useState(false);
  const [assignCollectionTask, setAssignCollectionTask] = useState<CollectionRow | null>(null);
  const [selectedCollectionWorkOrderId, setSelectedCollectionWorkOrderId] = useState<number | null>(null);
  const [collectionNoteDrafts, setCollectionNoteDrafts] = useState<Record<string, string>>({});
  const [collectionAgentNoteDrafts, setCollectionAgentNoteDrafts] = useState<Record<string, string>>({});
  const [savingCollectionManagerNote, setSavingCollectionManagerNote] = useState(false);
  const [savingCollectionAgentNote, setSavingCollectionAgentNote] = useState(false);
  const collectionManagerNoteSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collectionAgentNoteSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(false);
  const loadVersionRef = useRef(0);
  const modalScope = useMemo(() => ({}), [selectedCollection?.collection_gid, tab, readScope]);
  const detailScope = useMemo(() => ({}), [modalScope, collectionModalTab]);
  // Tell Layout a pop-up is open so it folds the secondary panel, as the shared pop-ups do.
  const collectionPopupOpen = Boolean(selectedCollection);
  useEffect(() => {
    if (!collectionPopupOpen) return;
    window.dispatchEvent(new Event("tdo:dialog-open"));
    return () => { window.dispatchEvent(new Event("tdo:dialog-close")); };
  }, [collectionPopupOpen]);
  const liveRef = useRef({ canFeature, readScope, modalScope, detailScope, tab, selectedCollection });
  liveRef.current = { canFeature, readScope, modalScope, detailScope, tab, selectedCollection };
  const canNow = useCallback((name: string) => mountedRef.current && liveRef.current.canFeature(name), []);
  const beginAction = (name: string, detail = false) => {
    const scope = featureScopes[name];
    const source = detailScope;
    return () => canNow(name) && featureScopesRef.current[name] === scope && (!detail || (liveRef.current.detailScope === source && !!liveRef.current.selectedCollection && liveRef.current.tab === "overview"));
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadVersionRef.current += 1;
      if (collectionManagerNoteSaveTimer.current) clearTimeout(collectionManagerNoteSaveTimer.current);
      if (collectionAgentNoteSaveTimer.current) clearTimeout(collectionAgentNoteSaveTimer.current);
    };
  }, []);
  useEffect(() => { if (tab && tab !== requestedTab) setTab(tab); }, [tab, requestedTab]);
  useEffect(() => { if (collectionModalTab && collectionModalTab !== requestedModalTab) setCollectionModalTab(collectionModalTab); }, [collectionModalTab, requestedModalTab]);

  // Access Control & Work Panel State
  const collectionAccessTabLabels: Record<string, string> = {
    overview: "Overview",
    work_order: "Work",
    analytics: "Analytics",
    notes: "Notes",
  };
  const collectionAccessKeys = Object.keys(collectionAccessTabLabels);

  const normalizeCollectionAccessRule = (raw: CollectionAccessRule | boolean | undefined): CollectionAccessRule => {
    if (typeof raw === "boolean") return { can_view: raw, can_edit: raw };
    if (raw && typeof raw === "object") return { can_view: Boolean(raw.can_view), can_edit: Boolean(raw.can_edit) };
    return { can_view: true, can_edit: true };
  };

  const normalizeCollectionAccessPrefs = (raw: Record<string, any> = {}) => ({
    collection_tabs: collectionAccessKeys.reduce((acc, key) => {
      acc[key] = normalizeCollectionAccessRule(raw?.collection_tabs?.[key]);
      return acc;
    }, {} as Record<string, CollectionAccessRule>),
  });

  const [collectionAccessUsers, setCollectionAccessUsers] = useState<CollectionAccessUserPrefs[]>([]);
  const [collectionAccessSelectedUsers, setCollectionAccessSelectedUsers] = useState<Record<number, boolean>>({});
  const [collectionAccessDrafts, setCollectionAccessDrafts] = useState<
    Record<number, { collection_tabs: Record<string, CollectionAccessRule> }>
  >({});
  const [collectionAccessLoading, setCollectionAccessLoading] = useState(false);
  const [collectionAccessSaving, setCollectionAccessSaving] = useState(false);
  const [collectionAccessSaved, setCollectionAccessSaved] = useState(false);
  const [collectionAccessError, setCollectionAccessError] = useState("");
  const [collectionAccessDropdownOpen, setCollectionAccessDropdownOpen] = useState(false);
  const [showCollectionWorkPanel, setShowCollectionWorkPanel] = useState(false);

  const canManageCollectionAccess = Boolean(collectionModalTab) && canFeature("access") && Boolean(auth?.canEdit?.("collection") || auth?.canEdit?.("products") || auth?.canEdit?.("work_orders"));
  useEffect(() => {
    setSelectedCollection(null);
    setEnlargedImg(null);
    closeMetricChart();
    setAssignCollectionTask(null);
  }, [readScope]);
  useEffect(() => {
    if (!canFeature("details") || tab !== "overview") setSelectedCollection(null);
    if (!canFeature("image") || tab !== "overview") setEnlargedImg(null);
    if (ga4Chart && (!canFeature(`${ga4Chart.source}_chart`) || tab !== "overview")) closeMetricChart();
    if (!canFeature("assign_task") || !selectedCollection || tab !== "overview") setAssignCollectionTask(null);
    if (!canFeature("work_panel") || !selectedCollection) setShowCollectionWorkPanel(false);
    if (!canManageCollectionAccess || !selectedCollection) {
      setCollectionAccessDropdownOpen(false);
      setCollectionAccessUsers([]);
      setCollectionAccessDrafts({});
    }
    if (!canFeature("frontend_logs")) { setFrontendSyncLogsOpen(false); setFrontendSyncLogs([]); }
    if (!canFeature("frontend_sync") && !canFeature("frontend_logs")) setFrontendSyncLatest(null);
    if (!canFeature("sync_shopify")) setSyncing(false);
    if (!canFeature("sync_ga4")) setSyncingGa4(false);
    if (!canFeature("sync_semrush")) setSyncingSemrush(false);
    if (!canFeature("frontend_sync") && !canFeature("frontend_logs")) setFrontendSyncing(false);
    if (!canFeature("access_edit")) setCollectionAccessSaving(false);
  }, [permissionScope, tab, selectedCollection, canManageCollectionAccess]);
  useEffect(() => {
    if (collectionManagerNoteSaveTimer.current) clearTimeout(collectionManagerNoteSaveTimer.current);
    if (collectionAgentNoteSaveTimer.current) clearTimeout(collectionAgentNoteSaveTimer.current);
    setSavingCollectionManagerNote(false);
    setSavingCollectionAgentNote(false);
  }, [featureScopes.notes_edit, detailScope]);
  useEffect(() => { setCollectionAccessDropdownOpen(false); }, [featureScopes.access, detailScope]);

  const loadCollectionAccessUsers = useCallback(async () => {
    const allowed = beginAction("access");
    const canContinue = () => allowed() && liveRef.current.modalScope === modalScope && !!liveRef.current.selectedCollection && liveRef.current.tab === "overview";
    if (!canManageCollectionAccess || !canContinue()) return;
    setCollectionAccessLoading(true);
    setCollectionAccessError("");
    try {
      const allPrefs = await api.userUiPrefs.getAll();
      if (!canContinue()) return;
      const eligibleUsers = (allPrefs as CollectionAccessUserPrefs[]).filter((user) => user.is_active !== false);
      const drafts = eligibleUsers.reduce((acc, user) => {
        acc[user.user_id] = normalizeCollectionAccessPrefs(user.prefs);
        return acc;
      }, {} as Record<number, { collection_tabs: Record<string, CollectionAccessRule> }>);
      setCollectionAccessUsers(eligibleUsers);
      setCollectionAccessDrafts(drafts);
      setCollectionAccessSelectedUsers((prev) => {
        const eligibleIds = new Set(eligibleUsers.map((u) => Number(u.user_id)));
        const next: Record<number, boolean> = {};
        Object.entries(prev).forEach(([id, selected]) => {
          if (selected && eligibleIds.has(Number(id))) next[Number(id)] = true;
        });
        return next;
      });
    } catch (e: any) {
      if (canContinue()) setCollectionAccessError(e.message || "Failed to load access users");
    } finally {
      if (canContinue()) setCollectionAccessLoading(false);
    }
  }, [canManageCollectionAccess, featureScopes.access, modalScope]);

  useEffect(() => {
    if (selectedCollection) loadCollectionAccessUsers();
  }, [selectedCollection, loadCollectionAccessUsers]);

  const selectedCollectionAccessIds = Object.entries(collectionAccessSelectedUsers)
    .filter(([, selected]) => selected)
    .map(([id]) => Number(id));

  const getCollectionAccessUserRule = (userId: number): CollectionAccessRule => {
    const tabRules = collectionAccessDrafts[userId]?.collection_tabs || {};
    const activeKey = collectionModalTab as string;
    return normalizeCollectionAccessRule(tabRules[activeKey]);
  };

  const getSelectedCollectionAccessRule = (): CollectionAccessRule => {
    if (selectedCollectionAccessIds.length === 0) return { can_view: false, can_edit: false };
    const rules = selectedCollectionAccessIds.map((id) => getCollectionAccessUserRule(id));
    return {
      can_view: rules.length > 0 && rules.every((rule) => rule.can_view),
      can_edit: rules.length > 0 && rules.every((rule) => rule.can_edit),
    };
  };

  const applyCollectionTabAccess = (userIds: number[], field: "can_view" | "can_edit", value: boolean) => {
    if (userIds.length === 0 || !canNow("access_edit")) return;
    const activeKey = collectionModalTab as string;
    setCollectionAccessDrafts((prev) => {
      const next = { ...prev };
      userIds.forEach((id) => {
        const userDraft = next[id] || { collection_tabs: {} };
        const tabRules = { ...(userDraft.collection_tabs || {}) };
        const current = normalizeCollectionAccessRule(tabRules[activeKey]);
        const updated = { ...current, [field]: value };
        if (field === "can_view" && !value) updated.can_edit = false;
        if (field === "can_edit" && value) updated.can_view = true;
        tabRules[activeKey] = updated;
        next[id] = { ...userDraft, collection_tabs: tabRules };
      });
      return next;
    });
    setCollectionAccessSaved(false);
  };

  const setSelectedCollectionTabAccess = (field: "can_view" | "can_edit", value: boolean) => {
    applyCollectionTabAccess(selectedCollectionAccessIds, field, value);
  };

  const saveCollectionAccessUserRule = async (userId: number, field: "can_view" | "can_edit", value: boolean) => {
    const canContinue = beginAction("access_edit", true);
    if (!canContinue()) return;
    const activeKey = collectionModalTab as string;
    const currentDraft = collectionAccessDrafts[userId] || { collection_tabs: {} };
    const tabRules = { ...(currentDraft.collection_tabs || {}) };
    const current = normalizeCollectionAccessRule(tabRules[activeKey]);
    const updated = { ...current, [field]: value };
    if (field === "can_view" && !value) updated.can_edit = false;
    if (field === "can_edit" && value) updated.can_view = true;
    tabRules[activeKey] = updated;
    const nextPrefs = { ...currentDraft, collection_tabs: tabRules };
    setCollectionAccessDrafts((prev) => ({ ...prev, [userId]: nextPrefs }));
    setCollectionAccessSaving(true);
    setCollectionAccessSaved(false);
    setCollectionAccessError("");
    try {
      await api.userUiPrefs.saveBatch([{ user_id: userId, prefs: nextPrefs as any }]);
      if (!canContinue()) return;
      setCollectionAccessSaved(true);
      setTimeout(() => { if (canContinue()) setCollectionAccessSaved(false); }, 1800);
    } catch (e: any) {
      if (canContinue()) setCollectionAccessError(e.message || "Failed to save tab access");
    } finally {
      if (canContinue()) setCollectionAccessSaving(false);
    }
  };

  const saveSelectedCollectionTabAccess = async () => {
    const canContinue = beginAction("access_edit", true);
    if (selectedCollectionAccessIds.length === 0 || !canContinue()) return;
    setCollectionAccessSaving(true);
    setCollectionAccessError("");
    try {
      await api.userUiPrefs.saveBatch(
        selectedCollectionAccessIds.map((id) => ({
          user_id: id,
          prefs: collectionAccessDrafts[id] as any,
        }))
      );
      if (!canContinue()) return;
      setCollectionAccessSaved(true);
      setTimeout(() => { if (canContinue()) setCollectionAccessSaved(false); }, 2500);
    } catch (e: any) {
      if (canContinue()) setCollectionAccessError(e.message || "Failed to save tab access");
    } finally {
      if (canContinue()) setCollectionAccessSaving(false);
    }
  };

  // Live 4-Chart Analytics State & Auto-Fetch Logic
  type MetricChartData = {
    loading: boolean;
    error: string;
    points: MetricChartPoint[];
    days: number;
    customRange?: boolean;
  };

  const [analyticsChartsData, setAnalyticsChartsData] = useState<
    Record<"ga4_rank" | "ga4_views" | "semrush_rank" | "semrush_views", MetricChartData>
  >({
    ga4_rank: { loading: false, error: "", points: [], days: 30 },
    ga4_views: { loading: false, error: "", points: [], days: 30 },
    semrush_rank: { loading: false, error: "", points: [], days: 30 },
    semrush_views: { loading: false, error: "", points: [], days: 30 },
  });
  const analyticsRequestRef = useRef<Record<string, number>>({});
  const chartRequestRef = useRef(0);
  const closeMetricChart = () => { chartRequestRef.current += 1; setGa4Chart(null); };

  const fetchSingleChartData = useCallback(async (
    row: CollectionRow,
    source: "ga4" | "semrush",
    metric: "rank" | "views",
    days: number,
    refresh = false,
    range?: Ga4DateRange | null,
  ) => {
    const canContinue = beginAction(refresh ? "analytics_refresh" : "detail_analytics", true);
    if (!canContinue() || liveRef.current.selectedCollection?.collection_gid !== row.collection_gid) return;
    const collectionUrl = row.url || (row.handle ? `/collections/${row.handle}` : "");
    if (!collectionUrl) return;
    const chartKey = `${source}_${metric}` as "ga4_rank" | "ga4_views" | "semrush_rank" | "semrush_views";
    const request = (analyticsRequestRef.current[chartKey] || 0) + 1;
    analyticsRequestRef.current[chartKey] = request;
    const sourceLabel = source === "semrush" ? "Semrush" : "GA4";
    const customRange = Boolean(range);

    setAnalyticsChartsData(prev => ({
      ...prev,
      [chartKey]: { ...prev[chartKey], loading: true, error: "", days, customRange }
    }));

    try {
      const endpoint = source === "semrush" ? "semrush-chart" : "ga4-chart";
      const res = await fetch(`/api/collections/${endpoint}?${collectionChartParams(collectionUrl, days, range, refresh)}`, {
        headers: authHeaders(),
        credentials: "include",
      });
      const payload = await res.json().catch(() => ({}));
      if (!canContinue() || analyticsRequestRef.current[chartKey] !== request) return;
      if (!res.ok) throw new Error(payload?.detail || `${sourceLabel} chart failed (${res.status})`);
      if (range && (payload.start_date !== range.start || payload.end_date !== range.end)) throw new Error("GA4 did not return the selected dates.");
      setAnalyticsChartsData(prev => ({
        ...prev,
        [chartKey]: {
          loading: false,
          error: "",
          points: Array.isArray(payload?.points) ? payload.points : [],
          days, customRange,
        }
      }));
    } catch (err: any) {
      if (!canContinue() || analyticsRequestRef.current[chartKey] !== request) return;
      setAnalyticsChartsData(prev => ({
        ...prev,
        [chartKey]: { loading: false, error: err?.message || `${sourceLabel} chart failed`, points: [], days, customRange }
      }));
    }
  }, [featureScopes.detail_analytics, featureScopes.analytics_refresh, detailScope]);

  const loadAllAnalyticsCharts = useCallback((row: CollectionRow, days = ga4Days, refresh = false) => {
    fetchSingleChartData(row, "ga4", "rank", days, refresh, ga4Range);
    fetchSingleChartData(row, "ga4", "views", days, refresh, ga4Range);
    fetchSingleChartData(row, "semrush", "rank", days, refresh);
    fetchSingleChartData(row, "semrush", "views", days, refresh);
  }, [fetchSingleChartData, ga4Days, ga4Range]);

  useEffect(() => {
    if (selectedCollection && collectionModalTab === "analytics" && canFeature("detail_analytics")) {
      loadAllAnalyticsCharts(selectedCollection);
    }
  }, [selectedCollection, collectionModalTab, loadAllAnalyticsCharts]);

  const latestTimestamps = useMemo(() => {
    const rowsList = data?.rows || [];
    let latestShopify = data?.timestamps?.shopify || "";
    let latestGA4 = data?.timestamps?.ga4 || "";
    let latestSemrush = data?.timestamps?.semrush || "";

    for (const r of rowsList) {
      if (r.synced_at && r.synced_at > latestShopify) latestShopify = r.synced_at;
      if (r.ga4_synced_at && r.ga4_synced_at > latestGA4) latestGA4 = r.ga4_synced_at;
      if (r.semrush_synced_at && r.semrush_synced_at > latestSemrush) latestSemrush = r.semrush_synced_at;
    }

    return {
      shopify: formatDateTime(latestShopify),
      ga4: formatDateTime(latestGA4),
      semrush: formatDateTime(latestSemrush),
    };
  }, [data]);

  const load = async (q = search) => {
    const scope = liveRef.current.readScope;
    if (!mountedRef.current || !scope.canRead) return;
    const version = ++loadVersionRef.current;
    const canContinue = () => mountedRef.current && liveRef.current.readScope === scope && loadVersionRef.current === version;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ store: "tdo", search: q });
      if (scope.metadata) params.set("metadata", "true");
      if (scope.ga4Range) {
        params.set("date_from", scope.ga4Range.start);
        params.set("date_to", scope.ga4Range.end);
      }
      const res = await fetch(`/api/collections?${params}`, {
        headers: authHeaders(),
        credentials: "include",
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : `Collections load failed (${res.status})`);
      if (scope.ga4Range && (payload.ga4_period?.start !== scope.ga4Range.start || payload.ga4_period?.end !== scope.ga4Range.end)) {
        throw new Error("GA4 metrics for the selected dates are unavailable.");
      }
      if (canContinue()) setLoadedData({ scope, payload });
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "Collections load failed");
    } finally {
      if (canContinue()) setLoading(false);
    }
  };

  useEffect(() => {
    const canContinue = beginAction("detail_notes", true);
    if (!canContinue() || collectionModalTab !== "notes") {
      setCollectionNoteDrafts({}); setCollectionAgentNoteDrafts({}); return;
    }
    api.collectionNotes.list()
      .then(rows => {
        if (!canContinue()) return;
        const manager: Record<string, string> = {};
        const agent: Record<string, string> = {};
        Object.entries(rows || {}).forEach(([key, value]) => {
          manager[key] = String(value.manager_note || "");
          agent[key] = String(value.agent_note || "");
        });
        setCollectionNoteDrafts(manager);
        setCollectionAgentNoteDrafts(agent);
      })
      .catch(err => { if (canContinue()) console.warn("Failed to load collection notes", err); });
  }, [featureScopes.detail_notes, detailScope]);

  useEffect(() => {
    setLoadedData(null); setLoading(false); setError("");
    if (!readScope.canRead) return;
    const timer = window.setTimeout(() => load(search), 250);
    return () => window.clearTimeout(timer);
  }, [search, readScope]);

  const refreshFrontendSyncLogs = useCallback(async (refresh = false) => {
    const feature = refresh ? "frontend_logs_refresh" : canNow("frontend_logs") ? "frontend_logs" : "frontend_sync";
    const canContinue = beginAction(feature);
    if (!canContinue()) return;
    try {
      const [status, logs] = await Promise.all([
        api.frontendSync.status(),
        canNow("frontend_logs") ? api.frontendSync.logs(10, refresh) : Promise.resolve({ runs: [] }),
      ]);
      if (!canContinue()) return;
      setFrontendSyncLatest(status.latest || null);
      setFrontendSyncLogs(Array.isArray(logs.runs) ? logs.runs : []);
      setFrontendSyncing(Boolean(status.running || status.latest?.status === "running"));
    } catch (err: any) {
      if (canContinue()) setFrontendSyncMessage(err?.message || "Could not load frontend sync logs");
    }
  }, [featureScopes.frontend_logs, featureScopes.frontend_sync, featureScopes.frontend_logs_refresh]);

  useEffect(() => {
    refreshFrontendSyncLogs();
  }, [refreshFrontendSyncLogs]);

  const runFrontendSync = async () => {
    const canContinue = beginAction("frontend_sync");
    if (!canContinue()) return;
    setFrontendSyncing(true);
    setFrontendSyncMessage("Frontend sync running...");
    setError("");
    try {
      const result = await api.frontendSync.run();
      if (!canContinue()) return;
      if (result.latest) setFrontendSyncLatest(result.latest);
      await refreshFrontendSyncLogs();
      if (!canContinue()) return;
      if (!result.success) throw new Error(result.latest?.message || "Frontend sync failed");
      setFrontendSyncMessage(result.latest?.message || "Frontend sync completed");
    } catch (err: any) {
      if (!canContinue()) return;
      const message = err?.message || "Frontend sync failed";
      setFrontendSyncMessage(message);
      setError(message);
      await refreshFrontendSyncLogs();
    } finally {
      if (canContinue()) setFrontendSyncing(false);
    }
  };

  const sync = async () => {
    const canContinue = beginAction("sync_shopify");
    if (!canContinue()) return;
    setSyncing(true);
    setError("");
    try {
      const res = await fetch("/api/collections/sync?store=tdo", {
        method: "POST",
        headers: authHeaders(),
        credentials: "include",
      });
      const payload = await res.json().catch(() => ({}));
      if (!canContinue()) return;
      if (!res.ok) throw new Error(payload?.detail || `Sync failed (${res.status})`);
      await load(search);
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "Sync failed");
    } finally {
      if (canContinue()) setSyncing(false);
    }
  };

  const syncGa4 = async () => {
    const canContinue = beginAction("sync_ga4");
    if (!canContinue()) return;
    setSyncingGa4(true);
    setError("");
    try {
      const res = await fetch("/api/collections/sync-ga4?store=tdo", {
        method: "POST",
        headers: authHeaders(),
        credentials: "include",
      });
      const payload = await res.json().catch(() => ({}));
      if (!canContinue()) return;
      if (!res.ok) throw new Error(payload?.detail || `GA4 sync failed (${res.status})`);
      await load(search);
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "GA4 sync failed");
    } finally {
      if (canContinue()) setSyncingGa4(false);
    }
  };

  const syncSemrush = async () => {
    const canContinue = beginAction("sync_semrush");
    if (!canContinue()) return;
    setSyncingSemrush(true);
    setError("");
    try {
      const res = await fetch("/api/collections/sync-semrush?store=tdo", {
        method: "POST",
        headers: authHeaders(),
        credentials: "include",
      });
      const payload = await res.json().catch(() => ({}));
      if (!canContinue()) return;
      if (!res.ok) throw new Error(payload?.detail || `Semrush sync failed (${res.status})`);
      await load(search);
    } catch (err: any) {
      if (canContinue()) setError(err?.message || "Semrush sync failed");
    } finally {
      if (canContinue()) setSyncingSemrush(false);
    }
  };


  const fetchMetricChart = async (row: CollectionRow, source: "ga4" | "semrush", metric: "rank" | "views", days: number, target: "modal" | "inline" = "modal", range?: Ga4DateRange | null) => {
    const allowed = beginAction(`${source}_chart`);
    if (!allowed() || liveRef.current.tab !== "overview") return;
    const request = ++chartRequestRef.current;
    const canContinue = () => allowed() && chartRequestRef.current === request && liveRef.current.tab === "overview";
    const collectionUrl = row.url || (row.handle ? `/collections/${row.handle}` : "");
    if (!collectionUrl) return;
    const sourceLabel = source === "semrush" ? "Semrush" : "GA4";
    const setChart = target === "inline" ? setCollectionInlineChart : setGa4Chart;
    const chartDays = range ? diffDays(range.start, range.end) : days;
    const customRange = Boolean(range);
    setChart({ row, source, metric, days: chartDays, customRange, loading: true, error: "", points: [] });
    try {
      const endpoint = source === "semrush" ? "semrush-chart" : "ga4-chart";
      const res = await fetch(`/api/collections/${endpoint}?${collectionChartParams(collectionUrl, days, range)}`, {
        headers: authHeaders(),
        credentials: "include",
      });
      const payload = await res.json().catch(() => ({}));
      if (!canContinue()) return;
      if (!res.ok) throw new Error(payload?.detail || `${sourceLabel} chart failed (${res.status})`);
      if (range && (payload.start_date !== range.start || payload.end_date !== range.end)) throw new Error("GA4 did not return the selected dates.");
      setChart({
        row,
        source,
        metric,
        days: chartDays, customRange,
        loading: false,
        error: "",
        points: Array.isArray(payload?.points) ? payload.points : [],
        startDate: payload?.start_date,
        endDate: payload?.end_date,
      });
    } catch (err: any) {
      if (canContinue()) setChart({ row, source, metric, days: chartDays, customRange, loading: false, error: err?.message || `${sourceLabel} chart failed`, points: [] });
    }
  };

  const openGa4Chart = (row: CollectionRow, metric: "rank" | "views") => {
    setCollectionInlineChart(null);
    fetchMetricChart(row, "ga4", metric, ga4Days, "modal", ga4Range);
  };
  const openSemrushChart = (row: CollectionRow, metric: "rank" | "views") => {
    setCollectionInlineChart(null);
    fetchMetricChart(row, "semrush", metric, ga4Days);
  };
  const openCollectionInlineChart = (row: CollectionRow, source: "ga4" | "semrush", metric: "rank" | "views") => {
    setGa4Chart(null);
    fetchMetricChart(row, source, metric, ga4Days, "inline", source === "ga4" ? ga4Range : null);
  };

  const changeGa4ChartDays = (days: number) => {
    if (!ga4Chart || ga4Chart.loading || (!ga4Chart.customRange && ga4Chart.days === days)) return;
    fetchMetricChart(ga4Chart.row, ga4Chart.source, ga4Chart.metric, days);
  };
  const changeCollectionInlineChartDays = (days: number) => {
    if (!collectionInlineChart || collectionInlineChart.loading || (!collectionInlineChart.customRange && collectionInlineChart.days === days)) return;
    fetchMetricChart(collectionInlineChart.row, collectionInlineChart.source, collectionInlineChart.metric, days, "inline");
  };
  const changeGa4Days = (days: number) => {
    if (syncingGa4) return;
    setGa4Range(null);
    setGa4Days(days);
  };

  const saveCollectionNote = (type: "manager" | "agent", key: string, value: string) => {
    const canContinue = beginAction("notes_edit", true);
    if (!canContinue() || collectionModalTab !== "notes") return;
    if (type === "manager") {
      setCollectionNoteDrafts(prev => ({ ...prev, [key]: value }));
      if (collectionManagerNoteSaveTimer.current) clearTimeout(collectionManagerNoteSaveTimer.current);
      collectionManagerNoteSaveTimer.current = setTimeout(async () => {
        if (!canContinue()) return;
        setSavingCollectionManagerNote(true);
        try {
          await api.collectionNotes.update({ collection_key: key, manager_note: value });
        } catch (err) {
          if (canContinue()) console.warn("Failed to save collection manager note", err);
        } finally {
          if (canContinue()) setSavingCollectionManagerNote(false);
        }
      }, 700);
    } else {
      setCollectionAgentNoteDrafts(prev => ({ ...prev, [key]: value }));
      if (collectionAgentNoteSaveTimer.current) clearTimeout(collectionAgentNoteSaveTimer.current);
      collectionAgentNoteSaveTimer.current = setTimeout(async () => {
        if (!canContinue()) return;
        setSavingCollectionAgentNote(true);
        try {
          await api.collectionNotes.update({ collection_key: key, agent_note: value });
        } catch (err) {
          if (canContinue()) console.warn("Failed to save collection agent note", err);
        } finally {
          if (canContinue()) setSavingCollectionAgentNote(false);
        }
      }, 700);
    }
  };

  const openCollectionDetails = (row: CollectionRow) => {
    if (!canNow("details") || liveRef.current.tab !== "overview" || liveRef.current.readScope !== readScope) return;
    setSelectedCollection(row);
    setCollectionModalTab("overview");
    setCollectionInlineChart(null);
    closeMetricChart();
  };

  const collectionWorkKey = (row: CollectionRow) => `Collection: ${row.name}`;

  const loadCollectionWorkOrders = async (row: CollectionRow) => {
    const canContinue = beginAction("detail_work", true);
    if (!canContinue() || liveRef.current.selectedCollection?.collection_gid !== row.collection_gid) return;
    setCollectionWorkOrdersLoading(true);
    try {
      const rowsList = await api.workOrders.list({ include_archived: false });
      if (!canContinue()) return;
      const name = String(row.name || "").toLowerCase();
      const url = String(row.url || "").toLowerCase();
      const handle = String(row.handle || "").toLowerCase();
      setCollectionWorkOrders((Array.isArray(rowsList) ? rowsList : []).filter((wo: WorkOrderOut) => {
        const imported = String(wo.imported_from || "").toLowerCase();
        const title = String(wo.title || "").toLowerCase();
        return imported === collectionWorkKey(row).toLowerCase() || (!!url && imported.includes(url)) || (!!name && (imported.includes(name) || title.includes(name))) || (!!handle && (imported.includes(handle) || title.includes(handle)));
      }));
    } catch {
      if (canContinue()) setCollectionWorkOrders([]);
    } finally {
      if (canContinue()) setCollectionWorkOrdersLoading(false);
    }
  };

  const handleCollectionWorkOrderStatusChange = async (id: number, status: string) => {
    const canContinue = beginAction("work_actions", true);
    if (!canContinue() || !canNow("detail_work")) return;
    await api.workOrders.updateStatus(id, { status });
    if (canContinue() && selectedCollection) loadCollectionWorkOrders(selectedCollection);
  };

  const handleCollectionWorkOrderPriorityChange = async (id: number, priority: string) => {
    const canContinue = beginAction("work_actions", true);
    if (!canContinue() || !canNow("detail_work")) return;
    await api.workOrders.update(id, { priority });
    if (canContinue() && selectedCollection) loadCollectionWorkOrders(selectedCollection);
  };

  useEffect(() => {
    setCollectionWorkOrders([]); setCollectionWorkOrdersLoading(false);
    if (selectedCollection && collectionModalTab === "work_order" && canFeature("detail_work")) loadCollectionWorkOrders(selectedCollection);
  }, [detailScope, featureScopes.detail_work]);

  const rows = data?.rows || [];

  const toggleSort = (key: SortKey) => {
    setSortKey((currentKey) => {
      if (currentKey === key) {
        setSortDir((currentDir) => (currentDir === "asc" ? "desc" : "asc"));
        return currentKey;
      }
      setSortDir(key === "ga4_rank" || key === "semrush_rank" ? "asc" : "desc");
      return key;
    });
  };

  const displayRows = useMemo(() => {
    return [...rows].sort((a, b) => {
      const valueFor = (row: CollectionRow) => {
        if (sortKey === "products") return Number(row.product_count || 0);
        if (sortKey === "ga4_views") return getGa4Metric(row, ga4Days, "views");
        if (sortKey === "semrush_views") return getSemrushViews(row, ga4Days);
        if (sortKey === "semrush_rank") {
          const semrushRank = Number(row.semrush_rank || 0);
          return semrushRank > 0 ? semrushRank : Number.MAX_SAFE_INTEGER;
        }
        const rank = getGa4Metric(row, ga4Days, "rank");
        return rank > 0 ? rank : Number.MAX_SAFE_INTEGER;
      };
      const valueA = valueFor(a);
      const valueB = valueFor(b);
      const direction = sortDir === "asc" ? 1 : -1;
      if (valueA !== valueB) return (valueA - valueB) * direction;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
  }, [rows, ga4Days, sortKey, sortDir]);

  // Master Template pagination: same control and page sizes as Products.
  const [pageSize, setPageSize] = useUserPreferenceState<number>("collection.pageSize", 50);
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [sortKey, sortDir, ga4Days, pageSize, rows]);
  const totalPages = Math.max(1, Math.ceil(displayRows.length / pageSize));
  const currentPage = Math.min(page, totalPages);


  const ga4ChartPoints = useMemo(() => {
    return (ga4Chart?.points || []).map((point) => ({
      ...point,
      label: formatDate(point.date),
      rankForChart: point.rank > 0 ? point.rank : null,
    }));
  }, [ga4Chart?.points]);

  const ga4ChartTotalViews = useMemo(() => ga4ChartPoints.reduce((sum, point) => sum + Number(point.views || 0), 0), [ga4ChartPoints]);
  const ga4ChartLatestRank = useMemo(() => {
    const latest = [...ga4ChartPoints].reverse().find((point) => Number(point.rank || 0) > 0);
    return latest ? Number(latest.rank) : 0;
  }, [ga4ChartPoints]);

  const chartSourceLabel = ga4Chart?.source === "semrush" ? "Semrush" : "GA4";
  const ga4Tooltip = ({ active, payload, label }: any) => {
    if (!active || !payload?.length) return null;
    const value = Number(payload[0]?.value || 0);
    return (
      <div className="rounded-lg border border-dark-border bg-dark-bg2 px-2.5 py-2 text-xs shadow-xl">
        <div className="mb-1 font-semibold text-dark-text">{label}</div>
        {ga4Chart?.metric === "rank" ? (
          <div className="text-indigo-200">Rank: {value > 0 ? `#${value.toLocaleString()}` : "-"}</div>
        ) : (
          <div className="text-indigo-200">Views: {value.toLocaleString()}</div>
        )}
      </div>
    );
  };
  const lastSyncedAt = useMemo(() => {
    return rows.reduce((latest, row) => {
      if (!row.synced_at) return latest;
      if (!latest) return row.synced_at;
      return new Date(row.synced_at).getTime() > new Date(latest).getTime() ? row.synced_at : latest;
    }, data?.last_synced_at || "");
  }, [rows, data?.last_synced_at]);

  return (
    <PC.Provider sortable resizable panelKey="collection" user={auth.user}>
    <div className="w-full max-w-none space-y-4 p-6">
      <div className="flex w-full flex-wrap items-start justify-between gap-2">
        <div className="shrink-0">
          <PanelTitle className="text-xl font-bold leading-tight text-dark-text">Collection</PanelTitle>
          <p className="mt-1 truncate text-xs text-dark-text3">Shopify GraphQL collection sync from The Dress Outlet</p>
        </div>
        <FilterToolbar updatedAt={lastSyncedAt}
          pinned={tab === "overview" ? <PinnedColumnsDropdown key="overview-pins" {...collectionPins.menuProps} /> : tab === "connection_sheet" ? <PinnedColumnsDropdown key="connection-pins" {...connectionPins.menuProps} /> : null}
          columns={tab === "overview" ? <PC.MasterToolbar native={collectionColumnConfig(collectionColumns)} /> : tab === "connection_sheet" ? <FiltersColumnsDropdown config={collectionColumnConfig(connectionColumns)} /> : null}
          period={canOverview ? { value: ga4Range ? null : ga4Days, options: GA4_WINDOWS, onChange: changeGa4Days, disabled: syncingGa4 } : undefined}
          dateRange={canOverview ? {
            startDate: ga4Range?.start ?? daysAgoISO(ga4Days), endDate: ga4Range?.end ?? daysAgoISO(1), presetsInCalendar: true,
            ariaLabel: "GA4 reporting date range", disabled: syncingGa4,
            onChange: (start, end) => setGa4Range(start && end ? { start, end } : null),
          } : undefined}
          actions={<>
            <button
              ref={frontendSyncLogsButtonRef}
              type="button"
              onClick={() => {
                if (!canNow("frontend_logs")) return;
                setFrontendSyncLogsOpen(open => !open);
                if (!frontendSyncLogsOpen) refreshFrontendSyncLogs();
              }}
              disabled={!canFeature("frontend_logs")}
              aria-label="Show frontend sync logs"
              aria-haspopup="dialog"
              aria-expanded={frontendSyncLogsOpen}
              className="btn-secondary inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center p-0 disabled:opacity-50"
              title="Show frontend sync logs"
            >
              <ClipboardList size={15} aria-hidden="true" />
            </button>
            {frontendSyncLogsOpen && canFeature("frontend_logs") && (
              <AnchoredPopover anchorRef={frontendSyncLogsButtonRef} width={420} onClose={closeFrontendSyncLogs} className="rounded-lg border border-dark-border bg-dark-bg2 shadow-2xl">
                <section role="dialog" aria-label="Frontend Sync Logs">
                  <div className="flex items-center justify-between border-b border-dark-border px-4 py-3">
                    <div>
                      <div className="text-xs font-bold text-dark-text">Frontend Sync Logs</div>
                      <div className="text-[11px] text-dark-text3">Previous Hotyon sync runs</div>
                    </div>
                    <button aria-busy={Boolean(frontendSyncing)} type="button" disabled={(!canFeature("frontend_logs_refresh")) || Boolean(frontendSyncing)} onClick={() => refreshFrontendSyncLogs(true)} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text">
                      <RefreshCw size={13} />
                    <span className="sr-only">{(frontendSyncing) ? "Syncing…" : ""}</span></button>
                  </div>
                  <div className="max-h-[420px] space-y-2 overflow-auto p-3 custom-scrollbar">
                    {frontendSyncLogs.length === 0 ? (
                      <div className="rounded-md border border-dark-border bg-dark-bg px-3 py-6 text-center text-xs text-dark-text3">No frontend sync runs yet.</div>
                    ) : frontendSyncLogs.map((run) => {
                      const ok = run.status === "success";
                      const running = run.status === "running";
                      const failed = run.status === "failed";
                      return (
                        <div key={run.id} className="rounded-md border border-dark-border bg-dark-bg px-3 py-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className={`rounded border px-2 py-0.5 text-[10px] font-bold uppercase ${ok ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : running ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-300" : failed ? "border-red-500/30 bg-red-500/10 text-red-300" : "border-dark-border bg-dark-bg3 text-dark-text3"}`}>{run.status}</span>
                                <span className="font-semibold text-dark-text">{run.mode}</span>
                                <span className="text-dark-text3">{formatDurationMs(run.duration_ms)}</span>
                              </div>
                              <div className="mt-1 truncate text-dark-text3">{formatDateTime(run.started_at)}{run.triggered_by ? ` by ${run.triggered_by}` : ""}</div>
                            </div>
                            <span className="shrink-0 text-[11px] text-dark-text3">#{run.id}</span>
                          </div>
                          {run.message && <div className="mt-2 text-dark-text2">{run.message}</div>}
                          {(run.stdout || run.stderr) && (
                            <details className="mt-2">
                              <summary className="cursor-pointer text-[11px] font-semibold text-indigo-300">Output</summary>
                              {run.stdout && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-black/20 p-2 text-[10px] leading-relaxed text-dark-text2 custom-scrollbar">{run.stdout}</pre>}
                              {run.stderr && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-red-500/10 p-2 text-[10px] leading-relaxed text-red-200 custom-scrollbar">{run.stderr}</pre>}
                            </details>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              </AnchoredPopover>
            )}
          </>}
        />
      </div>

      <div className="tdo-query-controls flex flex-wrap items-center gap-2" role="group" aria-label="Collection search and sync">
        {tab === "overview" && (
          <div className="relative w-[300px] max-w-full">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
            <input type="search" aria-label="Search collections" value={search} onChange={event => setSearch(event.target.value)}
              className="input-field h-9 w-full pl-9 text-xs" placeholder="Search collection, condition, alt..." />
          </div>
        )}
        <RefreshButton variant="secondary" onRefresh={syncGa4} refreshing={syncingGa4} disabled={!canFeature("sync_ga4")}
          label="Sync GA4" busyLabel="GA4 Syncing" />
        <RefreshButton variant="secondary" onRefresh={syncSemrush} refreshing={syncingSemrush} disabled={!canFeature("sync_semrush")}
          label="Sync Semrush" busyLabel="Semrush Syncing" />
        <RefreshButton variant="secondary" onRefresh={runFrontendSync} refreshing={frontendSyncing} disabled={!canFeature("frontend_sync")}
          label="Frontend Sync" busyLabel="Frontend Syncing"
          title={frontendSyncMessage || frontendSyncLatest?.message || "Run Hotyon frontend sync"}
        />
        <RefreshButton variant="secondary" onRefresh={sync} refreshing={syncing} disabled={!canFeature("sync_shopify")}
          label="Sync Shopify" busyLabel="Shopify Syncing" />
      </div>

      {/* Tabs */}
      {!inPanel && <div className="flex gap-1 border-b border-dark-border">
        {([
          { key: "overview", label: "Overview" },
          { key: "connection_sheet", label: "Connection Sheet" },
          { key: "connections", label: "Connection" },
        ] as const).filter(t => canFeature(t.key)).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => { if (canNow(t.key)) setTab(t.key); }}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors border-t border-x border-transparent ${
              tab === t.key
                ? "bg-dark-bg2 text-dark-text border-dark-border border-b-dark-bg2 -mb-px"
                : "text-dark-text3 hover:text-dark-text2"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>}

      {!tab && <div className="rounded-xl border border-dark-border bg-dark-bg2 p-6 text-xs text-dark-text3">No Collection tabs are available for your access.</div>}
      {tab === "connection_sheet" && (
        <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
          <div className="overflow-x-auto">
            <ColorableTable id="CollectionPage-1"><table className="w-full border-separate border-spacing-0 text-left text-xs">
              <thead>
                <PinnedTableRow {...connectionRowProps} className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] font-semibold text-dark-text2">
                  <th className="px-2 py-2.5 min-w-[120px]">Name</th>
                  <th className="px-2 py-2.5 min-w-[100px]">Image</th>
                  <th className="px-2 py-2.5 min-w-[100px]">Collection</th>
                  <th className="px-2 py-2.5 min-w-[140px]">Shopify Admin Link</th>
                  <th className="px-2 py-2.5 min-w-[100px]">Products</th>
                  <th className="px-2 py-2.5 min-w-[150px]">Product Conditions</th>
                  <th className="px-2 py-2.5 min-w-[80px]">ID</th>
                  <th className="px-2 py-2.5 min-w-[100px]">Image Alt</th>
                  <th className="px-2 py-2.5 min-w-[140px]">GA4 Ranking</th>
                  <th className="px-2 py-2.5 min-w-[160px]">GA4 Rank Change Badge</th>
                  <th className="px-2 py-2.5 min-w-[100px]">GA4 Views</th>
                  <th className="px-2 py-2.5 min-w-[140px]">Semrush Ranking</th>
                  <th className="px-2 py-2.5 min-w-[180px]">Semrush Rank Change Badge</th>
                  <th className="px-2 py-2.5 min-w-[120px]">Semrush Views</th>
                </PinnedTableRow>
              </thead>
              <tbody className="divide-y divide-dark-border/50 text-dark-text">
                <PinnedTableRow {...connectionRowProps} className="hover:bg-dark-bg3/50 transition-colors h-10">
                  <td className="px-2 py-2 font-semibold text-dark-text">Connection</td>
                  <td className="px-2 py-2 text-dark-text2">Shopify</td>
                  <td className="px-2 py-2 text-dark-text2">Shopify</td>
                  <td className="px-2 py-2 text-dark-text2">Shopify</td>
                  <td className="px-2 py-2 text-dark-text2">Shopify</td>
                  <td className="px-2 py-2 text-dark-text2">Shopify</td>
                  <td className="px-2 py-2 text-dark-text2">Shopify</td>
                  <td className="px-2 py-2 text-dark-text2">Shopify</td>
                  <td className="px-2 py-2">
                    <div className="text-dark-text2">GA4</div>
                    <div className="text-[10px] text-dark-text3 mt-0.5">Rank by selected window pageviews</div>
                  </td>
                  <td className="px-2 py-2">
                    <div className="text-dark-text2">GA4</div>
                    <div className="text-[10px] text-dark-text3 mt-0.5">Previous rank - current rank</div>
                  </td>
                  <td className="px-2 py-2 text-dark-text2">GA4</td>
                  <td className="px-2 py-2 text-dark-text2">Semrush</td>
                  <td className="px-2 py-2 text-dark-text2">Semrush</td>
                  <td className="px-2 py-2 text-dark-text2">Semrush</td>
                </PinnedTableRow>
                <PinnedTableRow {...connectionRowProps} className="hover:bg-dark-bg3/50 transition-colors h-10">
                  <td className="px-2 py-2 font-semibold text-dark-text">Updated At</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.shopify}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.shopify}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.shopify}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.shopify}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.shopify}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.shopify}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.shopify}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.ga4}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.ga4}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.ga4}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.semrush}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.semrush}</td>
                  <td className="px-2 py-2 text-dark-text2">{latestTimestamps.semrush}</td>
                </PinnedTableRow>
              </tbody>
            </table></ColorableTable>
          </div>
        </div>
      )}

      {tab === "overview" && (
      <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
        <div className="border-b border-dark-border px-5 py-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-dark-text">
            <Layers size={16} className="text-indigo-400" /> Collections
          </div>
          <div className="mt-1 text-xs text-dark-text3">Showing {rows.length.toLocaleString()} of {(data?.total || rows.length).toLocaleString()} rows</div>
        </div>

        {error && <div role="alert" className="flex items-center justify-between gap-3 border-b border-red-500/20 bg-red-500/10 px-5 py-3 text-xs text-red-300"><span>{error}</span><button type="button" className="btn-secondary shrink-0" disabled={loading} onClick={() => void load()}>Retry</button></div>}

        <PageLoadingBoundary skeletonKey="collection" tab={tab} contentOnly
          scope="page"
          name="Collections"
          variant="table"
          loading={loading && !data}
          error={Boolean(error)}
          rowHeight={68}
          columns={collectionPins.order.map(key => ({ key, label: COLLECTION_COLUMNS_BY_KEY.get(key)?.label ?? key, width: COLLECTION_COLUMNS_BY_KEY.get(key)?.width, kind: key === "image" ? "empty" : "text" }))}
        >
        <div className="max-h-[calc(100vh-150px)] overflow-auto custom-scrollbar">
          <AdjustableColumnsProvider scope="collection.overview" columns={COLLECTION_COLUMNS} order={collectionColumns.orderedColumns.map(column => column.key)}
            onOrderChange={collectionColumns.setOrder} locked={collectionPins.rowProps.pinned} disabled={!canOverview}>
          <ColorableTable id="CollectionPage-2"><CollectionOverviewTable keys={collectionPins.order}>
            <colgroup>
              {collectionPins.order.map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={COLLECTION_COLUMNS_BY_KEY.get(key)?.width ?? 120} />)}
              <PC.Cols />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-dark-bg2 text-[10px] uppercase tracking-wide text-dark-text3 shadow-[0_1px_0_rgb(var(--border))]">
              <PinnedTableRow {...collectionRowProps} className="border-b-2 border-dark-border">
                <th className={PRODUCT_TABLE_HEADER_CELL}>Image</th>
                <th className={PRODUCT_TABLE_HEADER_CELL}>Collection</th>
                <th className={PRODUCT_TABLE_HEADER_CELL}><ProductTableSortButton direction={sortKey === "products" ? sortDir : undefined} onSort={() => toggleSort("products")}>Products</ProductTableSortButton></th>
                <th className={PRODUCT_TABLE_HEADER_CELL}>Product Conditions</th>
                <th className={PRODUCT_TABLE_HEADER_CELL}>ID</th>
                <th className={PRODUCT_TABLE_HEADER_CELL}>Image Alt</th>
                <th className={PRODUCT_TABLE_HEADER_CELL}><ProductTableSortButton direction={sortKey === "ga4_rank" ? sortDir : undefined} onSort={() => toggleSort("ga4_rank")}>GA4 Ranking</ProductTableSortButton></th>
                <th className={PRODUCT_TABLE_HEADER_CELL}><ProductTableSortButton direction={sortKey === "ga4_views" ? sortDir : undefined} onSort={() => toggleSort("ga4_views")}>GA4 Views</ProductTableSortButton></th>
                <th className={PRODUCT_TABLE_HEADER_CELL}><ProductTableSortButton direction={sortKey === "semrush_rank" ? sortDir : undefined} onSort={() => toggleSort("semrush_rank")}>Semrush Ranking</ProductTableSortButton></th>
                <th className={PRODUCT_TABLE_HEADER_CELL}><ProductTableSortButton direction={sortKey === "semrush_views" ? sortDir : undefined} onSort={() => toggleSort("semrush_views")}>Semrush Views</ProductTableSortButton></th>
                <PC.Headers />
              </PinnedTableRow>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={collectionRowProps.visibleKeys.length} className="px-4 py-16 text-center text-dark-text3">No collection data found. Click Sync Shopify.</td><PC.Spacer /></tr>
              ) : <PC.DataRows rows={displayRows} rowId={row => row.collection_gid} offset={(currentPage - 1) * pageSize} limit={pageSize}>{row => (
                <PinnedTableRow {...collectionRowProps} key={row.collection_gid} className="h-[68px] border-b border-dark-border/50 hover:bg-dark-bg3/50">
                  <td className="px-2 py-2 text-center">
                    {row.image_url ? (
                      <div className="group relative inline-block align-middle">
                        <button type="button" disabled={!canFeature("image")} onClick={() => { if (canNow("image")) setEnlargedImg(row.image_url); }} className="block h-11 w-11 overflow-hidden rounded-md border border-dark-border bg-dark-bg3 cursor-pointer">
                          <img src={row.image_url} alt={row.image_alt || row.name} className="h-full w-full object-cover" loading="lazy" />
                        </button>
                        {canFeature("image") && <div className="absolute left-12 top-0 z-30 hidden h-52 w-40 overflow-hidden rounded-xl border border-dark-border bg-dark-bg3 shadow-2xl group-hover:block">
                          <img src={row.image_url} alt={row.image_alt || row.name} className="h-full w-full object-cover" />
                        </div>}
                      </div>
                    ) : <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3"><ImageIcon size={16} /></div>}
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex min-w-0 items-center justify-center gap-2">
                      <div className="min-w-0 flex-1 text-center">
                        <button
                          type="button"
                          disabled={!canFeature("details")} onClick={() => openCollectionDetails(row)}
                          className="block w-full truncate text-center font-semibold text-dark-text hover:text-indigo-200 hover:underline"
                          title={row.name || ""}
                        >
                          {row.name || "-"}
                        </button>
                        <div className="mt-1 truncate text-xs text-dark-text3" title={row.handle || ""}>{row.handle || "-"}</div>
                      </div>
                      {collectionAdminLink(row) ? (
                        <a href={collectionAdminLink(row)} target="_blank" rel="noreferrer" title="Open collection in Shopify admin" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-sky-500/20 bg-sky-500/10 text-sky-300 hover:text-sky-200">
                          <ExternalLink size={14} />
                        </a>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-2 py-2 text-center font-semibold text-indigo-200">{Number(row.product_count || 0).toLocaleString()}</td>
                  <td className="px-2 py-2">
                    <div className="max-h-11 overflow-hidden text-center text-dark-text2" title={row.product_condition || ""}>{formatCondition(row.product_condition)}</div>
                  </td>
                  <td className="px-2 py-2 text-center font-mono text-xs text-dark-text2">{row.collection_id || "-"}</td>
                  <td className="px-2 py-2">
                    {Number(row.image_alt_available) > 0 ? (
                      <div className="flex min-w-0 items-center justify-center gap-2" title={row.image_alt}>
                        {row.image_url ? (
                          <div className="group relative shrink-0">
                            <button type="button" disabled={!canFeature("image")} onClick={() => { if (canNow("image")) setEnlargedImg(row.image_url); }} className="block h-8 w-8 overflow-hidden rounded border border-emerald-500/25 bg-dark-bg3 cursor-pointer">
                              <img src={row.image_url} alt={row.image_alt || row.name} className="h-full w-full object-cover" loading="lazy" />
                            </button>
                            {canFeature("image") && <div className="absolute left-9 top-0 z-30 hidden h-52 w-40 overflow-hidden rounded-xl border border-dark-border bg-dark-bg3 shadow-2xl group-hover:block">
                              <img src={row.image_url} alt={row.image_alt || row.name} className="h-full w-full object-cover" />
                            </div>}
                          </div>
                        ) : null}
                        <div className="min-w-0 text-center">
                          <div className="mb-1 inline-flex rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold leading-none text-emerald-300">Yes</div>
                          <div className="line-clamp-2 text-xs leading-4 text-dark-text">{row.image_alt || "Alt text available"}</div>
                        </div>
                      </div>
                    ) : (
                      <span className="block text-center text-dark-text3">No</span>
                    )}
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex items-center justify-center gap-2">
                      <button type="button" disabled={!canFeature("ga4_chart")} onClick={() => openGa4Chart(row, "rank")} className="font-semibold text-dark-text hover:text-indigo-200 hover:underline">{getGa4Metric(row, ga4Days, "rank") > 0 ? `#${getGa4Metric(row, ga4Days, "rank").toLocaleString()}` : "-"}</button>
                      <span className={`rounded border px-1.5 py-0.5 text-[11px] font-bold leading-none ${rankChangeTone(getGa4Metric(row, ga4Days, "rank_change"))}`}>{formatRankChange(getGa4Metric(row, ga4Days, "rank_change"))}</span>
                    </div>
                  </td>
                  <td className="px-2 py-2 text-center"><button type="button" disabled={!canFeature("ga4_chart")} onClick={() => openGa4Chart(row, "views")} className="font-semibold text-sky-200 hover:text-sky-100 hover:underline">{getGa4Metric(row, ga4Days, "views").toLocaleString()}</button></td>
                  <td className="px-2 py-2">
                    <div className="flex items-center justify-center gap-2">
                      <button type="button" disabled={!canFeature("semrush_chart")} onClick={() => openSemrushChart(row, "rank")} className="font-semibold text-dark-text hover:text-indigo-200 hover:underline">{Number(row.semrush_rank || 0) > 0 ? `#${Number(row.semrush_rank || 0).toLocaleString()}` : "-"}</button>
                      <span className={`rounded border px-1.5 py-0.5 text-[11px] font-bold leading-none ${rankChangeTone(getSemrushRankChange(row, ga4Days))}`}>{formatRankChange(getSemrushRankChange(row, ga4Days))}</span>
                    </div>
                  </td>
                  <td className="px-2 py-2 text-center"><button type="button" disabled={!canFeature("semrush_chart")} onClick={() => openSemrushChart(row, "views")} className="font-semibold text-cyan-200 hover:text-cyan-100 hover:underline">{getSemrushViews(row, ga4Days).toLocaleString()}</button></td>
                  <PC.Cells rowId={row.collection_gid} />
                </PinnedTableRow>
              )}</PC.DataRows>}
            </tbody>
          </CollectionOverviewTable></ColorableTable>
          </AdjustableColumnsProvider>
        </div>
        {displayRows.length > 0 && <ProductTablePagination page={currentPage} totalPages={totalPages} pageSize={pageSize} totalCount={displayRows.length}
          onPageChange={setPage} pageSizeOptions={[25, 50, 100, 200]} onPageSizeChange={setPageSize} noun="collections" />}
        </PageLoadingBoundary>
      </div>
      )}

      {tab === "connections" && (
        <div className="space-y-4">
          <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
            <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
            <div>
              <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Connection Diagnostics</h4>
              <p className="text-[11px] text-dark-text3 mt-0.5">
                This dashboard pulls real-time and cached data from the following third-party integrations and platforms.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Shopify API */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                    <ShoppingBag size={15} className="text-emerald-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Shopify API</h4>
                    <p className="text-[9px] text-dark-text3">Admin GraphQL Engine</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Syncs every smart and custom collection from The Dress Outlet — titles, handles, product counts, product conditions, and collection images with alt text.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Collection list", "Products count", "Product conditions", "Image alt"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Store:</span>
                  <span className="text-dark-text2 font-semibold text-right">The Dress Outlet (tdo)</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Sync endpoint:</span>
                  <span className="text-dark-text2 font-semibold text-right">/api/collections/sync</span>
                </div>
              </div>
              <a href="https://admin.shopify.com/store/thedressoutlet/collections" target="_blank" rel="noreferrer" className="mt-3 inline-block text-[10px] text-indigo-400 hover:text-indigo-300 underline font-semibold">
                Open in Shopify
              </a>
            </div>

            {/* Google Analytics 4 */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                    <BarChart3 size={15} className="text-indigo-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Analytics 4</h4>
                    <p className="text-[9px] text-dark-text3">Collection traffic stats</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Pulls collection pageviews and organic ranking aggregated over 7d, 14d, 30d, and 60d windows, along with rank-change deltas.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["GA4 Ranking", "GA4 Views", "Rank change", "Trend charts"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Windows:</span>
                  <span className="text-dark-text2 font-semibold text-right">7 / 14 / 30 / 60 days</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Sync endpoint:</span>
                  <span className="text-dark-text2 font-semibold text-right">/api/collections/sync-ga4</span>
                </div>
              </div>
              <a href="https://analytics.google.com/analytics/web/#/p348087917/" target="_blank" rel="noreferrer" className="mt-3 inline-block text-[10px] text-indigo-400 hover:text-indigo-300 underline font-semibold">
                Open GA4 property
              </a>
            </div>

            {/* Semrush */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-orange-500/10 flex items-center justify-center">
                    <TrendingUp size={15} className="text-orange-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Semrush</h4>
                    <p className="text-[9px] text-dark-text3">Organic search metrics</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Reads Semrush organic ranking and estimated visibility for each collection URL, including historical rank-change deltas.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Semrush Ranking", "Semrush Views", "Rank change", "Semrush charts"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Sync endpoint:</span>
                  <span className="text-dark-text2 font-semibold text-right">/api/collections/sync-semrush</span>
                </div>
              </div>
              <a href="https://docs.google.com/spreadsheets/d/1FtTzwAmRNZOevSU5MXuIehOc86aXWT-c2h0tz3QfD9I/edit#gid=1251693627" target="_blank" rel="noreferrer" className="mt-3 inline-block text-[10px] text-indigo-400 hover:text-indigo-300 underline font-semibold">
                Open Source Sheet
              </a>
            </div>

            {/* SQLite Database */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                    <Database size={15} className="text-indigo-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">SQLite Database (data.db)</h4>
                    <p className="text-[9px] text-dark-text3">Local SQL storage</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Persists synced collection rows and their GA4 / Semrush metric history so the table loads instantly without re-hitting each API on every visit.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Collection table", "Metric history", "Sort & search"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Read endpoint:</span>
                  <span className="text-dark-text2 font-semibold text-right">/api/collections</span>
                </div>
              </div>
              <p className="mt-3 text-[10px] text-dark-text3/80 italic leading-relaxed">
                No external link — data.db is a local server-side database file, not a web page. Read through the API above.
              </p>
            </div>
          </div>
        </div>
      )}

      {selectedCollection && tab === "overview" && canFeature("details") && data && (() => {
        const row = selectedCollection;
        const collectionIndex = displayRows.findIndex(item => item.collection_gid === row.collection_gid);
        const navigateCollection = (direction: -1 | 1) => {
          if (loading || collectionIndex < 0 || !canNow("details")) return;
          const next = displayRows[collectionIndex + direction];
          if (next) openCollectionDetails(next);
        };
        const navigationButtonClass = "flex h-6 w-6 items-center justify-center rounded text-dark-text2 transition-colors hover:bg-dark-bg3 hover:text-dark-text disabled:pointer-events-none disabled:opacity-30";
        const adminUrl = collectionAdminLink(row);
        const ga4Rank = getGa4Metric(row, ga4Days, "rank");
        const ga4Views = getGa4Metric(row, ga4Days, "views");
        const ga4Change = getGa4Metric(row, ga4Days, "rank_change");
        const semrushRank = Number(row.semrush_rank || 0);
        const semrushViews = getSemrushViews(row, ga4Days);
        const semrushChange = getSemrushRankChange(row, ga4Days);
        const noteKey = row.collection_gid || row.collection_id || row.name;
        const activeInlineChart = collectionInlineChart && collectionInlineChart.row.collection_gid === row.collection_gid ? collectionInlineChart : null;
        const details = [
          { label: "Handle", value: row.handle || "-", tone: "border-indigo-500/25 bg-indigo-500/10 text-indigo-200" },
          { label: "Products", value: Number(row.product_count || 0).toLocaleString(), tone: "border-emerald-500/25 bg-emerald-500/10 text-emerald-200" },
          { label: "Collection ID", value: row.collection_id || "-", tone: "border-sky-500/25 bg-sky-500/10 text-sky-200" },
          { label: "Type", value: row.collection_type || "-", tone: "border-violet-500/25 bg-violet-500/10 text-violet-200" },
          { label: "Image Alt", value: Number(row.image_alt_available) > 0 ? "Yes" : "No", tone: Number(row.image_alt_available) > 0 ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-200" : "border-dark-border bg-dark-bg3 text-dark-text3" },
        ];
        const inlineChartPoints = (activeInlineChart?.points || []).map((point) => ({
          ...point,
          label: formatDate(point.date),
          rankForChart: point.rank > 0 ? point.rank : null,
        }));
        const inlineChartSourceLabel = activeInlineChart?.source === "semrush" ? "Semrush" : "GA4";
        const inlineChartTooltip = ({ active, payload, label }: any) => {
          if (!active || !payload?.length) return null;
          const value = Number(payload[0]?.value || 0);
          return (
            <div className="rounded-lg border border-dark-border bg-dark-bg2 px-2.5 py-2 text-xs shadow-xl">
              <div className="mb-1 font-semibold text-dark-text">{label}</div>
              {activeInlineChart?.metric === "rank" ? (
                <div className="text-indigo-200">Rank: {value > 0 ? "#" + value.toLocaleString() : "-"}</div>
              ) : (
                <div className="text-indigo-200">Views: {value.toLocaleString()}</div>
              )}
            </div>
          );
        };
        return createPortal(
          <>
            {/* Starts right of the sidebar, like the shared pop-ups (Layout folds the secondary panel while it is open). */}
            <div className="tdo-dialog-scrim fixed inset-y-0 right-0 z-[90] bg-black/60" style={{ left: "var(--tdo-sidebar-w, 60px)" }} onClick={() => setSelectedCollection(null)} />
            <div className="fixed inset-y-0 right-0 z-[91] flex items-center justify-center p-3 sm:p-6" style={{ left: "var(--tdo-sidebar-w, 60px)" }} onClick={() => setSelectedCollection(null)}>
              <div className="flex h-[88vh] max-h-full w-full min-w-0 gap-4" onClick={(e) => e.stopPropagation()}>
                <div role="dialog" aria-modal="true" aria-labelledby="collection-popup-title" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
                  <PopupHeader navigation={<>                          <button type="button" title="Previous collection" aria-label="Previous collection" disabled={loading || collectionIndex <= 0 || !canFeature("details")} onClick={() => navigateCollection(-1)} className={navigationButtonClass}><ChevronLeft size={16} /></button>
                          {collectionIndex >= 0 && <span className="tabular-nums text-dark-text3" aria-label="Collection position">{collectionIndex + 1}</span>}
                          <button type="button" title="Next collection" aria-label="Next collection" disabled={loading || collectionIndex < 0 || collectionIndex >= displayRows.length - 1 || !canFeature("details")} onClick={() => navigateCollection(1)} className={navigationButtonClass}><ChevronRight size={16} /></button>
</>} crumbs={<> <span className="h-2 w-2 rounded-sm bg-violet-500" /><span>Collections</span><ChevronRight size={12} className="shrink-0" aria-hidden="true" /><span className="truncate">{row.name || "Collection"}</span></>} kind={<span className="tm-pillbtn"><Layers size={13} />Collection</span>}
                    title={<h2 id="collection-popup-title" className="tm-ttl" title={row.name}>{row.name || "Collection"}</h2>}
                    review={{ kind: "collection", label: "Collection" }} actions={<>{canManageCollectionAccess && (
                        <div className="hidden w-fit max-w-[760px] rounded-md border border-dark-border bg-dark-bg px-1.5 py-1 lg:block">
                          <div className="flex min-w-0 items-center justify-end gap-1.5">
                            <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-dark-text3">
                              <Users size={12} className="text-indigo-300" />
                              <span className="hidden xl:inline">{collectionAccessTabLabels[collectionModalTab || ""] ?? "Tab"} Access</span>
                            </div>
                            <div className="relative w-[170px] shrink-0">
                              <button
                                type="button"
                                onClick={() => { if (canNow("access")) setCollectionAccessDropdownOpen(open => !open); }}
                                className="input-field flex h-7 w-full items-center justify-between gap-1.5 px-2 text-left text-[10px]"
                              >
                                <span className="truncate">
                                  {selectedCollectionAccessIds.length === 0
                                    ? "Select users"
                                    : selectedCollectionAccessIds.length === 1
                                      ? collectionAccessUsers.find(u => Number(u.user_id) === selectedCollectionAccessIds[0])?.name || "1 user selected"
                                      : `${selectedCollectionAccessIds.length} users selected`}
                                </span>
                                <ChevronDown size={13} className={`shrink-0 text-dark-text3 transition-transform ${collectionAccessDropdownOpen ? "rotate-180" : ""}`} />
                              </button>
                              {collectionAccessDropdownOpen && (
                                <div className="absolute left-0 top-full z-50 mt-1 w-80 rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/50">
                                  <div className="mb-1 flex items-center justify-between gap-2 border-b border-dark-border/70 pb-1.5 text-[10px]">
                                    <button
                                      type="button"
                                      onClick={() => { if (canNow("access")) setCollectionAccessSelectedUsers(Object.fromEntries(collectionAccessUsers.map(u => [u.user_id, true])) as Record<number, boolean>); }}
                                      className="font-semibold text-indigo-300 hover:text-indigo-200"
                                    >
                                      Select all
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => { if (canNow("access")) setCollectionAccessSelectedUsers({}); }}
                                      className="font-semibold text-red-300 hover:text-red-200"
                                    >
                                      Clear
                                    </button>
                                  </div>
                                  <div className="custom-scrollbar max-h-56 space-y-1 overflow-y-auto pr-1">
                                    {<PageLoadingBoundary loading={Boolean(collectionAccessLoading)} compact skeleton={<PageSkeleton name="users" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-center gap-2"><SkBlock width={18} height={18} /><SkBlock width="65%" height={10} /></div>)}</div></PageSkeleton>}>{(collectionAccessLoading) ? null : (collectionAccessUsers.length === 0 ? (
                                      <div className="px-2 py-3 text-center text-[11px] text-dark-text3">No access users</div>
                                    ) : collectionAccessUsers.map(user => {
                                      const checked = Boolean(collectionAccessSelectedUsers[user.user_id]);
                                      const rule = getCollectionAccessUserRule(user.user_id);
                                      return (
                                        <button
                                          key={user.user_id}
                                          type="button"
                                          onClick={() => { if (canNow("access")) setCollectionAccessSelectedUsers(prev => ({ ...prev, [user.user_id]: !prev[user.user_id] })); }}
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
                                            <button type="button" disabled={collectionAccessSaving || !canFeature("access_edit")} onClick={() => saveCollectionAccessUserRule(user.user_id, "can_view", !rule.can_view)} className={`flex h-6 w-6 items-center justify-center rounded border transition-colors disabled:opacity-50 ${rule.can_view ? "border-indigo-500/50 bg-indigo-500/25 text-indigo-100" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title={`${user.name} view`}><Eye size={12} /></button>
                                            <button type="button" disabled={collectionAccessSaving || !canFeature("access_edit")} onClick={() => saveCollectionAccessUserRule(user.user_id, "can_edit", !rule.can_edit)} className={`flex h-6 w-6 items-center justify-center rounded border transition-colors disabled:opacity-50 ${rule.can_edit ? "border-emerald-500/50 bg-emerald-500/25 text-emerald-100" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`} title={`${user.name} edit`}><Edit2 size={12} /></button>
                                          </span>
                                        </button>
                                      );
                                    }))}</PageLoadingBoundary>}
                                  </div>
                                </div>
                              )}
                            </div>
                            {(() => {
                              const rule = getSelectedCollectionAccessRule();
                              return (
                                <>
                                  <button
                                    type="button"
                                    disabled={selectedCollectionAccessIds.length === 0 || !canFeature("access_edit")}
                                    onClick={() => setSelectedCollectionTabAccess("can_view", !rule.can_view)}
                                    className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${rule.can_view ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}
                                    title="View access"
                                  >
                                    <Eye size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={selectedCollectionAccessIds.length === 0 || !canFeature("access_edit")}
                                    onClick={() => setSelectedCollectionTabAccess("can_edit", !rule.can_edit)}
                                    className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${rule.can_edit ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"}`}
                                    title="Edit access"
                                  >
                                    <Edit2 size={12} />
                                  </button>
                                </>
                              );
                            })()}
                            <button aria-busy={Boolean(collectionAccessSaving)}
                              type="button"
                              disabled={selectedCollectionAccessIds.length === 0 || collectionAccessSaving || !canFeature("access_edit")}
                              onClick={saveSelectedCollectionTabAccess}
                              className="ml-0 flex h-7 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-1.5 text-[10px] font-bold text-indigo-200 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {collectionAccessSaved ? <Check size={12} className="text-emerald-300" /> : <Shield size={12} />}
                              {collectionAccessSaving ? "Saving" : collectionAccessSaved ? "Saved" : "Save"}
                            </button>
                          </div>
                          {collectionAccessError && <div className="mt-1 text-[10px] font-semibold text-red-300">{collectionAccessError}</div>}
                        </div>
                      )}

                      {!showCollectionWorkPanel && canFeature("work_panel") && (
                        <button
                          type="button"
                          onClick={() => { if (canNow("work_panel")) setShowCollectionWorkPanel(true); }}
                          className="flex items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-bold text-indigo-300 hover:bg-indigo-500/25 transition-colors"
                          title="Open Work Panel"
                        >
                          <ClipboardList size={13} />
                          <span>Work</span>
                        </button>
                      )}

                      {adminUrl && <a href={adminUrl} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-sky-500/25 bg-sky-500/10 px-2.5 text-xs font-bold text-sky-200 hover:bg-sky-500/15"><ExternalLink size={13} /> Shopify</a>}
                      <button type="button" onClick={() => setSelectedCollection(null)} aria-label="Close collection" className="flex h-8 w-8 items-center justify-center rounded-lg border border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"><X size={16} /></button>
</>} />

                  <ProductPopupTabs
                    tabs={[
                      { id: "overview", label: "Overview", icon: <Layers size={14} /> },
                      { id: "work_order", label: "Work", icon: <ClipboardList size={14} /> },
                      { id: "analytics", label: "Analytics", icon: <TrendingUp size={14} /> },
                      { id: "notes", label: "Notes", icon: <StickyNote size={14} /> },
                    ].filter(item => canFeature(detailTabFeature(item.id)))}
                    active={collectionModalTab || ""}
                    onChange={id => {
                      if (!canNow(detailTabFeature(id))) return;
                      setCollectionModalTab(id as typeof requestedModalTab);
                      if (id === "work_order" && canNow("work_panel")) setShowCollectionWorkPanel(true);
                    }}
                  />

                  {/* Tab Content */}
                  <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar px-5 py-4">
                    {!collectionModalTab && <div className="text-xs text-dark-text3">No collection detail tabs are available for your access.</div>}
                    {collectionModalTab === "overview" && (
                      <div className="space-y-4">
                        <section className="rounded-lg border border-dark-border bg-dark-bg2 p-4 shadow-sm">
                          <div className="mb-3 flex items-start gap-3">
                            {row.image_url && <img src={row.image_url} alt={row.image_alt || row.name} className="h-12 w-12 shrink-0 rounded-md border border-dark-border object-cover" />}
                            <div className="min-w-0">
                              <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Collection Detail</div>
                              <h3 className="break-words text-lg font-bold text-dark-text">{row.name || "Collection"}</h3>
                              <div className="text-xs text-dark-text3">/{row.handle || "-"}</div>
                            </div>
                          </div>
                          <dl className="grid grid-cols-1 gap-3 border-t border-dark-border pt-3 sm:grid-cols-2 lg:grid-cols-5">
                            {details.map(item => <div key={item.label} className="min-w-0"><dt className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">{item.label}</dt><dd className="break-words text-xs font-semibold text-dark-text">{item.value}</dd></div>)}
                          </dl>
                        </section>
                        <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
                          <div className="mb-3 flex items-center gap-2 border-b border-dark-border pb-3"><Database size={13} className="text-dark-text3" /><h3 className="text-[10px] font-semibold uppercase tracking-wider text-dark-text">Collection Details</h3></div>
                          <div className="text-xs leading-6 text-dark-text2">
                            <div><span className="font-bold text-dark-text">Product conditions:</span> {formatCondition(row.product_condition)}</div>
                            <div><span className="font-bold text-dark-text">Image alt:</span> {row.image_alt || "No alt text"}</div>
                            <div><span className="font-bold text-dark-text">Shopify updated:</span> {formatDateTime(row.updated_at_shopify)}</div>
                            <div><span className="font-bold text-dark-text">Synced:</span> {formatDateTime(row.synced_at)}</div>
                            {row.url && <div className="break-all"><span className="font-bold text-dark-text">URL:</span> {row.url}</div>}
                          </div>
                        </section>
                      </div>
                    )}

                    {collectionModalTab === "work_order" && (
                      <div className="space-y-4">
                        <div className="flex items-center gap-3"><div className="flex h-7 w-7 items-center justify-center rounded-lg border border-amber-500/25 bg-amber-500/10"><ClipboardList size={13} className="text-amber-300" /></div><h3 className="text-[11px] font-bold uppercase tracking-wider text-amber-300">Collection Work Orders</h3><span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-200">{collectionWorkOrders.length} linked</span><div className="flex-1 h-px bg-gradient-to-r from-amber-500/30 to-transparent" /><button type="button" disabled={!canFeature("assign_task")} onClick={() => { if (canNow("assign_task")) setAssignCollectionTask(row); }} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/15"><ClipboardList size={12} /> Assign Task</button></div>
                        <div className="min-h-[220px] h-[48vh]">
                          {<PageLoadingBoundary loading={Boolean(collectionWorkOrdersLoading)} compact skeleton={<PageSkeleton name="Collection work orders" variant="detail" className="!min-h-0 !h-auto"><div className="flex gap-3 overflow-hidden">{["Pending Approval", "To Do", "In Progress", "On Hold", "Done"].map(status => <div key={status} className="min-w-[180px] flex-1 space-y-3 rounded-md border border-dark-border p-3"><div className="text-xs font-semibold text-dark-text2">{status}</div><SkCardGrid count={2} columns={1} cardHeight={100} /></div>)}</div></PageSkeleton>}>{(collectionWorkOrdersLoading) ? null : (collectionWorkOrders.length === 0 ? <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-white/[0.06] bg-white/[0.02] text-center"><FileText size={28} className="mb-2 text-dark-text3" /><div className="text-xs font-semibold text-dark-text2">No collection work orders yet.</div><button type="button" disabled={!canFeature("assign_task")} onClick={() => { if (canNow("assign_task")) setAssignCollectionTask(row); }} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/15"><ClipboardList size={12} /> Assign Task</button></div> : <WorkOrderKanban key={String(canFeature("work_actions")) + row.collection_gid} workOrders={collectionWorkOrders} isAdmin={true} canEdit={canFeature("work_actions")} sourceKey={String(auth.user?.id) + ":" + row.collection_gid} onSelectWorkOrder={(id: number) => setSelectedCollectionWorkOrderId(id)} onStatusChange={handleCollectionWorkOrderStatusChange} onPriorityChange={handleCollectionWorkOrderPriorityChange} onUpdated={() => loadCollectionWorkOrders(row)} />)}</PageLoadingBoundary>}
                        </div>
                      </div>
                    )}

                    {collectionModalTab === "analytics" && (
                      <section className="space-y-4">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10">
                              <BarChart3 size={13} className="text-emerald-300" />
                            </div>
                            <h3 className="text-[11px] font-bold uppercase tracking-wider text-emerald-200">Live Analytics Graphs</h3>
                          </div>
                          <button
                            type="button"
                            disabled={!canFeature("analytics_refresh")}
                            onClick={() => loadAllAnalyticsCharts(row, ga4Days, true)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg3 px-2.5 py-1 text-[10px] font-semibold text-dark-text2 hover:text-dark-text transition-colors"
                          >
                            <RefreshCw size={12} /> Refresh All
                          </button>
                        </div>

                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                          {/* 1. GA4 Rank */}
                          <div className="rounded-xl border border-indigo-500/25 bg-dark-bg2/80 p-4 shadow-lg shadow-black/20">
                            <div className="mb-3 flex items-center justify-between">
                              <div>
                                <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">GA4 Rank</div>
                                <div className="text-xl font-bold text-dark-text">{ga4Rank > 0 ? `#${ga4Rank.toLocaleString()}` : "-"}</div>
                              </div>
                              <div className="flex gap-1">
                                {GA4_WINDOWS.map((days) => (
                                  <button
                                    key={days}
                                    type="button"
                                    onClick={() => fetchSingleChartData(row, "ga4", "rank", days)}
                                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                                      !analyticsChartsData.ga4_rank.customRange && analyticsChartsData.ga4_rank.days === days
                                        ? "border border-indigo-400 bg-indigo-500/25 text-indigo-200"
                                        : "border border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"
                                    }`}
                                  >
                                    {days}d
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="h-[200px]">
                              {<PageLoadingBoundary loading={Boolean(analyticsChartsData.ga4_rank.loading)} compact skeleton={<PageSkeleton name="GA4 rank" variant="detail" className="!min-h-0 !h-auto"><SkChart type="bar" height={200} /></PageSkeleton>}>{(analyticsChartsData.ga4_rank.loading) ? null : (analyticsChartsData.ga4_rank.points.length > 0 ? (
                                <ResponsiveContainer width="100%" height="100%">
                                  <BarChart data={analyticsChartsData.ga4_rank.points.map(p => ({ ...p, label: formatDate(p.date), rankForChart: p.rank > 0 ? p.rank : null }))}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                                    <XAxis dataKey="date" tick={{ fontSize: 8, fill: "rgb(var(--chart-axis))" }} tickLine={false} tickFormatter={(d: string) => { const dt = new Date(`${d}T00:00:00`); return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }} />
                                    <YAxis allowDecimals={false} tick={{ fontSize: 8, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={35} tickFormatter={(val) => `#${val}`} />
                                    <Tooltip content={({ active, payload, label }) => {
                                      if (!active || !payload?.length) return null;
                                      const v = Number(payload[0]?.value || 0);
                                      return (
                                        <div className="rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1.5 text-xs shadow-lg">
                                          <div className="font-bold text-dark-text">{label}</div>
                                          <div className="text-indigo-200">Rank: #{v}</div>
                                        </div>
                                      );
                                    }} />
                                    <Bar dataKey="rankForChart" fill="#8b5cf6" radius={[3, 3, 0, 0]} />
                                  </BarChart>
                                </ResponsiveContainer>
                              ) : (
                                <div className="flex h-full items-center justify-center text-xs text-dark-text3">No GA4 rank data available.</div>
                              ))}</PageLoadingBoundary>}
                            </div>
                          </div>

                          {/* 2. GA4 Views */}
                          <div className="rounded-xl border border-sky-500/25 bg-dark-bg2/80 p-4 shadow-lg shadow-black/20">
                            <div className="mb-3 flex items-center justify-between">
                              <div>
                                <div className="text-[10px] font-bold uppercase tracking-wider text-sky-300">GA4 Views</div>
                                <div className="text-xl font-bold text-dark-text">{ga4Views.toLocaleString()}</div>
                              </div>
                              <div className="flex gap-1">
                                {GA4_WINDOWS.map((days) => (
                                  <button
                                    key={days}
                                    type="button"
                                    onClick={() => fetchSingleChartData(row, "ga4", "views", days)}
                                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                                      !analyticsChartsData.ga4_views.customRange && analyticsChartsData.ga4_views.days === days
                                        ? "border border-sky-400 bg-sky-500/25 text-sky-200"
                                        : "border border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"
                                    }`}
                                  >
                                    {days}d
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="h-[200px]">
                              {<PageLoadingBoundary loading={Boolean(analyticsChartsData.ga4_views.loading)} compact skeleton={<PageSkeleton name="GA4 views" variant="detail" className="!min-h-0 !h-auto"><SkChart type="bar" height={200} /></PageSkeleton>}>{(analyticsChartsData.ga4_views.loading) ? null : (analyticsChartsData.ga4_views.points.length > 0 ? (
                                <ResponsiveContainer width="100%" height="100%">
                                  <BarChart data={analyticsChartsData.ga4_views.points.map(p => ({ ...p, label: formatDate(p.date) }))}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                                    <XAxis dataKey="date" tick={{ fontSize: 8, fill: "rgb(var(--chart-axis))" }} tickLine={false} tickFormatter={(d: string) => { const dt = new Date(`${d}T00:00:00`); return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }} />
                                    <YAxis tick={{ fontSize: 8, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={35} tickFormatter={(val) => Number(val).toLocaleString()} />
                                    <Tooltip content={({ active, payload, label }) => {
                                      if (!active || !payload?.length) return null;
                                      const v = Number(payload[0]?.value || 0);
                                      return (
                                        <div className="rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1.5 text-xs shadow-lg">
                                          <div className="font-bold text-dark-text">{label}</div>
                                          <div className="text-sky-200">Views: {v.toLocaleString()}</div>
                                        </div>
                                      );
                                    }} />
                                    <Bar dataKey="views" fill="#38bdf8" radius={[3, 3, 0, 0]} />
                                  </BarChart>
                                </ResponsiveContainer>
                              ) : (
                                <div className="flex h-full items-center justify-center text-xs text-dark-text3">No GA4 views data available.</div>
                              ))}</PageLoadingBoundary>}
                            </div>
                          </div>

                          {/* 3. Semrush Rank */}
                          <div className="rounded-xl border border-amber-500/25 bg-dark-bg2/80 p-4 shadow-lg shadow-black/20">
                            <div className="mb-3 flex items-center justify-between">
                              <div>
                                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">Semrush Rank</div>
                                <div className="text-xl font-bold text-dark-text">{semrushRank > 0 ? `#${semrushRank.toLocaleString()}` : "-"}</div>
                              </div>
                              <div className="flex gap-1">
                                {GA4_WINDOWS.map((days) => (
                                  <button
                                    key={days}
                                    type="button"
                                    onClick={() => fetchSingleChartData(row, "semrush", "rank", days)}
                                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                                      analyticsChartsData.semrush_rank.days === days
                                        ? "border border-amber-400 bg-amber-500/25 text-amber-200"
                                        : "border border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"
                                    }`}
                                  >
                                    {days}d
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="h-[200px]">
                              {<PageLoadingBoundary loading={Boolean(analyticsChartsData.semrush_rank.loading)} compact skeleton={<PageSkeleton name="Semrush rank" variant="detail" className="!min-h-0 !h-auto"><SkChart type="bar" height={200} /></PageSkeleton>}>{(analyticsChartsData.semrush_rank.loading) ? null : (analyticsChartsData.semrush_rank.points.length > 0 ? (
                                <ResponsiveContainer width="100%" height="100%">
                                  <BarChart data={analyticsChartsData.semrush_rank.points.map(p => ({ ...p, label: formatDate(p.date), rankForChart: p.rank > 0 ? p.rank : null }))}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                                    <XAxis dataKey="date" tick={{ fontSize: 8, fill: "rgb(var(--chart-axis))" }} tickLine={false} tickFormatter={(d: string) => { const dt = new Date(`${d}T00:00:00`); return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }} />
                                    <YAxis allowDecimals={false} tick={{ fontSize: 8, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={35} tickFormatter={(val) => `#${val}`} />
                                    <Tooltip content={({ active, payload, label }) => {
                                      if (!active || !payload?.length) return null;
                                      const v = Number(payload[0]?.value || 0);
                                      return (
                                        <div className="rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1.5 text-xs shadow-lg">
                                          <div className="font-bold text-dark-text">{label}</div>
                                          <div className="text-amber-200">Rank: #{v}</div>
                                        </div>
                                      );
                                    }} />
                                    <Bar dataKey="rankForChart" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                                  </BarChart>
                                </ResponsiveContainer>
                              ) : (
                                <div className="flex h-full items-center justify-center text-xs text-dark-text3">No Semrush rank data available.</div>
                              ))}</PageLoadingBoundary>}
                            </div>
                          </div>

                          {/* 4. Semrush Views */}
                          <div className="rounded-xl border border-cyan-500/25 bg-dark-bg2/80 p-4 shadow-lg shadow-black/20">
                            <div className="mb-3 flex items-center justify-between">
                              <div>
                                <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">Semrush Views</div>
                                <div className="text-xl font-bold text-dark-text">{semrushViews.toLocaleString()}</div>
                              </div>
                              <div className="flex gap-1">
                                {GA4_WINDOWS.map((days) => (
                                  <button
                                    key={days}
                                    type="button"
                                    onClick={() => fetchSingleChartData(row, "semrush", "views", days)}
                                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                                      analyticsChartsData.semrush_views.days === days
                                        ? "border border-cyan-400 bg-cyan-500/25 text-cyan-200"
                                        : "border border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"
                                    }`}
                                  >
                                    {days}d
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="h-[200px]">
                              {<PageLoadingBoundary loading={Boolean(analyticsChartsData.semrush_views.loading)} compact skeleton={<PageSkeleton name="Semrush views" variant="detail" className="!min-h-0 !h-auto"><SkChart type="bar" height={200} /></PageSkeleton>}>{(analyticsChartsData.semrush_views.loading) ? null : (analyticsChartsData.semrush_views.points.length > 0 ? (
                                <ResponsiveContainer width="100%" height="100%">
                                  <BarChart data={analyticsChartsData.semrush_views.points.map(p => ({ ...p, label: formatDate(p.date) }))}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                                    <XAxis dataKey="date" tick={{ fontSize: 8, fill: "rgb(var(--chart-axis))" }} tickLine={false} tickFormatter={(d: string) => { const dt = new Date(`${d}T00:00:00`); return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }} />
                                    <YAxis tick={{ fontSize: 8, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} width={35} tickFormatter={(val) => Number(val).toLocaleString()} />
                                    <Tooltip content={({ active, payload, label }) => {
                                      if (!active || !payload?.length) return null;
                                      const v = Number(payload[0]?.value || 0);
                                      return (
                                        <div className="rounded-md border border-dark-border bg-dark-bg2 px-2.5 py-1.5 text-xs shadow-lg">
                                          <div className="font-bold text-dark-text">{label}</div>
                                          <div className="text-cyan-200">Views: {v.toLocaleString()}</div>
                                        </div>
                                      );
                                    }} />
                                    <Bar dataKey="views" fill="#06b6d4" radius={[3, 3, 0, 0]} />
                                  </BarChart>
                                </ResponsiveContainer>
                              ) : (
                                <div className="flex h-full items-center justify-center text-xs text-dark-text3">No Semrush views data available.</div>
                              ))}</PageLoadingBoundary>}
                            </div>
                          </div>
                        </div>
                      </section>
                    )}

                    {collectionModalTab === "notes" && (
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div className="group rounded-2xl border border-indigo-500/25 bg-gradient-to-br from-indigo-500/[0.07] via-indigo-500/[0.02] to-transparent p-4 flex flex-col shadow-lg shadow-indigo-500/[0.04] hover:border-indigo-500/40 transition-colors">
                          <div className="flex items-center justify-between mb-3 pb-3 border-b border-indigo-500/15">
                            <div className="flex items-center gap-2">
                              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/15 border border-indigo-500/25 shadow-sm shadow-indigo-500/20">
                                <StickyNote size={13} className="text-indigo-300" />
                              </div>
                              <div>
                                <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-300 leading-none">Private Notes</div>
                                <div className="text-[9px] text-indigo-400/60 mt-0.5">Manager only</div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 text-[9px] text-dark-text3">
                              {savingCollectionManagerNote
                                ? <span className="inline-flex items-center gap-1 text-indigo-300"> Saving</span>
                                : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-indigo-400/50" /> Only you</span>}
                            </div>
                          </div>
                          <textarea
                            disabled={!canFeature("notes_edit")}
                            value={collectionNoteDrafts[noteKey] || ""}
                            onChange={(e) => saveCollectionNote("manager", noteKey, e.target.value)}
                            placeholder="Private note - only you can see this..."
                            className="flex-1 min-h-[300px] bg-dark-bg/60 text-dark-text border border-indigo-500/20 rounded-xl p-3 text-[12px] leading-6 outline-none resize-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500/50 placeholder:text-dark-text3/70"
                          />
                        </div>

                        <div className="group rounded-2xl border border-cyan-500/25 bg-gradient-to-br from-cyan-500/[0.07] via-cyan-500/[0.02] to-transparent p-4 flex flex-col shadow-lg shadow-cyan-500/[0.04] hover:border-cyan-500/40 transition-colors">
                          <div className="flex items-center justify-between mb-3 pb-3 border-b border-cyan-500/15">
                            <div className="flex items-center gap-2">
                              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-cyan-500/15 border border-cyan-500/25 shadow-sm shadow-cyan-500/20">
                                <Users size={13} className="text-cyan-300" />
                              </div>
                              <div>
                                <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 leading-none">Agent Notes</div>
                                <div className="text-[9px] text-cyan-400/60 mt-0.5">Shared</div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 text-[9px] text-dark-text3">
                              {savingCollectionAgentNote
                                ? <span className="inline-flex items-center gap-1 text-cyan-300"> Saving</span>
                                : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-cyan-400/50" /> Team-wide</span>}
                            </div>
                          </div>
                          <textarea
                            disabled={!canFeature("notes_edit")}
                            value={collectionAgentNoteDrafts[noteKey] || ""}
                            onChange={(e) => saveCollectionNote("agent", noteKey, e.target.value)}
                            placeholder="Shared note - everyone on the team can see this..."
                            className="flex-1 min-h-[300px] bg-dark-bg/60 text-dark-text border border-cyan-500/20 rounded-xl p-3 text-[12px] leading-6 outline-none resize-none focus:ring-2 focus:ring-cyan-500/30 focus:border-cyan-500/50 placeholder:text-dark-text3/70"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Right side Work Panel */}
                {showCollectionWorkPanel && canFeature("work_panel") && (
                  <div className="w-[400px] shrink-0 flex flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
                    <WorkOrderPanel
                      key={row.collection_gid}
                      canEdit={canFeature("work_actions")}
                      itemId={row.handle || row.collection_id || row.name}
                      itemType="collection"
                      initialDescription={`Create a collection task for ${row.name}.\nHandle: /${row.handle}\nCollection ID: ${row.collection_id}`}
                      titlePrefix="Collection Task: "
                      onUpdated={() => loadCollectionWorkOrders(row)}
                      onClose={() => setShowCollectionWorkPanel(false)}
                    />
                  </div>
                )}
              </div>
            </div>
          </>,
          document.body,
        );
      })()}

      {assignCollectionTask && selectedCollection && data && canFeature("assign_task") && tab === "overview" && (
        <CollectionWorkOrderModal
          key={assignCollectionTask.collection_gid}
          canEdit={canFeature("assign_task") && canFeature("work_actions")}
          collection={{
            name: assignCollectionTask.name,
            handle: assignCollectionTask.handle,
            url: assignCollectionTask.url,
            productCount: assignCollectionTask.product_count,
            collectionId: assignCollectionTask.collection_id,
            collectionType: assignCollectionTask.collection_type,
            productCondition: formatCondition(assignCollectionTask.product_condition),
            imageAlt: assignCollectionTask.image_alt,
            store: data?.store || assignCollectionTask.store_name || "tdo",
          }}
          onClose={() => setAssignCollectionTask(null)}
          onSuccess={() => {
            if (!canNow("assign_task") || !canNow("work_actions") || liveRef.current.selectedCollection?.collection_gid !== assignCollectionTask.collection_gid) return;
            const row = assignCollectionTask;
            setAssignCollectionTask(null);
            if (row) loadCollectionWorkOrders(row);
            setCollectionModalTab("work_order");
          }}
        />
      )}

      {ga4Chart && canFeature(`${ga4Chart.source}_chart`) && tab === "overview" && !selectedCollection && !collectionInlineChart && (
        <>
          <div className="tdo-dialog-scrim fixed inset-0 z-50 bg-black/60" onClick={closeMetricChart} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={closeMetricChart}>
            <div className="w-full max-w-xl rounded-2xl border border-dark-border bg-dark-bg2 p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="mb-4 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-dark-text3">
                    {chartSourceLabel} {ga4Chart.metric === "rank" ? "Ranking" : "Views"}
                  </div>
                  <div className="mt-1 text-xs font-bold text-dark-text">
                    {ga4Chart.row.name || "Collection"} - {ga4Chart.days}d
                  </div>
                  {!ga4Chart.loading && !ga4Chart.error && ga4ChartPoints.length > 0 && (
                    <div className="mt-1 text-[10px] font-semibold text-dark-text2">
                      {ga4Chart.metric === "rank" ? (
                        <>
                          Latest rank: <span className="text-indigo-200">{ga4ChartLatestRank > 0 ? `#${ga4ChartLatestRank.toLocaleString()}` : "-"}</span>
                        </>
                      ) : (
                        <>
                          Total views: <span className="text-indigo-200">{ga4ChartTotalViews.toLocaleString()}</span>
                        </>
                      )}
                      <span className="mx-1 text-dark-text3">|</span>
                      {formatDate(ga4Chart.startDate || "")} - {formatDate(ga4Chart.endDate || "")}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {GA4_WINDOWS.map((days) => (
                      <button
                        key={days}
                        type="button"
                        onClick={() => changeGa4ChartDays(days)}
                        disabled={ga4Chart.loading}
                        className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors disabled:opacity-60 ${!ga4Chart.customRange && ga4Chart.days === days
                          ? "border-indigo-400 bg-indigo-500/20 text-indigo-200"
                          : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"}`}
                      >
                        {days}d
                      </button>
                    ))}
                  </div>
                </div>
                <button type="button" onClick={closeMetricChart} className="text-dark-text3 hover:text-dark-text">
                  <X size={15} />
                </button>
              </div>

              {<PageLoadingBoundary loading={Boolean(ga4Chart.loading)} compact skeleton={<PageSkeleton name="GA4 chart" variant="detail" className="!min-h-0 !h-auto"><SkChart type="bar" height={220} /></PageSkeleton>}>{(ga4Chart.loading) ? null : (ga4Chart.error ? (
                <div className="flex h-[160px] items-center justify-center text-xs text-red-300">{ga4Chart.error}</div>
              ) : ga4ChartPoints.length > 0 ? (
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={ga4ChartPoints}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }}
                      tickLine={false}
                      tickFormatter={(d: string) => {
                        const dt = new Date(`${d}T00:00:00`);
                        return `${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
                      }}
                    />
                    <YAxis
                      allowDecimals={ga4Chart.metric !== "rank"}
                      tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }}
                      tickLine={false}
                      axisLine={false}
                      width={42}
                      tickFormatter={(value) => ga4Chart.metric === "rank" ? `#${value}` : Number(value).toLocaleString()}
                    />
                    <Tooltip content={ga4Tooltip} />
                    <Bar
                      dataKey={ga4Chart.metric === "rank" ? "rankForChart" : "views"}
                      fill={ga4Chart.metric === "rank" ? "#8b5cf6" : "#6366f1"}
                      radius={[4, 4, 0, 0]}
                      minPointSize={3}
                      name={`${chartSourceLabel} ${ga4Chart.metric === "rank" ? "Ranking" : "Views"}`}
                    />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-[120px] items-center justify-center text-xs text-dark-text3">No graph data found.</div>
              ))}</PageLoadingBoundary>}
            </div>
          </div>
        </>
      )}      {enlargedImg && canFeature("image") && tab === "overview" && (
        <>
          <div className="fixed inset-0 z-50 bg-black/70" onClick={() => setEnlargedImg(null)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setEnlargedImg(null)}>
            <div className="relative max-h-[80vh] max-w-lg overflow-hidden rounded-2xl border border-dark-border shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <img src={enlargedImg} alt="Enlarged" className="max-h-[80vh] max-w-full object-contain" />
              <button type="button" onClick={() => setEnlargedImg(null)} className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80">
                <X size={14} />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
    </PC.Provider>
  );
}
