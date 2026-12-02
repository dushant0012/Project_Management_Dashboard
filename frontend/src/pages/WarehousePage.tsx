import { PanelTitle } from "../components/products/PanelTitle";
import { dashboardPeriodRange, isoDay, type DashboardPeriod } from "../lib/dateRange";
import {
  FilterToolbar, CUSTOM_TEMPLATE_DATE_WINDOWS, RefreshButton, datePresetActions, type FiltersColumnsConfig,
  TableControlsWorkspace, PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL
} from "../components/custom-pages/Filters";
import type { PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import OosItemDetailModal from "../components/oos/OosItemDetailModal";
import { ColumnTrash, DeletedColumns } from "../components/ColumnTrash";
import { ProductTableView as ColorableTable, ProductDataRow } from "../components/table/ProductTableView";

import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { PanelAccessButton } from "../components/access/PanelAccessDialog";
import { OOS_ACCESS } from "../components/access/inventoryPanelAccess";
import { PageOverlay } from "../components/ui/PageOverlay";
import ProductSelect from "../components/products/ProductSelect";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import { ThemedTooltip } from "../components/ui/ThemedTooltip";

import { OrdersToolbar as InventoryToolbar, OrdersPageTitle as InventoryPageTitle } from "../components/orders/OrdersToolbar";

import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import PageSkeleton from "../components/ui/PageSkeleton";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { api } from "../lib/api";
import { matchesTableDateRange, tableDateISO, type TableDateRange } from "../lib/tableDateRange";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import {
  Calendar,
  RefreshCw,
  Warehouse,
  DollarSign,
  Clock,
  TrendingUp,
  Scale,
  Truck,
  MessageSquare,
  Megaphone,
  Activity,
  Users,
  AlertTriangle,
  Award,
  Package,
  SortAsc,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  AlertCircle,
  Zap,
  ShieldAlert,
  Shield,
  BarChart2,
  FileText,
  Sparkles,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Image,
  Search,
} from "lucide-react";
import type {
  ShippingDailyTotal,
  ShippingCarrierPerformance,
  ShipStationOOSShipment,
} from "../types";
import {
  useGetShippingTotalsQuery,
  useGetShippingCarrierQuery,
  useGetShippingOosQuery,
  useGetShippingSummaryQuery,
  useSyncShippingSummaryMutation,
  useSyncShippingMutation,
  useSyncOosMutation,
  useGetIssuesOverviewQuery,
} from "../store/warehouseApi";
import { StatRowSkeleton, ChartSkeleton, TableSkeleton, InlineLoader } from "../components/ui/Skeleton";
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  AreaChart,
  Area,
} from "recharts";

const OOS_ROW_EDITS_STORAGE_KEY = "warehouse:oos-row-edits:v1";

/** Build a Shopify admin "orders" link from a known admin/product URL + order number. */
function getShopifyOrderUrl(sourceUrl: string, orderNum: string): string {
  if (!orderNum || orderNum === "-") return "";
  const query = encodeURIComponent(orderNum.replace(/^#/, "").trim());
  if (!query) return "";
  let slug = "";
  const newAdmin = (sourceUrl || "").match(/admin\.shopify\.com\/store\/([^/?#]+)/i);
  const oldAdmin = (sourceUrl || "").match(/https?:\/\/([^./]+)\.myshopify\.com/i);
  if (newAdmin) slug = newAdmin[1];
  else if (oldAdmin) slug = oldAdmin[1];
  if (!slug) return "";
  return `https://admin.shopify.com/store/${slug}/orders?query=${query}`;
}

function fmtOosDisplayDate(value: string): string {
  const raw = value.trim();
  if (!raw || raw === "-") return raw || "-";

  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const slashMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  const dashMatch = raw.match(/^(\d{1,2})-(\d{1,2})-(\d{2}|\d{4})$/);
  let year = "";
  let month = 0;
  let day = 0;

  if (isoMatch) {
    year = isoMatch[1];
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else if (slashMatch || dashMatch) {
    const match = slashMatch || dashMatch;
    month = Number(match![1]);
    day = Number(match![2]);
    year = match![3];
  } else {
    return raw;
  }

  if (!month || !day || month < 1 || month > 12 || day < 1 || day > 31) return raw;
  const monthName = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][month - 1];
  const yy = year.length === 2 ? year : year.slice(-2);
  return `${monthName}-${String(day).padStart(2, "0")}-${yy}`;
}

interface Props {
  auth: {
    user?: { role: string } | null;
    sections?: SectionAccess | null;
    canEdit: (s: string) => boolean;
    canSubEditDetails?: (s: string) => boolean;
    canSubEditNotes?: (s: string) => boolean;
    canSubEditInventory?: (s: string) => boolean;
  };
  embedded?: boolean;
  initialTab?: string;
}

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function fmtNumber(n: number): string {
  return n.toLocaleString("en-US");
}

function cleanStockLabel(value: string): string {
  return value
    .replace(/[🔴🟡🟢]/gu, "")
    .replace(/\uFFFD/g, "")
    .replace(/^[\sÂâðŸ”´¡¢]+/g, "")
    .trim();
}

function legacyCleanStockLabel(value: string): string {
  return value.replace(/^[🔴🟡🟢]\s*/, "").trim();
}

const OOS_PREFIX_TOKENS = new Set(["S", "M", "L", "C", "D", "W"]);
const OOS_SIZE_TOKENS = new Set(["XS", "S", "SM", "M", "L", "XL", "XXL", "XXXL", "1X", "2X", "3X"]);

function cleanOosStyleCandidate(value: string): string {
  return value
    .replace(/\*/g, "")
    .replace(/^#+/, "")
    .split("#")[0]
    .split("_")[0]
    .trim();
}

function isValidOosStyleCandidate(value: string): boolean {
  const cleaned = cleanOosStyleCandidate(value);
  if (cleaned.length < 2) return false;
  if (OOS_SIZE_TOKENS.has(cleaned.toUpperCase())) return false;
  return /\d/.test(cleaned);
}

function getOosStyleCandidates(row: Record<string, string>): string[] {
  const sku = (row["SKU"] || "").replace(/\*/g, "").trim();
  const productTitle = row["Product Title"] || "";
  const candidates: string[] = [];

  const addCandidate = (value: string) => {
    const cleaned = cleanOosStyleCandidate(value);
    if (isValidOosStyleCandidate(cleaned)) candidates.push(cleaned);
  };

  if (sku && sku !== "-") {
    const hashStyle = sku.match(/#\s*([A-Za-z]{1,6}\d[A-Za-z0-9]*)\s*#/);
    if (hashStyle?.[1]) addCandidate(hashStyle[1]);

    const skuToken = sku.split(/\s+/)[0];
    const parts = skuToken
      .replace(/^#+/, "")
      .split("-")
      .map(part => cleanOosStyleCandidate(part))
      .filter(Boolean);

    const first = parts[0] || "";
    const second = parts[1] || "";
    const firstUpper = first.toUpperCase();

    if (OOS_PREFIX_TOKENS.has(firstUpper) && second) {
      addCandidate(second);
    }

    if (/^[A-Za-z]{2,4}$/.test(first) && /\d/.test(second)) {
      addCandidate(`${first}-${second}`);
    }

    addCandidate(first);

    if (!OOS_PREFIX_TOKENS.has(firstUpper) && /\d/.test(second)) {
      addCandidate(`${first}-${second}`);
    }
  }

  (productTitle.match(/\b[A-Z]{0,4}\d{3,6}[A-Z]?\b/gi) || []).forEach(addCandidate);

  return [...new Set(candidates)];
}

function extractOosStyle(row: Record<string, string>): string {
  return getOosStyleCandidates(row)[0] || "";
}

function splitOosTags(value: string): string[] {
  return value
    .split(/[,|;]/)
    .map(tag => tag.trim())
    .filter(Boolean);
}

const normalizeOosFilter = (value: unknown) => String(value ?? "").normalize("NFKC").trim().toLocaleLowerCase();
function oosField(row: Record<string, string>, ...names: string[]): string {
  for (const name of names) {
    if (row[name] != null && String(row[name]).trim()) return String(row[name]).trim();
  }
  const normalizeName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const keys = new Set(names.map(normalizeName));
  const field = Object.keys(row).find(key => keys.has(normalizeName(key)));
  return field ? String(row[field] ?? "").trim() : "";
}

const OOS_DETAIL_COLUMNS: { key: string; label: string; width: number; sort?: string }[] = [
                        { key: "image", label: "Image", width: 72 },
                        { key: "order_num", label: "Order No", width: 104, sort: "Order #" },
                        { key: "sku", label: "SKU", width: 190, sort: "SKU" },
                        { key: "order_date", label: "Order", width: 100, sort: "Order Date" },
                        { key: "date_reported", label: "OOS", width: 100, sort: "Date Reported" },
                        { key: "vendor", label: "Vendor", width: 148, sort: "Vendor" },
                        { key: "qty", label: "Qty", width: 76, sort: "Qty" },
                        { key: "inventory", label: "Inventory", width: 116, sort: "Inventory" },
                        { key: "confirmed_manu", label: "Confirmed by Manu", width: 156 },
                        { key: "recount", label: "Recount", width: 100 },
                        { key: "note", label: "Note", width: 300 },
                      ];
function OosDataRow({ children, order, styles, ...props }: any) {
  const cells = React.Children.toArray(children).map((node, index) => ({ node, index, key: React.isValidElement<any>(node) ? (node.props as any)["data-col"] : undefined }));
  const rank = (key?: string) => key === "__open" ? -1 : key && order.includes(key) ? order.indexOf(key) : 10000;
  cells.sort((left, right) => rank(left.key) - rank(right.key) || left.index - right.index);
  return <ProductDataRow {...props}>{cells.map(({ node, key }) => { const color = key && styles[`oos:${key}`]?.color; return color && React.isValidElement(node) ? React.cloneElement(node as React.ReactElement<any>, { style: { ...(node.props as any).style, backgroundColor: `${color}25` } }) : node; })}</ProductDataRow>;
}

export default function WarehousePage({ auth, embedded = false, initialTab }: Props) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "product_errors");
  const canUse = useCallback((name: string) => !embedded || (
    (auth.user?.role === "admin" || auth.sections?.product_errors?.can_sub_view_product_errors_oos === true) &&
    canUseDashboardFeature(dashboard, `can_feature_pe_oos_${name}`, auth.user?.role, auth.sections?.product_errors, dashboards)
  ), [embedded, auth.user?.role, auth.sections?.product_errors, dashboard, dashboards]);
  const tabs = [
    { id: "overview", label: "OOS Overview", key: "overview" },
    { id: "oos_details", label: "All OOS Items", key: "details" },
    { id: "connections", label: "Connections", key: "connections" },
  ].filter(item => canUse(item.key) && (!embedded || isDashboardTabOn(dashboards, "product_errors", `oos_${item.key}`)));
  const checkSection = embedded ? "product_errors" : "warehouse";
  const canEdit = auth.canEdit("warehouse") || (embedded ? auth.canEdit("product_errors") : false);
  const canEditManagerNotes = canEdit && (!auth.canSubEditDetails || auth.canSubEditDetails(checkSection));
  const canEditEmployeeNotes = canEdit && (!auth.canSubEditNotes || auth.canSubEditNotes(checkSection));
  const canEditOosFlags = canEdit && (!auth.canSubEditInventory || auth.canSubEditInventory(checkSection));

  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [requestedTab, setTab] = useState(initialTab || "overview");
  const tab = tabs.some(item => item.id === requestedTab) ? requestedTab : tabs[0]?.id;
  const inPanel = useWorkspaceSubtabs(tabs.map(item => ({ key: item.id, label: item.label })), tab, key => setTab(key as never));
  const [carrierFilter, setCarrierFilter] = useUserPreferenceState("warehouse.carrier", "All");
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useUserPreferenceState("warehouse.status", "All");
  const [oosSortBy, setOosSortBy] = useState("created_at");
  const [oosSortDir, setOosSortDir] = useState("desc");
  const [oosPreset, setOosPreset] = useState<"24h" | "30d" | "60d" | "90d" | "all" | "custom">("30d");
  const [oosStartDate, setOosStartDate] = useUserPreferenceState("warehouse.startDate", "");
  const [oosEndDate, setOosEndDate] = useUserPreferenceState("warehouse.endDate", "");
  // Track if OOS tab has been visited (lazy load)
  const [oosVisited, setOosVisited] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [expandedOosRow, setExpandedOosRow] = useState<string | null>(null);
  const [oosModalTab, setOosModalTab] = useState("overview");
  const [oosRowEdits, setOosRowEdits] = useState<Record<string, { employeeNotes?: string; managerNotes?: string }>>(() => {
    try {
      const saved = localStorage.getItem(OOS_ROW_EDITS_STORAGE_KEY);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });
  const [oosImages, setOosImages] = useState<Record<string, string>>({});
  const [oosFlags, setOosFlags] = useState<Record<string, { confirmed_by_manu: boolean; recount: boolean }>>({});
  const fetchedSkusRef = useRef<Set<string>>(new Set());
  const [zoomedImage, setZoomedImage] = useState<string | null>(null);
  const canOpenImage = canUse("image") && (tab === "overview" || tab === "oos_details");
  useEffect(() => {
    if (!canOpenImage) setZoomedImage(null);
    if (!canUse("details")) setExpandedOosRow(null);
  }, [canUse, canOpenImage]);
  const [sheetSortBy, setSheetSortBy] = useState("Date Reported");
  const [sheetSortDir, setSheetSortDir] = useState<"asc" | "desc">("desc");
  const [sheetVendorFilter, setSheetVendorFilter] = useUserPreferenceState("warehouse.oos.vendor", "All");
  const [sheetStyleFilter, setSheetStyleFilter] = useUserPreferenceState("warehouse.oos.style", "");
  const [sheetOrderDateFrom, setSheetOrderDateFrom] = useUserPreferenceState("warehouse.oos.dateFrom", "");
  const [sheetOrderDateTo, setSheetOrderDateTo] = useUserPreferenceState("warehouse.oos.dateTo", "");
  const [overviewReportedRange, setOverviewReportedRange] = useUserPreferenceState<TableDateRange>("warehouse.overview.reportedDateRange", { start: "", end: "" });
  const [sheetTagFilter, setSheetTagFilter] = useUserPreferenceState("warehouse.oos.tag", "All");
  const [showColumnsDropdown, setShowColumnsDropdown] = useState(false);

  // Overview Tab states
  const [overviewVendorFilter, setOverviewVendorFilter] = useUserPreferenceState("warehouse.overview.vendor", "All");
  const [overviewStyleFilter, setOverviewStyleFilter] = useUserPreferenceState("warehouse.overview.style", "");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("search") || params.get("style");
    if (q) {
      setOverviewStyleFilter(q);
      setSheetStyleFilter(q);
      setTab("overview");
    }
  }, [window.location.search]);

  const [overviewSortBy, setOverviewSortBy] = useState("total_count");
  const [overviewSortDir, setOverviewSortDir] = useState<"asc" | "desc">("desc");
  const [oosDaysFilter, setOosDaysFilter] = useUserPreferenceState<DashboardPeriod>("warehouse.oos.days", "14d");
  const [oosVisibleColumns, setOosVisibleColumns] = useUserPreferenceState<Record<string, boolean>>("warehouse.oos.columns", {
    order_num: true,
    image: true,
    sku: true,
    order_date: true,
    date_reported: true,
    vendor: true,
    qty: true,
    inventory: true,
    confirmed_manu: true,
    recount: true,
    note: true,
  });
  const [overviewVisibleColumns, setOverviewVisibleColumns] = useUserPreferenceState<Record<string, boolean>>("warehouse.overview.columns", {
    image: true,
    vendor: true,
    style: true,
    reports: true,
  });
  const columnsDropdownRef = useRef<HTMLDivElement>(null);
  const [summaryAction, setSummaryAction] = useState<"sync" | "refresh" | null>(null);
  const summaryActionRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem(OOS_ROW_EDITS_STORAGE_KEY, JSON.stringify(oosRowEdits));
    } catch {
      // Ignore storage quota/private mode failures; row edits remain available for the session.
    }
  }, [oosRowEdits]);

  // Load persisted OOS row flags (Confirmed by Manu / Recount) from backend once
  useEffect(() => {
    if (!canUse("details")) return;
    api.getOosFlags().then(setOosFlags).catch(() => {});
  }, [canUse]);

  // Auto-save on click: optimistic UI update + persist to backend
  const toggleOosFlag = (rowKey: string, field: "confirmed_by_manu" | "recount") => {
    if (!canEditOosFlags || !canUse("details")) {
      alert("Insufficient permissions to change OOS flags");
      return;
    }
    setOosFlags(prev => {
      const current = prev[rowKey] || { confirmed_by_manu: false, recount: false };
      const next = { ...current, [field]: !current[field] };
      api.saveOosFlag(rowKey, next.confirmed_by_manu, next.recount).catch(() => {});
      return { ...prev, [rowKey]: next };
    });
  };

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (columnsDropdownRef.current && !columnsDropdownRef.current.contains(event.target as Node)) {
        setShowColumnsDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  useEffect(() => {
    if (tab === "oos") setOosVisited(true);
  }, [tab]);

  // ── RTK Query hooks — parallel fetching, no sequential blocking ──────
  const {
    currentData: totalsData,
    isFetching: totalsFetching,
    refetch: refetchTotals,
  } = useGetShippingTotalsQuery(
    { start: start || undefined, end: end || undefined },
    { skip: true },
  );

  const {
    data: summaryData,
    isFetching: summaryFetching,
    refetch: refetchSummary,
    error: summaryError,
  } = useGetShippingSummaryQuery(undefined, {
    skip: tabs.length === 0,
    refetchOnFocus: false,
    refetchOnReconnect: false,
  });
  const [syncShippingSummary] = useSyncShippingSummaryMutation();

  const {
    currentData: carrierData,
    isFetching: carrierFetching,
    refetch: refetchCarrier,
  } = useGetShippingCarrierQuery({
    start: start || undefined,
    end: end || undefined,
    carrier: carrierFilter !== "All" ? carrierFilter : undefined,
    limit: 150,
  }, { skip: true });

  // OOS — compute date range from preset
  const oosDateRange = (() => {
    if (oosPreset === "custom") return { start_date: oosStartDate || undefined, end_date: oosEndDate || undefined };
    if (oosPreset === "all") return {};
    const days = oosPreset === "24h" ? 1 : oosPreset === "30d" ? 30 : oosPreset === "60d" ? 60 : 90;
    const d = new Date(); d.setDate(d.getDate() - days);
    return { start_date: d.toISOString().slice(0, 10) };
  })();

  // OOS — only fetched when tab is first visited (skip until then)
  const {
    currentData: oosData,
    isFetching: oosLoading,
    refetch: refetchOos,
  } = useGetShippingOosQuery(
    { ...oosDateRange, sort_by: oosSortBy, sort_dir: oosSortDir, status: statusFilter },
    { skip: !oosVisited }
  );

  // Mutations with automatic cache invalidation
  const [syncShipping, { isLoading: syncing }] = useSyncShippingMutation();
  const [syncOos, { isLoading: oosSyncing }] = useSyncOosMutation();

  // Issues overview — timeline filter state
  type IssuePreset = "all" | "1" | "15" | "30" | "60" | "custom";
  const [issuesPreset, setIssuesPreset] = useState<IssuePreset>("all");
  const [issuesCustomStart, setIssuesCustomStart] = useState("");
  const [issuesCustomEnd, setIssuesCustomEnd] = useState("");
  const issuesQueryParams = (() => {
    if (issuesPreset === "custom" && issuesCustomStart)
      return { startDate: issuesCustomStart, endDate: issuesCustomEnd || undefined };
    if (issuesPreset !== "all")
      return { days: parseInt(issuesPreset) };
    return {};
  })();

  const { data: issuesData, isLoading: issuesLoading, refetch: refetchIssues } =
    useGetIssuesOverviewQuery(issuesQueryParams, { skip: true });
  const [issuesSyncing, setIssuesSyncing] = useState(false);
  const [issuesSyncStep, setIssuesSyncStep] = useState("");
  const [issuesSyncPct, setIssuesSyncPct] = useState(0);

  function handleIssuesSync() {
    if (issuesSyncing) return;
    setIssuesSyncing(true);
    setIssuesSyncStep("Starting...");
    setIssuesSyncPct(0);
    const token = localStorage.getItem("tdo_token");

    // POST with SSE streaming response — read via fetch ReadableStream
    fetch("/api/shipping/issues-sync", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token || ""}`,
        "Content-Type": "application/json",
      }
    }).then(async (resp) => {
      if (!resp.ok) {
        setIssuesSyncStep(`Error: HTTP ${resp.status}`);
        setIssuesSyncing(false);
        return;
      }
      const reader = resp.body?.getReader();
      if (!reader) { setIssuesSyncing(false); return; }
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // Parse SSE lines from buffer
        const lines = buffer.split("\n");
        buffer = lines.pop() || ""; // keep incomplete last line
        for (const line of lines) {
          if (line.startsWith("data: ")) {
            try {
              const d = JSON.parse(line.slice(6));
              const saved = d.saved ?? 0;
              const stepLabel = saved > 0
                ? `${d.step || ""} (${saved.toLocaleString()} saved to DB)`
                : (d.step || "");
              setIssuesSyncStep(stepLabel);
              setIssuesSyncPct(d.pct || 0);
              // Refresh UI every 50 issues saved so data appears live
              if (saved > 0 && saved % 50 === 0) {
                refetchIssues();
              }
              if (d.done) {
                setIssuesSyncing(false);
                const r = d.result || {};
                setIssuesSyncStep(
                  r.error
                    ? `Error: ${r.error}`
                    : `Done — ${r.total_issues ?? 0} issues synced`
                );
                setTimeout(() => { setIssuesSyncStep(""); setIssuesSyncPct(0); }, 6000);
                refetchIssues();
              }
            } catch {}
          }
        }
      }
      setIssuesSyncing(false);
    }).catch((e) => {
      setIssuesSyncing(false);
      setIssuesSyncStep(`Connection error: ${e.message}`);
      setTimeout(() => setIssuesSyncStep(""), 5000);
    });
  }

  const totals: ShippingDailyTotal[] = totalsData ?? [];

  async function handleSync() {
    if (!canEdit || !canUse("refresh") || summaryActionRef.current || summaryFetching) return;
    summaryActionRef.current = true;
    setSummaryAction("sync");
    setSyncResult(null);
    try {
      await syncShippingSummary().unwrap();
      await refetchSummary().unwrap();
      setSyncResult("Summary sheet synced. Saved data is ready.");
    } catch (error: any) {
      setSyncResult(`Sync failed: ${error?.data?.detail || error?.message || "Could not load the sheet."}`);
    } finally {
      summaryActionRef.current = false;
      setSummaryAction(null);
    }
  }

  async function handleOosSync() {
    try {
      await syncOos().unwrap();
    } catch (e: any) {
      console.error("OOS sync failed", e);
    }
  }

  async function loadData() {
    if (!canUse("refresh") || summaryActionRef.current || summaryFetching) return;
    summaryActionRef.current = true;
    setSummaryAction("refresh");
    setSyncResult(null);
    try {
      await refetchSummary().unwrap();
    } catch (error: any) {
      setSyncResult(`Refresh failed: ${error?.data?.detail || error?.message || "Could not read saved data."}`);
    } finally {
      summaryActionRef.current = false;
      setSummaryAction(null);
    }
  }

  useEffect(() => {
    if (tab === "oos_details") {
      // Hidden images are fetched on row expansion. Visible thumbnails use a
      // bounded queue and one state update per batch instead of per response.
      if (!oosVisibleColumns.image) return;
      const candidates = Array.from(new Set<string>((summaryData?.all_oos_items_sheet?.rows || [])
        .flatMap((row: any) => getOosStyleCandidates(row))))
        .filter(style => style && !fetchedSkusRef.current.has(style));
      let stopped = false;
      let cursor = 0;
      const load = async () => {
        while (!stopped && cursor < candidates.length) {
          const batch = candidates.slice(cursor, cursor += 4);
          batch.forEach(style => fetchedSkusRef.current.add(style));
          const results = await Promise.all(batch.map(async style => {
            try {
              const card = await api.getProductCard(style) as { first_image_url?: string };
              return card?.first_image_url ? [style, card.first_image_url] as const : null;
            } catch { return null; }
          }));
          // Finish the current batch even if filters changed; these style
          // images remain valid. Cleanup prevents starting another batch.
          const images = Object.fromEntries(results.filter((result): result is readonly [string, string] => result !== null));
          if (Object.keys(images).length) setOosImages(previous => ({ ...previous, ...images }));
        }
      };
      void load();
      return () => { stopped = true; };
    }
    if (summaryData?.all_oos_items_sheet?.rows) {
      const rows = summaryData.all_oos_items_sheet.rows;
      rows.forEach((row: any) => {
        getOosStyleCandidates(row).forEach(s => {
          if (s && !fetchedSkusRef.current.has(s)) {
            fetchedSkusRef.current.add(s);
            api.getProductCard(s).then((card: any) => {
              if (card?.first_image_url) {
                setOosImages(prev => ({ ...prev, [s]: card.first_image_url }));
              }
            }).catch(() => {});
          }
        });
      });
    }
  }, [summaryData, tab, oosVisibleColumns.image]);

  // Aggregates — computed from RTK Query data
  const totalPackages = totals.reduce((sum, curr) => sum + (curr.total_packages_shipped || 0), 0);
  const totalLabelCost = totals.reduce((sum, curr) => sum + (curr.total_label_cost || 0), 0);
  const avgCostPerPkg = totalPackages > 0 ? totalLabelCost / totalPackages : 0;
  const totalWeight = totals.reduce((sum, curr) => sum + (curr.total_weight_lbs || 0), 0);
  const avgOrderToShipHours =
    totals.length > 0
      ? totals.reduce((sum, curr) => sum + (curr.avg_order_to_ship_hours || 0), 0) / totals.length
      : 0;

  const carriers = ["All", "USPS", "UPS", "DHL", "FedEx"];
  const totalsLoading = !totalsData && totalsFetching;

  const filteredOosData = oosData ?? [];
  const summarySections = summaryData?.sections ?? [];
  const findSummarySection = (title: string) =>
    summarySections.find(section => (section.title || "").toLowerCase() === title.toLowerCase());
  const lastUpdatedSection = findSummarySection("Last Updated");
  const allOosItemsSheet = summaryData?.all_oos_items_sheet;

  // ── Overview Tab dynamic calculations ────────────────────────────────
  const anchorDate = useMemo(() => {
    const lastReported = allOosItemsSheet?.rows.reduce((latest, row) => {
      const date = tableDateISO(row["Date Reported"] || row["date_reported"] || "");
      return date > latest ? date : latest;
    }, "");
    return lastReported ? new Date(`${lastReported}T00:00:00`) : new Date();
  }, [allOosItemsSheet?.rows]);
  const presetReportedRange = useMemo(() => dashboardPeriodRange(oosDaysFilter, anchorDate), [oosDaysFilter, anchorDate]);

  const cutoffs = useMemo(() => {
    const d24 = new Date(anchorDate);
    d24.setDate(d24.getDate() - 1);
    const d7 = new Date(anchorDate);
    d7.setDate(d7.getDate() - 7);
    const d14 = new Date(anchorDate);
    d14.setDate(d14.getDate() - 14);

    return {
      h24: isoDay(d24),
      d7: isoDay(d7),
      d14: isoDay(d14),
    };
  }, [anchorDate]);

  const oosFilteredRowsByDays = useMemo(() => {
    if (!allOosItemsSheet?.rows) return [];
    const customOverviewDates = tab === "overview" && (overviewReportedRange.start || overviewReportedRange.end);
    const reportedRange = customOverviewDates ? overviewReportedRange : presetReportedRange;

    return allOosItemsSheet.rows.filter(row => {
      // 1. Date range filter
      const dateRep = row["Date Reported"] || row["date_reported"] || "";
      if (!matchesTableDateRange(String(dateRep), reportedRange)) return false;

      // 2. Stock Status filter: only keep "OUT OF STOCK"
      const rawStatus = cleanStockLabel(row["Stock Status"] || row["stock_status"] || "");
      if (rawStatus.toUpperCase() !== "OUT OF STOCK") return false;

      return true;
    });
  }, [allOosItemsSheet?.rows, presetReportedRange, overviewReportedRange, tab]);

  const aggregatedOosData = useMemo(() => {
    if (!oosFilteredRowsByDays.length) return [];
    
    const groups: Record<string, {
      vendor: string;
      style: string;
      image_url: string;
      reported_date: string;
      h24_count: number;
      h24_qty: number;
      d7_count: number;
      d7_qty: number;
      d14_count: number;
      d14_qty: number;
      total_count: number;
      total_qty: number;
    }> = {};

    oosFilteredRowsByDays.forEach(row => {
      const vendor = (row["vendor"] || row["Vendor"] || "Unknown").trim();
      const style = extractOosStyle(row);
      const imageUrl = row["image_url"] || row["Image Url"] || row["Image URL"] || "";
      const dateRep = row["Date Reported"] || row["date_reported"] || "";
      const qty = parseInt(row["Qty Ordered"] || row["Qty"] || "1", 10) || 1;

      const key = `${vendor}||${style}`;
      if (!groups[key]) {
        groups[key] = {
          vendor,
          style,
          image_url: "",
          reported_date: "",
          h24_count: 0,
          h24_qty: 0,
          d7_count: 0,
          d7_qty: 0,
          d14_count: 0,
          d14_qty: 0,
          total_count: 0,
          total_qty: 0,
        };
      }

      const g = groups[key];
      if (!g.image_url && imageUrl) {
        g.image_url = imageUrl;
      }
      if (dateRep && dateRep > g.reported_date) {
        g.reported_date = dateRep;
      }
      if (dateRep >= cutoffs.h24) {
        g.h24_count += 1;
        g.h24_qty += qty;
      }
      if (dateRep >= cutoffs.d7) {
        g.d7_count += 1;
        g.d7_qty += qty;
      }
      if (dateRep >= cutoffs.d14) {
        g.d14_count += 1;
        g.d14_qty += qty;
      }
      g.total_count += 1;
      g.total_qty += qty;
    });

    return Object.values(groups);
  }, [oosFilteredRowsByDays, cutoffs]);

  const filteredAggregatedData = useMemo(() => {
    return aggregatedOosData.filter(item => {
      if (overviewVendorFilter !== "All" && item.vendor !== overviewVendorFilter) return false;
      if (overviewStyleFilter.trim() && !item.style.toLowerCase().includes(overviewStyleFilter.trim().toLowerCase())) return false;
      return true;
    });
  }, [aggregatedOosData, overviewVendorFilter, overviewStyleFilter]);

  const sortedAggregatedData = useMemo(() => {
    return [...filteredAggregatedData].sort((a, b) => {
      let av = a[overviewSortBy as keyof typeof a] ?? "";
      let bv = b[overviewSortBy as keyof typeof b] ?? "";

      if (typeof av === "string") {
        const cmp = av.localeCompare(bv as string, undefined, { numeric: true });
        return overviewSortDir === "asc" ? cmp : -cmp;
      } else {
        const cmp = (av as number) - (bv as number);
        return overviewSortDir === "asc" ? cmp : -cmp;
      }
    });
  }, [filteredAggregatedData, overviewSortBy, overviewSortDir]);

  const overviewVendorOptions = useMemo(() => {
    const vendors = aggregatedOosData.map(item => item.vendor).filter(Boolean);
    return ["All", ...Array.from(new Set(vendors)).sort((a, b) => a.localeCompare(b))];
  }, [aggregatedOosData]);

  // Total OOS qty per vendor for the overview filter dropdown
  const overviewVendorQty = useMemo(() => {
    const map: Record<string, number> = {};
    aggregatedOosData.forEach(item => {
      if (!item.vendor) return;
      map[item.vendor] = (map[item.vendor] || 0) + item.total_qty;
    });
    return map;
  }, [aggregatedOosData]);

  const topVendorsChartData = useMemo(() => {
    const vendorMap: Record<string, { name: string; OOS_Items: number; OOS_Qty: number }> = {};
    
    oosFilteredRowsByDays.forEach(row => {
      const vendor = (row["vendor"] || row["Vendor"] || "Unknown").trim();
      const qty = parseInt(row["Qty Ordered"] || row["Qty"] || "1", 10) || 1;
      
      if (!vendorMap[vendor]) {
        vendorMap[vendor] = { name: vendor, OOS_Items: 0, OOS_Qty: 0 };
      }
      vendorMap[vendor].OOS_Items += 1;
      vendorMap[vendor].OOS_Qty += qty;
    });
    
    return Object.values(vendorMap)
      .sort((a, b) => b.OOS_Items - a.OOS_Items)
      .slice(0, 5);
  }, [oosFilteredRowsByDays]);

  const topVendorInfo = useMemo(() => {
    if (topVendorsChartData.length === 0) return { name: "None", count: 0, qty: 0 };
    return {
      name: topVendorsChartData[0].name,
      count: topVendorsChartData[0].OOS_Items,
      qty: topVendorsChartData[0].OOS_Qty,
    };
  }, [topVendorsChartData]);

  const overviewStats = useMemo(() => {
    const totalIncidents = oosFilteredRowsByDays.length;
    const uniqueStyles = aggregatedOosData.length;
    
    let count24h = 0;
    let count7d = 0;
    let count14d = 0;
    
    oosFilteredRowsByDays.forEach(row => {
      const dateRep = row["Date Reported"] || row["date_reported"] || "";
      if (dateRep >= cutoffs.h24) count24h++;
      if (dateRep >= cutoffs.d7) count7d++;
      if (dateRep >= cutoffs.d14) count14d++;
    });
    
    return {
      totalIncidents,
      uniqueStyles,
      count24h,
      count7d,
      count14d,
    };
  }, [oosFilteredRowsByDays, aggregatedOosData, cutoffs]);

  const sheetVendorOptions = useMemo(() => {
    const vendors = oosFilteredRowsByDays
      .map(row => oosField(row, "vendor", "Vendor"))
      .filter(Boolean);
    return ["All", ...Array.from(new Set(vendors)).sort((a, b) => a.localeCompare(b))];
  }, [oosFilteredRowsByDays]);

  // Total OOS qty per vendor — shown next to vendor name in the filter dropdowns
  const sheetVendorQty = useMemo(() => {
    const map: Record<string, number> = {};
    oosFilteredRowsByDays.forEach(row => {
      const vendor = oosField(row, "vendor", "Vendor");
      if (!vendor) return;
      const qty = parseInt(row["Qty Ordered"] || row["Qty"] || "1", 10) || 1;
      map[vendor] = (map[vendor] || 0) + qty;
    });
    return map;
  }, [oosFilteredRowsByDays]);

  // First available Shopify admin URL — fallback source for building order links
  const oosAdminSource = useMemo(() => {
    const rows = allOosItemsSheet?.rows || [];
    const hit = rows.find(r => (r["Admin Link"] || "").trim());
    return hit ? (hit["Admin Link"] || "").trim() : "";
  }, [allOosItemsSheet?.rows]);

  const sheetTagOptions = useMemo(() => {
    const tags = oosFilteredRowsByDays
      .flatMap(row => splitOosTags(oosField(row, "tags", "Tags")))
      .filter(Boolean);
    return ["All", ...Array.from(new Set(tags)).sort((a, b) => a.localeCompare(b))];
  }, [oosFilteredRowsByDays]);

  // A saved choice from a previous date/source must not act as an invisible filter.
  const effectiveSheetVendor = sheetVendorOptions.find(vendor => normalizeOosFilter(vendor) === normalizeOosFilter(sheetVendorFilter)) || "All";
  const effectiveSheetTag = sheetTagOptions.find(tag => normalizeOosFilter(tag) === normalizeOosFilter(sheetTagFilter)) || "All";

  const sortedSheetRows = useMemo(() => {
    if (!oosFilteredRowsByDays.length) return [];
    const sortFieldMap: Record<string, string> = {
      "Order #": "Order #",
      "Date Reported": "Date Reported",
      "Order Date": "Order Date",
      "Qty": "Qty Ordered",
      "Inventory": "Inventory Available",
      "Status": "Stock Status",
      "Vendor": "vendor",
    };
    const filtered = oosFilteredRowsByDays.filter((row) => {
      const vendor = oosField(row, "vendor", "Vendor");
      const searchHaystack = normalizeOosFilter([
        extractOosStyle(row),
        ...Object.values(row),
      ].join(" "));
      const tags = splitOosTags(oosField(row, "tags", "Tags")).map(normalizeOosFilter);
      if (effectiveSheetVendor !== "All" && normalizeOosFilter(vendor) !== normalizeOosFilter(effectiveSheetVendor)) return false;
      const search = normalizeOosFilter(sheetStyleFilter);
      if (search && !searchHaystack.includes(search)) return false;
      if (!matchesTableDateRange(oosField(row, "Order Date", "order_date"), { start: sheetOrderDateFrom, end: sheetOrderDateTo })) return false;
      if (effectiveSheetTag !== "All" && !tags.includes(normalizeOosFilter(effectiveSheetTag))) return false;
      return true;
    });
    return [...filtered].sort((a, b) => {
      const field = sortFieldMap[sheetSortBy] || sheetSortBy;
      const av = String(a[field] || "");
      const bv = String(b[field] || "");
      const cmp = av.localeCompare(bv, undefined, { numeric: true });
      return sheetSortDir === "asc" ? cmp : -cmp;
    });
  }, [oosFilteredRowsByDays, effectiveSheetVendor, sheetStyleFilter, sheetOrderDateFrom, sheetOrderDateTo, effectiveSheetTag, sheetSortBy, sheetSortDir]);

  const [savedOosColumnOrder, setOosColumnOrder] = useUserPreferenceState<string[]>("warehouse.oos.columnOrder", OOS_DETAIL_COLUMNS.map(column => column.key));
  const oosColumnOrder = [...new Set([...savedOosColumnOrder, ...OOS_DETAIL_COLUMNS.map(column => column.key)])];
  const [oosColumnStyles, setOosColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("warehouse.oos.columnStyles", {});
  const updateOosColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setOosColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  const oosColumnLabel = (key: string) => oosColumnStyles[`oos:${key}`]?.label || OOS_DETAIL_COLUMNS.find(column => column.key === key)?.label || key;
  const oosColumnKey = (label: string) => OOS_DETAIL_COLUMNS.find(column => oosColumnLabel(column.key) === label)?.key;
  const oosColumnsConfig: FiltersColumnsConfig = {
    columns: oosColumnOrder.filter(key => OOS_DETAIL_COLUMNS.some(column => column.key === key)).map(oosColumnLabel),
    visibleColumns: OOS_DETAIL_COLUMNS.filter(column => oosVisibleColumns[column.key]).map(column => oosColumnLabel(column.key)),
    onToggleColumn: label => { const key = oosColumnKey(label); if (key) setOosVisibleColumns(previous => ({ ...previous, [key]: !previous[key] })); },
    onShowAll: () => setOosVisibleColumns(Object.fromEntries(OOS_DETAIL_COLUMNS.map(column => [column.key, true]))),
    onReset: () => { setOosColumnOrder(OOS_DETAIL_COLUMNS.map(column => column.key)); setOosVisibleColumns(Object.fromEntries(OOS_DETAIL_COLUMNS.map(column => [column.key, true]))); },
    onReorder: (source, target) => { const from = oosColumnKey(source), to = oosColumnKey(target); if (!from || !to) return; const order = [...oosColumnOrder]; const index = order.indexOf(to); order.splice(order.indexOf(from), 1); order.splice(index, 0, from); setOosColumnOrder(order); },
    columnOverrides: Object.fromEntries(OOS_DETAIL_COLUMNS.map(column => [oosColumnLabel(column.key), oosColumnStyles[`oos:${column.key}`] || {}])),
    onUpdateOverride: (label, patch) => { const key = oosColumnKey(label); if (key) updateOosColumnStyle(`oos:${key}`, { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }); },
    onDeleteColumn: label => { const key = oosColumnKey(label); if (key) setOosVisibleColumns(previous => ({ ...previous, [key]: false })); },
  };
  const activeOosIndex = expandedOosRow ? sortedSheetRows.findIndex(row => `${row["Order #"] || "-"}-${row["SKU"] || "-"}` === expandedOosRow) : -1;
  const activeOosRow = activeOosIndex >= 0 ? sortedSheetRows[activeOosIndex] : null;
  const navigateOosItem = (direction: -1 | 1) => {
    const row = sortedSheetRows[activeOosIndex + direction];
    if (activeOosIndex < 0 || !row) return;
    setExpandedOosRow(`${row["Order #"] || "-"}-${row["SKU"] || "-"}`);
  };

  const showOosDates = tab === "overview" || tab === "oos_details";
  const toolbarDateRange = tab === "overview" ? overviewReportedRange : { start: sheetOrderDateFrom, end: sheetOrderDateTo };
  const hasOosDateRange = Boolean(toolbarDateRange.start || toolbarDateRange.end);
  const calendarRange = hasOosDateRange ? toolbarDateRange : presetReportedRange;
  const saveOosDates = (start: string, end: string) => {
    if (tab === "overview") setOverviewReportedRange({ start, end });
    else {
      setSheetOrderDateFrom(start);
      setSheetOrderDateTo(end);
    }
  };
  const changeOosDates = (start: string, end: string) => {
    saveOosDates(start, end);
    if (tab === "oos_details") setOosDaysFilter("all");
  };
  const changeOosPeriod = (period: DashboardPeriod) => {
    saveOosDates("", "");
    setOosDaysFilter(period);
  };

  return (
    <TableControlsWorkspace scope="WarehousePage">
    <PC.Provider sortable resizable panelKey={`${checkSection}.oos_items`} user={auth.user} allowCustom={tab === "oos_details" && canUse("details")} columnStyles={oosColumnStyles} onColumnStyleChange={updateOosColumnStyle}>
    <PageLoadingBoundary skeletonKey="warehouse" name="ShipStation Operations" loading={(tab === "overview" || tab === "oos_details") && summaryFetching && !summaryData} error={!!summaryError && !summaryData} scope={embedded ? "local" : "page"} tab={tab} className={tab === "oos_details" ? "min-w-0 max-w-full overflow-hidden [&>.tdo-loading-content]:min-w-0 [&>.tdo-loading-content]:overflow-hidden" : ""}>
<div className={`min-w-0 w-full max-w-full px-4 py-6 md:px-6 ${tab === "oos_details" ? "flex min-h-0 flex-1 flex-col gap-3 overflow-hidden" : "space-y-6"}`}>
      {/* Top Bar */}
      <div className="flex shrink-0 flex-col md:flex-row md:items-center justify-between gap-4">
        <InventoryPageTitle><div>
          <PanelTitle className="text-xl font-bold">ShipStation Operations</PanelTitle>
          <p className="text-xs text-dark-text3 mt-0.5">
            Monitor ShipStation daily package volume, postage spend, fulfillment latency, and carrier efficiency
          </p>
        </div></InventoryPageTitle>
        <InventoryToolbar><FilterToolbar
          columns={tab === "oos_details" && allOosItemsSheet && allOosItemsSheet.headers.length > 0 &&
            <PC.MasterToolbar native={oosColumnsConfig} onRenameNative={canEdit ? (label, next) => { const key = oosColumnKey(label); if (key) updateOosColumnStyle(`oos:${key}`, { label: next }); } : undefined} />}
          dateRange={showOosDates ? {
            startDate: calendarRange.start, endDate: calendarRange.end, presetsInCalendar: true,
            ariaLabel: tab === "overview" ? "Filter by date reported" : undefined, onChange: changeOosDates,
          } : undefined}
          period={showOosDates ? {
            value: !hasOosDateRange && /^\d+d$/.test(oosDaysFilter) ? Number.parseInt(oosDaysFilter, 10) : null,
            options: CUSTOM_TEMPLATE_DATE_WINDOWS,
            onChange: days => changeOosPeriod(`${days}d` as DashboardPeriod),
          } : undefined}
          presets={showOosDates ? datePresetActions(["today", "yesterday", "24h", "mtd", "ytd", "all"] as const, hasOosDateRange ? null : oosDaysFilter, changeOosPeriod) : undefined}
          actions={<>
            {embedded && <PanelAccessButton config={OOS_ACCESS} isAdmin={auth.user?.role === "admin"} />}
            {canEdit && <RefreshButton onRefresh={handleSync} refreshing={summaryAction === "sync"} disabled={!canUse("refresh") || summaryFetching || summaryAction !== null} label="Sync Sheet" busyLabel="Syncing..." />}
          </>}
          refresh={{ onRefresh: loadData, refreshing: summaryAction === "refresh", disabled: !canUse("refresh") || summaryFetching || summaryAction !== null }}
        /></InventoryToolbar>
      </div>

      {/* Tabs Menu */}
      {!inPanel && <div className="flex gap-1 border-b border-dark-border pb-0">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${
              tab === t.id
                ? "bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px font-semibold"
                : "text-dark-text3 hover:text-dark-text2"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>}

      {tabs.length === 0 && <p className="text-xs text-dark-text3">No OOS tabs are available for your account.</p>}

      {/* Message banners for operations */}
      {syncResult && (
        <div className={`card text-xs py-2 px-3 flex items-center gap-2 border-l-4 ${
          syncResult.includes("failed") 
            ? "border-red-500/50 bg-red-500/5 text-red-300" 
            : "border-emerald-500/50 bg-emerald-500/5 text-emerald-300"
        }`}>
          <span>{syncResult}</span>
        </div>
      )}

      <>
        {tab === "overview" && (
          <div className="space-y-4">
            {summaryError ? (
              <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-5 text-xs text-red-300">
                Failed to load summary sheet. Check sheet access for the configured Google service account.
              </div>
            ) : <PageLoadingBoundary loading={Boolean(summaryFetching && !summaryData)} compact skeleton={<PageSkeleton name="Warehouse" variant="detail" className="!min-h-0 !h-auto">{(
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {[0, 1, 2].map(i => (
                  <div key={i} className="h-24  rounded-xl border border-dark-border bg-dark-bg2" />
                ))}
              </div>
            )}</PageSkeleton>}>{summaryData ? (
              <>
                {/* Metrics Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
                  <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                      Total OOS Incidents
                    </div>
                    <div className="mt-2 text-xl font-bold text-dark-text">
                      {fmtNumber(overviewStats.totalIncidents)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                      Unique Styles Blocked
                    </div>
                    <div className="mt-2 text-xl font-bold text-dark-text">
                      {fmtNumber(overviewStats.uniqueStyles)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 border-l-4 border-l-red-500/50">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                      OOS Last 24 Hours
                    </div>
                    <div className="mt-2 text-xl font-bold text-red-400">
                      {fmtNumber(overviewStats.count24h)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 border-l-4 border-l-orange-500/50">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                      OOS Last 7 Days
                    </div>
                    <div className="mt-2 text-xl font-bold text-orange-400">
                      {fmtNumber(overviewStats.count7d)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 border-l-4 border-l-yellow-500/50">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                      OOS Last 14 Days
                    </div>
                    <div className="mt-2 text-xl font-bold text-yellow-400">
                      {fmtNumber(overviewStats.count14d)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 border-l-4 border-l-indigo-500/50">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                      Top OOS Vendor
                    </div>
                    <div className="mt-2 text-xs font-bold text-indigo-300 truncate" title={topVendorInfo.name}>
                      {topVendorInfo.name}
                    </div>
                    {topVendorInfo.count > 0 && (
                      <div className="text-[9px] text-dark-text3 mt-1">
                        {topVendorInfo.count} reports ({topVendorInfo.qty} qty)
                      </div>
                    )}
                  </div>
                </div>

                {/* Aggregated Table Section */}
                <PC.Provider panelKey="warehouse" user={auth.user}>
                <div className="rounded-xl border border-dark-border bg-dark-bg2">
                  <div className="border-b border-dark-border px-5 py-4">
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-3">
                        <h3 className="text-xs font-bold text-dark-text">OOS Aggregated Overview</h3>
                        <span className="text-[10px] text-dark-text3">
                          {sortedAggregatedData.length} of {aggregatedOosData.length} pairs
                        </span>
                      </div>
                      <InventoryToolbar><PC.Toolbar /></InventoryToolbar>
                    </div>

                    {/* Table Filters */}
                    <div className="mt-3 flex flex-wrap gap-2.5">
                      <div className="w-48">
                        <ProductSelect
                          value={overviewVendorFilter}
                          onChange={(e) => setOverviewVendorFilter(e.target.value)}
                          className="w-full rounded-md border border-dark-border bg-dark-bg3 px-2.5 py-2 text-xs text-dark-text2 outline-none focus:border-indigo-400"
                        >
                          {overviewVendorOptions.map(vendor => (
                            <option key={vendor} value={vendor}>
                              {vendor === "All" ? "All Vendors" : `${vendor} (${overviewVendorQty[vendor] ?? 0})`}
                            </option>
                          ))}
                        </ProductSelect>
                      </div>
                      <div className="relative flex-1 max-w-sm">
                        <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-dark-text3" />
                        <input
                          value={overviewStyleFilter}
                          onChange={(e) => setOverviewStyleFilter(e.target.value)}
                          placeholder="Filter style..."
                          className="input-field h-9 text-xs w-full pl-8"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Table Body */}
                  <div className="max-h-[620px] overflow-auto px-5 pb-3">
                    <ColorableTable id="WarehousePage-1"><table className="w-full text-xs">
                      <thead className="sticky top-0 z-10 bg-dark-bg2">
                        <tr className="border-b-2 border-dark-border text-left text-[10px] uppercase tracking-wide text-dark-text3">
                          {(() => {
                            const cols: { key: string; label: string; sortable: boolean }[] = [];
                            cols.push({ key: "reported_date", label: "Reported Date", sortable: true });
                            if (overviewVisibleColumns.image) {
                              cols.push({ key: "image", label: "Image", sortable: false });
                            }
                            if (overviewVisibleColumns.vendor) {
                              cols.push({ key: "vendor", label: "Vendor", sortable: true });
                            }
                            if (overviewVisibleColumns.style) {
                              cols.push({ key: "style", label: "Style", sortable: true });
                            }
                            if (overviewVisibleColumns.reports) {
                              cols.push({ key: "total_count", label: "Status", sortable: true });
                            }

                            return cols.map(col => {
                              const isSorted = col.sortable && overviewSortBy === col.key;
                              return (
                                <th
                                  key={col.key}
                                  className={`px-2 py-2.5 font-semibold ${col.sortable ? "cursor-pointer select-none hover:text-dark-text transition-colors" : ""}`}
                                  onClick={() => {
                                    if (!col.sortable) return;
                                    if (overviewSortBy === col.key) {
                                      setOverviewSortDir(d => d === "asc" ? "desc" : "asc");
                                    } else {
                                      setOverviewSortBy(col.key);
                                      setOverviewSortDir("desc");
                                    }
                                  }}
                                >
                                  <span className="inline-flex items-center gap-1">
                                    {col.label}
                                    {col.sortable && (
                                      isSorted ? (
                                        overviewSortDir === "asc" ? (
                                          <ArrowUp size={10} className="text-indigo-400" />
                                        ) : (
                                          <ArrowDown size={10} className="text-indigo-400" />
                                        )
                                      ) : (
                                        <ArrowUpDown size={10} className="opacity-30" />
                                      )
                                    )}
                                  </span>
                                </th>
                              );
                            });
                          })()}
                          <PC.Headers />
                        </tr>
                      </thead>
                      <tbody>
                        {sortedAggregatedData.length === 0 && (
                          <tr>
                            <td
                              colSpan={Object.values(overviewVisibleColumns).filter(Boolean).length + 1}
                              className="px-3 py-8 text-center text-xs text-dark-text3"
                            >
                              No OOS records found.
                            </td>
                            <PC.Spacer />
                          </tr>
                        )}
                        {sortedAggregatedData.map((item, idx) => (
                          <tr key={idx} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors h-[52px]">
                            <td className="px-2 py-2 text-dark-text3 whitespace-nowrap">{item.reported_date || "-"}</td>
                            {overviewVisibleColumns.image && (
                              <td className="px-2 py-2">
                                {(() => {
                                  // Same fallback as the All OOS Items table: if the
                                  // sheet enrichment has no image for this style, use
                                  // the on-demand product-card image cache.
                                  const overviewImageUrl = item.image_url || oosImages[item.style] || "";
                                  return (
                                    <div className="relative group inline-block">
                                      {overviewImageUrl ? (
                                        <>
                                          <img
                                            src={overviewImageUrl}
                                            alt={item.style}
                                            className="w-10 h-12 rounded bg-dark-bg3 object-cover border border-dark-border cursor-zoom-in hover:scale-105 transition-transform"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              if (canUse("image")) setZoomedImage(overviewImageUrl);
                                            }}
                                          />
                                          {/* Hover Popup Overlay */}
                                          <div className={`absolute left-12 top-1/2 -translate-y-1/2 hidden ${canUse("image") ? "group-hover:flex" : ""} z-50 pointer-events-none rounded-xl border border-dark-border bg-dark-bg2 p-1.5 shadow-2xl w-40 h-52`}>
                                            <img
                                              src={overviewImageUrl}
                                              alt={item.style}
                                              className="h-full w-full object-cover object-top rounded-lg"
                                            />
                                          </div>
                                        </>
                                      ) : (
                                        <div className="w-10 h-12 rounded bg-dark-bg3 border border-dark-border flex items-center justify-center text-[10px] text-dark-text3 select-none">
                                          N/A
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}
                              </td>
                            )}
                            {overviewVisibleColumns.vendor && (
                              <td className="px-2 py-2 font-medium text-dark-text2">{item.vendor}</td>
                            )}
                            {overviewVisibleColumns.style && (
                              <td className="px-2 py-2 font-bold text-indigo-300">{item.style}</td>
                            )}
                            {overviewVisibleColumns.reports && (
                              <td className="px-2 py-2">
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-red-500/25 bg-red-500/10 text-[10px] text-red-300 font-semibold uppercase tracking-wide whitespace-nowrap">
                                  <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                                  Out of Stock
                                </span>
                              </td>
                            )}
                            <PC.Cells rowId={item.style ? `${item.reported_date}|${item.style}` : null} styleNo={item.style} />
                          </tr>
                        ))}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                </div>
                </PC.Provider>
              </>
            ) : null}</PageLoadingBoundary>}
          </div>
        )}

        {tab === "oos_details" && (
          <div className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col">
            {summaryError ? (
              <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-5 text-xs text-red-300">
                Failed to load summary sheet. Check sheet access for the configured Google service account.
              </div>
            ) : <PageLoadingBoundary loading={Boolean(summaryFetching && !summaryData)} compact className="!flex !h-auto !flex-1 min-w-0 max-w-full overflow-hidden [&>.tdo-loading-content]:min-w-0 [&>.tdo-loading-content]:overflow-hidden" skeleton={<PageSkeleton name="Warehouse" variant="detail" className="!min-h-0 !h-auto">{(
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {[0, 1, 2, 3, 4, 5].map(i => (
                  <div key={i} className="h-24  rounded-xl border border-dark-border bg-dark-bg2" />
                ))}
              </div>
)}</PageSkeleton>}>{summaryData ? (
              <>
                {summaryData.needs_sync ? (
                  <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-8 text-center text-xs text-dark-text2">
                    No saved OOS data yet. Click Sync Sheet to load it.
                  </div>
                ) : summarySections.length > 0 || Boolean(allOosItemsSheet?.headers.length) ? (
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col">

                    {allOosItemsSheet && allOosItemsSheet.headers.length > 0 && (() => {
                      const handleSheetSort = (col: string) => {
                        if (sheetSortBy === col) setSheetSortDir(d => d === "asc" ? "desc" : "asc");
                        else { setSheetSortBy(col); setSheetSortDir("asc"); }
                      };
                      const SortIcon = ({ col }: { col: string }) => sheetSortBy === col
                        ? (sheetSortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />)
                        : <ArrowUpDown size={10} className="opacity-30" />;
                      const columns = [...OOS_DETAIL_COLUMNS].sort((left, right) => oosColumnOrder.indexOf(left.key) - oosColumnOrder.indexOf(right.key));
                      const visibleColumns = columns.filter(column => oosVisibleColumns[column.key]);
                      return (
                        <>
                            <div role="search" aria-label="Filter OOS items" className="mb-3 flex w-full min-w-0 shrink-0 flex-row flex-wrap items-center gap-2">
                              <CustomDropdown
                                value={effectiveSheetVendor}
                                onChange={setSheetVendorFilter}
                                options={sheetVendorOptions.map(vendor => ({ value: vendor, label: vendor === "All" ? "All vendors" : `${vendor} (${sheetVendorQty[vendor] ?? 0})` }))}
                                ariaLabel="Filter OOS items by vendor"
                                searchable searchPlaceholder="Search vendors…" portal
                                className="w-[190px] max-w-full min-w-0 shrink-0 [&_[role=button]]:h-9 [&_[role=button]]:px-3 [&_[role=button]]:font-normal [&_[role=button]]:bg-[rgb(var(--input))] [&_[role=button]]:text-dark-text2"
                              />
                              <label className="relative block w-[200px] max-w-full min-w-0 shrink-0">
                                <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
                                <input
                                  type="search"
                                  value={sheetStyleFilter}
                                  onChange={(e) => setSheetStyleFilter(e.target.value)}
                                  placeholder="Search OOS items..."
                                  aria-label="Search OOS items"
                                  className="input-field h-9 w-full min-w-0 !pl-9 text-xs"
                                />
                              </label>
                              <CustomDropdown
                                value={effectiveSheetTag}
                                onChange={setSheetTagFilter}
                                options={sheetTagOptions.map(tag => ({ value: tag, label: tag === "All" ? "All tags" : tag }))}
                                ariaLabel="Filter OOS items by tag"
                                searchable searchPlaceholder="Search tags…" portal
                                className="w-[190px] max-w-full min-w-0 shrink-0 [&_[role=button]]:h-9 [&_[role=button]]:px-3 [&_[role=button]]:font-normal [&_[role=button]]:bg-[rgb(var(--input))] [&_[role=button]]:text-dark-text2"
                              />
                            </div>
                        <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
                          <div className="shrink-0 border-b border-dark-border px-4 py-3">
                            <div className="flex items-center justify-between gap-3 flex-wrap">
                              <div className="flex items-center gap-3">
                                <h3 className="text-xs font-bold text-dark-text">All OOS Items</h3>
                                <span className="text-[10px] text-dark-text3">{sortedSheetRows.length} rows</span>
                              </div>
                            </div>

                          </div>
                          <div role="region" aria-label="OOS items table" tabIndex={0}
                            className="min-h-0 min-w-0 w-full max-w-full flex-1 overflow-auto scroll-auto [contain:layout_paint] [scrollbar-gutter:stable] [scrollbar-width:auto] [scrollbar-color:rgb(var(--text3))_rgb(var(--bg3))] [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar]:w-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">
                            <ColorableTable id="WarehousePage-2" label="All OOS Items" order={oosColumnOrder} onOrderChange={setOosColumnOrder} manageColumns={false}><table className="w-full table-fixed border-separate border-spacing-0 text-xs" style={{ minWidth: 38 + visibleColumns.reduce((sum, column) => sum + column.width, 0) }}>
                              <colgroup>
                                <col style={{ width: 38 }} />
                                {visibleColumns.map(column => <col key={column.key} style={column.key === "note" ? undefined : { width: column.width }} />)}<PC.Cols />
                              </colgroup>
                              <thead className="sticky top-0 z-10 bg-dark-bg2 [transform:translateZ(0)]">
                                <tr>
                                  <th data-col="__open" className={`${PRODUCT_TABLE_HEADER_CELL} !static`}><span className="sr-only">Row details</span></th>
                                  {visibleColumns.map(column => <th key={column.key} data-col={column.key} style={oosColumnStyles[`oos:${column.key}`]?.color ? { backgroundColor: `${oosColumnStyles[`oos:${column.key}`].color}25` } : undefined} className={`${PRODUCT_TABLE_HEADER_CELL} !static`}
                                    aria-sort={column.sort ? sheetSortBy === column.sort ? sheetSortDir === "asc" ? "ascending" : "descending" : "none" : undefined}>
                                    {column.sort ? <button type="button" onClick={() => handleSheetSort(column.sort!)}
                                      className={`${PRODUCT_TABLE_HEADER_PILL} transition-colors hover:bg-indigo-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${sheetSortBy === column.sort ? "border-indigo-400/60 bg-indigo-500/20" : ""}`}>
                                      {oosColumnStyles[`oos:${column.key}`]?.emoji}{oosColumnLabel(column.key)}<SortIcon col={column.sort} />
                                    </button> : <span className={PRODUCT_TABLE_HEADER_PILL}>{oosColumnStyles[`oos:${column.key}`]?.emoji}{oosColumnLabel(column.key)}</span>}
                                  </th>)}
                                <PC.Headers /></tr>
                              </thead>
                              <tbody className="[&>tr>td]:border-b [&>tr>td]:border-dark-border/50 [&>tr>td]:py-2">
                                {sortedSheetRows.length === 0 && (
                                  <tr>
                                    <td colSpan={1 + Object.values(oosVisibleColumns).filter(Boolean).length} className="px-3 py-8 text-center text-xs text-dark-text3">
                                      No OOS items match the selected filters.
                                    </td>
                                  <PC.Spacer /></tr>
                                )}
                                <PC.DataRows rows={sortedSheetRows} rowId={row => `${row["Order #"] || "-"}-${row["SKU"] || "-"}`}>{row => {
                                  const rowIdx = sortedSheetRows.indexOf(row);
                                  const order = row["Order #"] || "-";
                                  const dateReported = row["Date Reported"] || "-";
                                  const orderDate = row["Order Date"] || "-";
                                  const product = row["Product Title"] || "-";
                                  const variant = row["Variant (Color / Size)"] || "";
                                  const sku = row["SKU"] || "-";
                                  const vendor = row["vendor"] || row["Vendor"] || "-";
                                  const tags = row["tags"] || row["Tags"] || "";
                                  const rawStatus = cleanStockLabel(row["Stock Status"] || "-");
                                  const statusLower = rawStatus.toLowerCase();
                                  const productUrl = row["Product Page"] || "";
                                  const adminUrl = row["Admin Link"] || "";
                                  const candidates = getOosStyleCandidates(row);
                                  const cachedCandidate = candidates.find(s => s && oosImages[s]) || "";
                                  const style = cachedCandidate || candidates[0] || "";
                                  const imageUrl = row["image_url"] || (cachedCandidate ? oosImages[cachedCandidate] : "");
                                  const rowKey = `${order}-${sku}`;
                                  const isExpanded = expandedOosRow === rowKey;
                                  const orderShopifyUrl = getShopifyOrderUrl(adminUrl || productUrl || oosAdminSource, order);
                                  const rowFlags = oosFlags[rowKey] || { confirmed_by_manu: false, recount: false };

                                  // Status colors
                                  const statusStyle = statusLower.includes("out of stock")
                                    ? { border: "border-red-500/25", bg: "bg-red-500/10", text: "text-red-300", dot: "bg-red-500" }
                                    : statusLower.includes("low stock")
                                    ? { border: "border-yellow-500/25", bg: "bg-yellow-500/10", text: "text-yellow-300", dot: "bg-yellow-400" }
                                    : statusLower.includes("in stock")
                                    ? { border: "border-emerald-500/25", bg: "bg-emerald-500/10", text: "text-emerald-300", dot: "bg-emerald-500" }
                                    : { border: "border-dark-border", bg: "bg-dark-bg3", text: "text-dark-text3", dot: "bg-dark-text3" };

                                  return (
                                    <React.Fragment key={rowKey}>
                                      <OosDataRow order={oosColumnOrder} styles={oosColumnStyles}
                                        className={`border-b border-dark-border/50 cursor-pointer hover:bg-dark-bg3/35 ${isExpanded ? "bg-dark-bg3/30" : ""}`}
                                        onClick={() => {
                                          if (!canUse("details")) return;
                                          const next = rowKey;
                                          setExpandedOosRow(next);
                                          if (next && !oosImages[style] && style) {
                                            const tryFetch = (s: string) => {
                                              api.getProductCard(s).then((card: any) => {
                                                if (card?.first_image_url)
                                                  setOosImages(prev => ({ ...prev, [s]: card.first_image_url }));
                                              }).catch(() => {});
                                            };
                                            tryFetch(style);
                                            candidates.forEach(s => { if (s !== style) tryFetch(s); });
                                          }
                                        }}
                                      >
                                        <td data-col="__open" className="px-2 py-2 align-middle text-dark-text3">
                                          <button
                                            type="button"
                                            className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-dark-bg2 hover:text-dark-text"
                                            aria-label={`Open OOS details for order ${order}, SKU ${sku}`}
                                          >
                                            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                          </button>
                                        </td>                                        {oosVisibleColumns.image && (
                                          <td data-col="image" className="px-2 py-2 align-middle">
                                            <div
                                              className="relative mx-auto flex h-10 w-8 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3 cursor-zoom-in group"
                                              onClick={(e) => {
                                                if (imageUrl && canUse("image")) {
                                                  e.stopPropagation();
                                                  setZoomedImage(imageUrl);
                                                }
                                              }}
                                            >
                                              {imageUrl ? (
                                                <>
                                                  <img src={imageUrl} alt={product} loading="lazy" decoding="async" width={32} height={40} className="absolute inset-0 h-full w-full object-cover object-top rounded-md" />
                                                  <div className={`absolute left-10 top-1/2 -translate-y-1/2 hidden ${canUse("image") ? "group-hover:flex" : ""} z-50 pointer-events-none rounded-xl border border-dark-border bg-dark-bg2 p-1.5 shadow-2xl w-40 h-52`}>
                                                    <img src={imageUrl} alt={product} loading="lazy" decoding="async" className="h-full w-full object-cover object-top rounded-lg" />
                                                  </div>
                                                </>
                                              ) : (
                                                <Package size={15} />
                                              )}
                                            </div>
                                          </td>
                                        )}

                                        {oosVisibleColumns.order_num && (
                                          <td data-col="order_num" className="px-2 py-2 align-middle whitespace-nowrap">
                                            {orderShopifyUrl ? (
                                              <ThemedTooltip content="Open order in Shopify">
                                              <a
                                                href={orderShopifyUrl}
                                                target="_blank"
                                                rel="noreferrer"
                                                onClick={(e) => e.stopPropagation()}
                                                aria-label={`Open order ${order} in Shopify`}
                                                className="inline-flex max-w-full items-center gap-1 truncate font-bold text-indigo-300 transition-colors hover:text-indigo-200 hover:underline"
                                              >
                                                <span className="truncate">{order}</span>
                                                <ExternalLink size={10} className="shrink-0 opacity-70" />
                                              </a>
                                              </ThemedTooltip>
                                            ) : (
                                              <div className="truncate font-bold text-indigo-300">{order}</div>
                                            )}
                                          </td>
                                        )}
                                        {oosVisibleColumns.sku && (
                                          <td data-col="sku" className="px-2 py-2 align-middle">
                                            <ThemedTooltip content={<span className="break-words">{sku}</span>}><span tabIndex={0} className="block max-w-full truncate text-[11px] text-dark-text2 focus-visible:outline-indigo-500">{sku}</span></ThemedTooltip>
                                          </td>
                                        )}
                                        {oosVisibleColumns.order_date && (
                                          <td data-col="order_date" className="px-2 py-2 align-middle text-dark-text3 text-[10px] whitespace-nowrap">
                                            {fmtOosDisplayDate(orderDate)}
                                          </td>
                                        )}
                                        {oosVisibleColumns.date_reported && (
                                          <td data-col="date_reported" className="px-2 py-2 align-middle text-dark-text3 text-[10px] whitespace-nowrap">
                                            {fmtOosDisplayDate(dateReported)}
                                          </td>
                                        )}
                                        {oosVisibleColumns.vendor && (
                                          <td data-col="vendor" className="px-2 py-2 align-middle text-dark-text2">
                                            <ThemedTooltip content={vendor}><span tabIndex={0} className="block max-w-full truncate text-[11px] focus-visible:outline-indigo-500">{vendor}</span></ThemedTooltip>
                                          </td>
                                        )}
                                        {oosVisibleColumns.qty && (
                                          <td data-col="qty" className="px-2 py-2 text-center align-middle font-bold text-dark-text">
                                            {row["Qty Ordered"] || "-"}
                                          </td>
                                        )}
                                        {oosVisibleColumns.inventory && (
                                          <td data-col="inventory" className="px-2 py-2 text-center align-middle font-bold text-emerald-300">
                                            {row["Inventory Available"] || "-"}
                                          </td>
                                        )}
                                        {oosVisibleColumns.confirmed_manu && (
                                          <td data-col="confirmed_manu" className="px-2 py-2 text-center align-middle" onClick={(e) => e.stopPropagation()}>
                                            <ThemedTooltip content="Confirmed by Manu"><input
                                              type="checkbox"
                                              checked={rowFlags.confirmed_by_manu}
                                              disabled={!canEditOosFlags}
                                              onChange={() => toggleOosFlag(rowKey, "confirmed_by_manu")}
                                              aria-label={`Confirmed by Manu for order ${order}, SKU ${sku}`}
                                              className="h-4 w-4 rounded border-dark-border bg-dark-bg3 accent-indigo-500 focus:ring-0 focus:ring-offset-0 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                            /></ThemedTooltip>
                                          </td>
                                        )}
                                        {oosVisibleColumns.recount && (
                                          <td data-col="recount" className="px-2 py-2 text-center align-middle" onClick={(e) => e.stopPropagation()}>
                                            <ThemedTooltip content="Recount"><input
                                              type="checkbox"
                                              checked={rowFlags.recount}
                                              disabled={!canEditOosFlags}
                                              onChange={() => toggleOosFlag(rowKey, "recount")}
                                              aria-label={`Recount for order ${order}, SKU ${sku}`}
                                              className="h-4 w-4 rounded border-dark-border bg-dark-bg3 accent-emerald-500 focus:ring-0 focus:ring-offset-0 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                            /></ThemedTooltip>
                                          </td>
                                        )}
                                        {oosVisibleColumns.note && (
                                          <td data-col="note" className="px-2 py-2 align-middle text-dark-text3">
                                            <ThemedTooltip content={<span className="whitespace-pre-wrap break-words">{row["Channel Note"] || "No channel note"}</span>}>
                                              <span tabIndex={0} className="block max-w-full truncate text-[11px] leading-5 focus-visible:outline-indigo-500">{row["Channel Note"] || "-"}</span>
                                            </ThemedTooltip>
                                          </td>
                                        )}
                                      <PC.Cells rowId={rowKey} /></OosDataRow>

                                    </React.Fragment>
                                  );
                                }}</PC.DataRows>
                              </tbody>
                            </table></ColorableTable>
                          </div>
                        </section>
                        </>
                      );
                    })()}

                  </div>
                ) : (
                  <>
                    {summaryData.metrics.length > 0 && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        {summaryData.metrics.map((metric, idx) => (
                          <div key={`${metric.label}-${idx}`} className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
                            <div className="line-clamp-2 text-[10px] font-semibold uppercase tracking-wide text-dark-text3" title={metric.label}>
                              {metric.label}
                            </div>
                            <div className="mt-2 break-words text-xl font-bold text-dark-text">
                              {metric.value || "-"}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {summaryData.metrics.length === 0 && summaryData.tables.length === 0 && (
                  <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
                    <h3 className="text-xs font-bold text-dark-text">Summary Sheet Preview</h3>
                    <div className="mt-3 overflow-auto">
                      <ColorableTable id="WarehousePage-3"><table className="w-full min-w-[680px] text-xs">
                        <tbody>
                          {summaryData.raw_rows.map((row, rowIdx) => (
                            <tr key={rowIdx} className="border-b border-dark-border/50 h-10">
                              {row.map((cell, cellIdx) => (
                                <td key={cellIdx} className="px-2 py-2 text-dark-text2">{cell || "-"}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table></ColorableTable>
                    </div>
                  </div>
                )}
              </>
            ) : null}</PageLoadingBoundary>}
          </div>
        )}

        {summaryAction !== null && summaryFetching && summaryData && (
          <InlineLoader label={summaryAction === "sync" ? "Syncing summary sheet..." : "Refreshing saved data..."} />
        )}
        {tab === "legacy_overview" && (
          <div className="space-y-6">
            {totalsLoading ? (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <ChartSkeleton height={256} />
                <ChartSkeleton height={256} />
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="card">
                  <h3 className="text-xs font-semibold mb-3">Daily Package Volume & Spend</h3>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={totals} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                        <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                        <YAxis yAxisId="left" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} domain={[0, 'auto']} />
                        <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} domain={[0, 'auto']} />
                        <Tooltip
                          contentStyle={{
                            background: "rgb(var(--chart-tooltip))",
                            border: "1px solid rgb(var(--border-light))",
                            borderRadius: 8,
                            fontSize: 10,
                          }}
                          labelStyle={{ color: "rgb(var(--text-secondary))" }}
                        />
                        <Legend wrapperStyle={{ fontSize: 10 }} />
                        <Bar yAxisId="left" dataKey="total_packages_shipped" fill="#6366f1" name="Packages Shipped" radius={[3, 3, 0, 0]} opacity={0.8} maxBarSize={40} />
                        <Line yAxisId="right" type="monotone" dataKey="total_label_cost" stroke="#10b981" strokeWidth={2} name="Total Cost ($)" dot={false} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="card">
                  <h3 className="text-xs font-semibold mb-3">Fulfillment Latency Trend (Hours)</h3>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={totals} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                        <defs>
                          <linearGradient id="latencyGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.25} />
                            <stop offset="100%" stopColor="#f59e0b" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                        <XAxis dataKey="date" tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                        <YAxis tick={{ fontSize: 9, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} />
                        <Tooltip
                          contentStyle={{
                            background: "rgb(var(--chart-tooltip))",
                            border: "1px solid rgb(var(--border-light))",
                            borderRadius: 8,
                            fontSize: 10,
                          }}
                          labelStyle={{ color: "rgb(var(--text-secondary))" }}
                        />
                        <Legend wrapperStyle={{ fontSize: 10 }} />
                        <Area type="monotone" dataKey="avg_order_to_ship_hours" stroke="#f59e0b" fill="url(#latencyGrad)" strokeWidth={1.5} name="Avg Fulfillment Hours" />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            )}

            {/* ── ShipStation Issues Overview — ADD-ON SECTION ── */}
            <div className="space-y-4">
              {/* Section header */}
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h3 className="text-xs font-semibold flex items-center gap-2">
                    <ShieldAlert size={15} className="text-red-400" />
                    ShipStation Order Issues
                  </h3>
                  <p className="text-[10px] text-dark-text3 mt-0.5 flex items-center gap-2">
                    {issuesData?.last_synced
                      ? <span className="px-1.5 py-0.5 rounded bg-dark-bg3 border border-dark-border text-[9px]">
                          Last synced: {new Date(issuesData.last_synced).toLocaleString()}
                        </span>
                      : <span className="text-[9px] text-amber-400">Not synced yet</span>
                    }
                  </p>
                </div>
                {canEdit && (
                  <div className="relative">
                    <button aria-busy={Boolean(issuesSyncing)} onClick={handleIssuesSync} disabled={issuesSyncing}
                      className={`flex items-center gap-1.5 px-3 py-1.5 bg-red-500/10 border border-red-500/25 text-red-400 rounded-lg text-xs font-medium hover:bg-red-500/20 transition-colors disabled:opacity-50 ${Boolean(issuesSyncing) ? "!w-auto gap-1.5 px-2" : ""}`}>
                      <RefreshCw size={11} />
                      {issuesSyncing ? `Syncing… ${issuesSyncPct}%` : "Sync Issues"}
                    {Boolean(issuesSyncing) && <span className="text-[10px]">Syncing…</span>}</button>
                    {issuesSyncStep && (
                      <div className="absolute top-full mt-1 right-0 z-50 bg-dark-bg2 border border-dark-border rounded-lg px-3 py-2 text-[10px] min-w-[240px]">
                        {issuesSyncing && (
                          <div className="h-1 bg-dark-bg3 rounded-full overflow-hidden mb-1.5">
                            <div className="h-full bg-red-500 rounded-full transition-all" style={{ width: `${issuesSyncPct}%` }} />
                          </div>
                        )}
                        <span className="text-dark-text2">{issuesSyncStep}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Timeline filter */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] text-dark-text3 font-medium">Show issues from:</span>
                <div className="flex items-center gap-1 bg-dark-bg3 border border-dark-border rounded-lg p-0.5">
                  {([["all","All Time"], ["1","Last 24h"], ["15","Last 15d"], ["30","Last 30d"], ["60","Last 60d"]] as [IssuePreset, string][]).map(([val, label]) => (
                    <button key={val}
                      onClick={() => setIssuesPreset(val)}
                      className={`text-[10px] px-2.5 py-1 rounded-md transition-colors ${
                        issuesPreset === val && issuesPreset !== "custom"
                          ? "bg-red-500/20 text-red-300 font-semibold"
                          : "text-dark-text3 hover:text-dark-text2"
                      }`}
                    >{label}</button>
                  ))}
                  <button
                    onClick={() => setIssuesPreset("custom")}
                    className={`text-[10px] px-2.5 py-1 rounded-md transition-colors flex items-center gap-1 ${
                      issuesPreset === "custom"
                        ? "bg-red-500/20 text-red-300 font-semibold"
                        : "text-dark-text3 hover:text-dark-text2"
                    }`}
                  >
                    <Calendar size={10} /> Custom
                  </button>
                </div>
                {issuesPreset === "custom" && (
                  <div className="flex items-center gap-1.5 text-[10px]">
                    <input type="date" value={issuesCustomStart} onChange={e => setIssuesCustomStart(e.target.value)}
                      className="bg-dark-bg2 border border-dark-border rounded px-2 py-1 text-dark-text text-[10px] outline-none focus:border-red-500/50" />
                    <span className="text-dark-text3">to</span>
                    <input type="date" value={issuesCustomEnd} onChange={e => setIssuesCustomEnd(e.target.value)}
                      className="bg-dark-bg2 border border-dark-border rounded px-2 py-1 text-dark-text text-[10px] outline-none focus:border-red-500/50" />
                  </div>
                )}
                {issuesData && issuesData.total_issues > 0 && issuesPreset !== "all" && (
                  <span className="ml-auto text-[10px] text-red-400">
                    {issuesPreset === "1" ? "last 24h" : issuesPreset === "custom" ? `${issuesCustomStart} → ${issuesCustomEnd || "now"}` : `last ${issuesPreset}d`}
                  </span>
                )}
              </div>

              {<PageLoadingBoundary loading={Boolean(issuesLoading && !issuesData)} compact skeleton={<PageSkeleton name="Warehouse" variant="detail" className="!min-h-0 !h-auto">{(
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  {[0,1,2,3,4].map(i => <div key={i} className="card h-20  bg-dark-bg3/50" />)}
                </div>
              )}</PageSkeleton>}>{issuesData && issuesData.total_issues > 0 ? (
                <>
                  {/* AI: 3-card Insight Section */}
                  <div className="space-y-4">
                    <div className="flex items-center justify-end gap-2">
                      <button aria-busy={Boolean(aiGenerating)}
                        onClick={async () => {
                          if (aiGenerating) return;
                          setAiGenerating(true);
                          try {
                            const p = new URLSearchParams();
                            if (issuesPreset === "custom" && issuesCustomStart) {
                              p.set("start_date", issuesCustomStart);
                              if (issuesCustomEnd) p.set("end_date", issuesCustomEnd);
                            } else if (issuesPreset !== "all") {
                              p.set("days", issuesPreset);
                            }
                            p.set("refresh_ai", "true");
                            p.set("_", String(Date.now()));
                            const token = localStorage.getItem("tdo_token");
                            const headers: Record<string, string> = {};
                            if (token) headers["Authorization"] = `Bearer ${token}`;
                            await fetch(`/api/shipping/issues-overview?${p.toString()}`, { headers });
                            await refetchIssues();
                          } catch (err) {
                            console.error("AI generation failed:", err);
                          } finally {
                            setAiGenerating(false);
                          }
                        }}
                        disabled={aiGenerating}
                        className="flex items-center gap-1.5 text-[10px] px-3 py-1.5 rounded-lg bg-indigo-500/15 text-indigo-300 hover:bg-indigo-500/25 transition-colors disabled:opacity-50"
                      >
                        {aiGenerating ? (
                          <>
                            <Zap size={10} />
                            Generating AI Response...
                          </>
                        ) : (
                          <>
                            <Zap size={10} />  {Boolean(aiGenerating) ? "Generating…" : "Generate AI Response"}
                          </>
                        )}
                      </button>
                    </div>

                    {/* Combined Issue Cards */}
                    {(() => {
                      const merged = new Map<string, number>();
                      for (const t of issuesData.by_type || []) {
                        let key = t.issue_type;
                        if (key.startsWith("Out of Stock")) key = "Out of Stock";
                        else if (key.startsWith("Inventory-Related Hold")) key = "Inventory-Related Hold";
                        merged.set(key, (merged.get(key) || 0) + t.count);
                      }
                      const mergedTypes = Array.from(merged.entries()).map(([issue_type, count]) => ({ issue_type, count }));
                      
                      const iconMap: Record<string, any> = {
                        "Label Created but No Movement": <AlertTriangle size={14} className="text-amber-400" />,
                        "Pending Label Purchase": <Clock size={14} className="text-cyan-400" />,
                        "Out of Stock": <Package size={14} className="text-red-400" />,
                        "On Hold": <Users size={14} className="text-indigo-400" />,
                        "Inventory-Related Hold": <Warehouse size={14} className="text-amber-400" />,
                        "Shipment Stalled": <Truck size={14} className="text-violet-400" />,
                        "Shipment Critical": <AlertCircle size={14} className="text-red-500" />,
                      };

                      return (
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                          {mergedTypes.map((iss, i) => {
                            // 1. Root Cause
                            let cause = "";
                            if (iss.issue_type === "Out of Stock" || iss.issue_type === "Inventory-Related Hold") {
                              const top = (issuesData.top_oos_skus || []).slice(0, 3).map(s => s.sku).join(", ");
                              cause = top ? `Products out of stock: ${top}${issuesData.top_oos_skus.length > 3 ? "..." : ""}` : "Products are out of stock, awaiting vendor restock";
                            } else if (iss.issue_type === "Label Created but No Movement") {
                              cause = `Carrier never scanned ${iss.count} parcels — possible pickup failure or label errors`;
                            } else if (iss.issue_type === "Pending Label Purchase") {
                              cause = "Labels not yet created/paid for these orders";
                            } else if (iss.issue_type === "On Hold") {
                              cause = "Orders require manual review — vendor pickup, international, or payment verification";
                            } else if (iss.issue_type.includes("Stalled") || iss.issue_type.includes("Critical")) {
                              cause = "Tracking events stopped or delivery exceptions";
                            } else {
                              cause = "Operational backlog in fulfillment workflow";
                            }

                            // 2. AI Recommendation
                            const rec = (issuesData.ai_recommendations?.recommendations || []).find((r: any) => 
                              r.issue_type === iss.issue_type || 
                              r.issue_type.startsWith(iss.issue_type) ||
                              iss.issue_type.startsWith(r.issue_type)
                            );
                            
                            let recommendation = "";
                            if (rec && rec.action) {
                              recommendation = rec.action;
                            } else {
                              // Default fallbacks
                              if (iss.issue_type === "Out of Stock" || iss.issue_type === "Inventory-Related Hold") {
                                const topSku = (issuesData.top_oos_skus || [])[0];
                                recommendation = topSku ? `Restock ${topSku.sku} — blocked ${topSku.orders} orders` : `Restock out-of-stock items (${iss.count} orders blocked)`;
                              } else if (iss.issue_type === "Label Created but No Movement") {
                                recommendation = `Investigate carrier pickup for ${iss.count} parcels with labels but no movement`;
                              } else if (iss.issue_type === "Pending Label Purchase") {
                                recommendation = `Process labels for ${iss.count} pending orders`;
                              } else if (iss.issue_type === "On Hold") {
                                recommendation = `Review ${iss.count} held orders and resolve blockers`;
                              } else if (iss.issue_type.includes("Stalled") || iss.issue_type.includes("Critical")) {
                                recommendation = `Contact carriers about ${iss.count} stalled/critical shipments`;
                              } else {
                                recommendation = `Review ${iss.count} orders with ${iss.issue_type}`;
                              }
                            }

                            // 2b. Marketing Recommendation
                            let marketingRecommendation = "";
                            if (rec && rec.marketing_action) {
                              marketingRecommendation = rec.marketing_action;
                            } else {
                              // Default fallbacks for marketing
                              if (iss.issue_type === "Out of Stock" || iss.issue_type === "Inventory-Related Hold") {
                                const topSku = (issuesData.top_oos_skus || [])[0];
                                if (topSku) {
                                  marketingRecommendation = `Pause active social and paid ads for ${topSku.sku} to avoid wasted ad spend, and send campaigns for similar in-stock styles.`;
                                } else {
                                  marketingRecommendation = "Pause active social and paid ads for out-of-stock styles to avoid wasted ad spend, and turn on back-in-stock notifications.";
                                }
                              } else if (iss.issue_type === "Label Created but No Movement") {
                                marketingRecommendation = "Pause auto-triggered product review requests and shipping confirmation emails until carrier movement is detected to avoid negative reviews.";
                              } else if (iss.issue_type === "Pending Label Purchase") {
                                marketingRecommendation = "Check for expedited shipping requests in the queue, and prepare post-purchase welcome-back discount promotions.";
                              } else if (iss.issue_type === "On Hold") {
                                marketingRecommendation = "Proactively email affected buyers offering alternative active styles or a future purchase discount to maintain customer engagement.";
                              } else if (iss.issue_type.includes("Stalled") || iss.issue_type.includes("Critical")) {
                                marketingRecommendation = "Proactively email affected customers offering a $10 store credit or shipping rebate to protect brand goodwill and prevent cancellations.";
                              } else {
                                marketingRecommendation = "Coordinate targeted email updates to reassure affected buyers and maintain brand loyalty.";
                              }
                            }

                            return (
                              <div key={i} className="card border-dark-border hover:border-dark-border2 transition-all p-4 flex flex-col justify-between space-y-4">
                                <div className="space-y-3">
                                  {/* Title & Count Badge */}
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      {iconMap[iss.issue_type] || <AlertCircle size={14} className="text-dark-text3" />}
                                      <h4 className="text-xs font-semibold text-dark-text truncate" title={iss.issue_type}>
                                        {iss.issue_type}
                                      </h4>
                                    </div>
                                    <span className="shrink-0 px-2 py-0.5 rounded-full bg-red-500/10 text-red-400 border border-red-500/20 text-[10px] font-bold">
                                      {iss.count} orders
                                    </span>
                                  </div>

                                  {/* Root cause */}
                                  <div className="space-y-1">
                                    <div className="text-[9px] uppercase font-bold text-dark-text3 tracking-wider">Root Cause</div>
                                    <div className="text-xs text-dark-text2 pl-1 leading-normal">
                                      {cause}
                                    </div>
                                  </div>
                                </div>

                                <div className="space-y-3 pt-2 border-t border-dark-border/40">
                                  {/* AI Recommendation */}
                                  <div className="space-y-1">
                                    <div className="text-[9px] uppercase font-bold text-indigo-400 tracking-wider flex items-center gap-1">
                                      <Zap size={10} /> AI Recommendation
                                    </div>
                                    <div className={`text-xs text-indigo-200 pl-1 leading-normal bg-indigo-500/10 p-2.5 rounded border border-indigo-500/15 transition-all duration-300 ${aiGenerating ? "animate-pulse opacity-60" : ""}`}>
                                      {aiGenerating ? (
                                        <div className="space-y-1.5 py-0.5">
                                          <div className="h-2 bg-indigo-400/20 rounded w-11/12"></div>
                                          <div className="h-2 bg-indigo-400/20 rounded w-5/6"></div>
                                        </div>
                                      ) : (
                                        recommendation
                                      )}
                                    </div>
                                  </div>

                                  {/* Marketing Recommendation */}
                                  <div className="space-y-1">
                                    <div className="text-[9px] uppercase font-bold text-pink-400 tracking-wider flex items-center gap-1">
                                      <Megaphone size={10} /> Marketing Recommendation
                                    </div>
                                    <div className={`text-xs text-pink-200 pl-1 leading-normal bg-pink-500/10 p-2.5 rounded border border-pink-500/15 transition-all duration-300 ${aiGenerating ? "animate-pulse opacity-60" : ""}`}>
                                      {aiGenerating ? (
                                        <div className="space-y-1.5 py-0.5">
                                          <div className="h-2 bg-pink-400/20 rounded w-11/12"></div>
                                          <div className="h-2 bg-pink-400/20 rounded w-4/5"></div>
                                        </div>
                                      ) : (
                                        marketingRecommendation
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>
                </>
              ) : (
                <div className="card text-center py-10 border-dashed border-dark-border">
                  <ShieldAlert size={24} className="text-dark-text3 mx-auto mb-2" />
                  <p className="text-xs text-dark-text3">No issues data yet — click "Sync Issues" to fetch from ShipStation</p>
                  <p className="text-[10px] text-dark-text3 mt-1">Fetches: awaiting shipment, on hold, stalled tracking</p>
                </div>
              )}</PageLoadingBoundary>}
            </div>
            {/* ── End Issues Section ── */}

            {/* Carrier breakdown — shows skeleton while loading, inline refresh indicator otherwise */}
            {carrierFetching && !carrierData ? (
              <TableSkeleton rows={6} cols={6} />
            ) : (
              <div className="card space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <h3 className="text-xs font-semibold flex items-center gap-1.5">
                    <Truck size={15} className="text-indigo-400" />
                    ShipStation Service Performance Log
                  </h3>
                  
                  <div className="flex items-center gap-2">
                    <label className="text-[10px] text-dark-text3 font-medium">Filter Carrier:</label>
                    <ProductSelect
                      value={carrierFilter}
                      onChange={(e) => setCarrierFilter(e.target.value)}
                      className="bg-dark-bg3 border border-dark-border2 text-dark-text rounded-lg px-2 py-1 text-[11px] outline-none cursor-pointer focus:border-dark-accent transition-colors"
                    >
                      {carriers.map((c) => (
                        <option key={c} value={c}>
                          {c === "All" ? "All Carriers" : c}
                        </option>
                      ))}
                    </ProductSelect>
                  </div>
                </div>

                <div className="overflow-x-auto max-h-[300px] overflow-y-auto scrollbar-thin">
                  <ColorableTable id="WarehousePage-4"><table className="w-full text-xs">
                    <thead>
                      <tr className="text-dark-text3 border-b-2 border-dark-border text-[10px]">
                        <th className="text-left py-2.5 font-semibold">Date</th>
                        <th className="text-left py-2.5 font-semibold">Carrier</th>
                        <th className="text-left py-2.5 font-semibold">Service Level</th>
                        <th className="text-right py-2.5 font-semibold">Packages</th>
                        <th className="text-right py-2.5 font-semibold">Total Spend</th>
                        <th className="text-right py-2.5 font-semibold">Avg Cost/Postage</th>
                        <th className="text-right py-2.5 font-semibold">Top Dest. State</th>
                      </tr>
                    </thead>
                    <tbody>
                        {(carrierData?.length ?? 0) === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-dark-text3 text-xs">
                            No carrier data found matching criteria
                          </td>
                        </tr>
                      ) : (
                          (carrierData ?? []).map((c) => (
                          <tr key={c.id} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors h-10">
                            <td className="py-2 text-dark-text3 text-[10px] whitespace-nowrap">{c.date}</td>
                            <td className="py-2 font-semibold text-dark-text2">{c.carrier}</td>
                            <td className="py-2">
                              <span className="bg-dark-bg3 border border-dark-border2 text-dark-text2 text-[9px] px-1.5 py-0.5 rounded font-medium">
                                {c.service_level}
                              </span>
                            </td>
                            <td className="py-2 text-right">{fmtNumber(c.package_count)}</td>
                            <td className="py-2 text-right font-bold text-dark-text">{fmtCurrency(c.total_spend)}</td>
                            <td className="py-2 text-right font-medium text-emerald-400">{fmtCurrency(c.avg_cost_per_service)}</td>
                            <td className="py-2 text-right font-medium text-dark-text3 pr-4">{c.top_destination_state || "—"}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table></ColorableTable>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Tab: Connections ──────────────────────────────── */}
        {tab === "connections" && (
          <div className="space-y-4 mt-1">
            <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
              <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
              <div>
                <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Connection Diagnostics</h4>
                <p className="text-[11px] text-dark-text3 mt-0.5">
                  This page pulls real-time and cached data from the following third-party integrations and platforms.
                </p>
              </div>
            </div>

            <div className="max-w-xl">
              {/* Google Sheets API */}
              <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                      <FileText size={15} className="text-emerald-400" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                      <p className="text-[9px] text-dark-text3">Shipping and exceptions data</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                    Connected
                  </div>
                </div>
                <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                  Reads the ShipStation summary dashboard and All OOS Items directly from the connected Google Sheet.
                </p>
                <div className="mb-4">
                  <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                  <div className="flex flex-wrap gap-1.5">
                    {["Data Overview", "Summary sheet", "All OOS Items"].map(item => (
                      <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                    ))}
                  </div>
                </div>
                <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Shipping Overview Sheet:</span>
                    <a
                      href={summaryData?.source_url || "https://docs.google.com/spreadsheets/d/1N_CeWo0U5Vf3ulbo2fAzvfGYRIuu5mhgPKenSmdAybM/edit?gid=2047532968#gid=2047532968"}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-semibold text-right underline underline-offset-2"
                    >
                      Open Sheet
                      <ExternalLink size={10} />
                    </a>
                  </div>
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-dark-text3">Auth:</span>
                    <span className="text-dark-text2 font-semibold text-right">Service Account</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </>

      {tab === "oos_details" && canUse("details") && activeOosRow && expandedOosRow && <OosItemDetailModal key={expandedOosRow} row={activeOosRow} imageUrl={activeOosRow.image_url || oosImages[extractOosStyle(activeOosRow)]} position={activeOosIndex + 1} total={sortedSheetRows.length} selectedTab={oosModalTab} onTabChange={setOosModalTab} onClose={() => setExpandedOosRow(null)} onPrevious={activeOosIndex > 0 ? () => navigateOosItem(-1) : undefined} onNext={activeOosIndex < sortedSheetRows.length - 1 ? () => navigateOosItem(1) : undefined} canEdit={canEdit} canEditEmployeeNotes={canEditEmployeeNotes} canEditManagerNotes={canEditManagerNotes} employeeNotes={oosRowEdits[expandedOosRow]?.employeeNotes || ""} managerNotes={oosRowEdits[expandedOosRow]?.managerNotes || ""} onNote={(field, value) => setOosRowEdits(previous => ({ ...previous, [expandedOosRow]: { ...previous[expandedOosRow], [field]: value } }))} flags={oosFlags[expandedOosRow] || { confirmed_by_manu: false, recount: false }} canEditFlags={canEditOosFlags} onFlag={field => toggleOosFlag(expandedOosRow, field)} />}

      {/* Image zoom modal */}
      {zoomedImage && canOpenImage && (
        <PageOverlay><div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 backdrop-blur-sm"
          onClick={() => setZoomedImage(null)}
        >
          <div
            className="relative max-h-[85vh] max-w-[60vw] overflow-hidden rounded-2xl border border-dark-border shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={zoomedImage}
              alt="Product"
              className="block max-h-[85vh] max-w-[60vw] object-contain"
            />
            <button
              onClick={() => setZoomedImage(null)}
              className="absolute top-3 right-3 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 transition-colors text-xs font-bold"
            >
              ✕
            </button>
          </div>
        </div></PageOverlay>
      )}
    </div>
</PageLoadingBoundary>
    </PC.Provider></TableControlsWorkspace>
  );
}



