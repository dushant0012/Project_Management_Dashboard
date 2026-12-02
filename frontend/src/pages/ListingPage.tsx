import { PanelTitle } from "../components/products/PanelTitle";
import { ColumnVisibilityMenu } from "../components/table/ColumnVisibilityMenu";

import ColorableTable from "../components/table/ColorableTable";
import { SkBlock } from "../components/ui/SkeletonPrimitives";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import PageSkeleton from "../components/ui/PageSkeleton";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { loadUserColumns, saveUserColumns } from "../lib/columnPrefs";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { api } from "../lib/api";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";
import ListingAuditPanel from "../components/listing/ListingAuditPanel";
import ProductListingHealth from "../components/listing/ProductListingHealth";
import { ViewSwitch } from "../components/task_management/ui";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";

import { ListChecks, FileSpreadsheet, RefreshCw, Package, TrendingUp, ShoppingCart, Users, Calendar, Send, ExternalLink, Search, MessageSquare, AlertCircle, CheckCircle, FileText, ShoppingBag, Shield, BarChart2, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";

interface Props {
  auth: {
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
    user?: { role: string } | null;
    sections?: SectionAccess | null;
  };
  embedded?: boolean;
  initialTab?: string;
}

type ListingTab = "overview" | "vendor-sync" | "ai-audit" | "connections";

const STORE_COLORS: Record<string, string> = {
  tdo: "border-indigo-500",
  wdo: "border-emerald-500",
  kos: "border-amber-500",
  im: "border-sky-500",
};

const STORE_BG: Record<string, string> = {
  tdo: "bg-indigo-500/10",
  wdo: "bg-emerald-500/10",
  kos: "bg-amber-500/10",
  im: "bg-sky-500/10",
};

const STORE_TEXT: Record<string, string> = {
  tdo: "text-indigo-400",
  wdo: "text-emerald-400",
  kos: "text-amber-400",
  im: "text-sky-400",
};

const LISTING_OVERVIEW_CACHE_KEY = "listing_overview_cache_v1";

// ── Chat message type ────────────────────────────────────────

interface ChatMsg {
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: Date;
}

interface MissingStyle {
  title: string;
  link: string;
  image: string;
  style_number: string;
  on_our_site: boolean;
}

export default function ListingPage({ auth, embedded = false }: Props) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "product_errors");
  const canUse = useCallback((name: string) => !embedded || (
    (auth.user?.role === "admin" || auth.sections?.product_errors?.can_sub_view_product_errors_listing === true) &&
    isDashboardTabOn(dashboards, "product_errors", name === "connections" ? "listing_connections" : "listing_overview") &&
    canUseDashboardFeature(dashboard, `can_feature_pe_listing_${name}`, auth.user?.role, auth.sections?.product_errors, dashboards)
  ), [embedded, auth.user?.role, auth.sections?.product_errors, dashboard, dashboards]);
  // Inside Product Errors the Listing tab is the overview only: the Connections tab (and the tab strip) are not shown there.
  const availableTabs = (embedded ? ["overview"] : ["overview", "connections"] as ListingTab[]).filter(key =>
    canUse(key) && (!embedded || isDashboardTabOn(dashboards, "product_errors", `listing_${key}`)));
  const [requestedTab, setTab] = useState<ListingTab>("overview");
  const tab = availableTabs.includes(requestedTab) ? requestedTab : availableTabs[0];
  const overviewAllowed = useRef(false);
  overviewAllowed.current = availableTabs.includes("overview");
  const syncAllowed = useRef(false);
  syncAllowed.current = canUse("sync");
  // Product Errors opens on the audit-style view (the Audit Template's health layout); the classic UI stays one click away.
  const [view, setView] = useState<"health" | "classic">("health");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [syncingShopify, setSyncingShopify] = useState(false);
  const [syncStep, setSyncStep] = useState<string>("");
  const [syncPct, setSyncPct] = useState<number>(0);
  const syncStream = useRef<EventSource | null>(null);
  useEffect(() => () => syncStream.current?.close(), []);
  useEffect(() => {
    if (!canUse("sync")) {
      syncStream.current?.close();
      syncStream.current = null;
      setSyncingShopify(false);
      setSyncStep("");
    }
  }, [canUse]);

  // ── Overview state ─────────────────────────────────────────
  const [overview, setOverview] = useState<any>(null);
  const [expandedTodayRow, setExpandedTodayRow] = useState<number | null>(null);
  const [todaySortBy, setTodaySortBy] = useUserPreferenceState<string | null>("listing.todaySortBy", null);
  const [todaySortDir, setTodaySortDir] = useUserPreferenceState<"asc" | "desc">("listing.todaySortDir", "asc");
  const [mtdSortBy, setMtdSortBy] = useUserPreferenceState<string | null>("listing.mtdSortBy", null);
  const [mtdSortDir, setMtdSortDir] = useUserPreferenceState<"asc" | "desc">("listing.mtdSortDir", "desc");
  const [todayImages, setTodayImages] = useState<Record<string, string>>({});
  const [hoverImage, setHoverImage] = useState<{ src: string; x: number; y: number } | null>(null);
  useEffect(() => {
    if (tab !== "overview" || !canUse("details")) {
      setExpandedTodayRow(null);
      setHoverImage(null);
    }
  }, [canUse, tab]);

  const [visibleTodayCols, setVisibleTodayCols] = useState<string[] | null>(() =>
    loadUserColumns<string[] | null>("listing.visibleTodayCols", null)
  );
  const [colDropdownOpen, setColDropdownOpen] = useState(false);

  // ── Helper memos for Today's Listings column visibility ─────
  const allTodayHeaders = useMemo<string[]>(() => {
    if (!overview?.today?.headers) return [];
    const visibleHeaders = (overview.today.headers as string[]).filter((h: string) => {
      const lower = h.toLowerCase();
      return !lower.includes("listing link") && !lower.includes("style") && !lower.includes("image_url");
    });
    const productHeader = visibleHeaders.find((h: string) => {
      const lower = h.toLowerCase();
      return lower.includes("product") || lower.includes("title");
    });
    return productHeader
      ? [productHeader, ...visibleHeaders.filter((h: string) => h !== productHeader)]
      : visibleHeaders;
  }, [overview?.today?.headers]);

  const activeTodayCols = useMemo<string[]>(() => {
    if (visibleTodayCols === null) return allTodayHeaders;
    return allTodayHeaders.filter(h => visibleTodayCols.includes(h));
  }, [allTodayHeaders, visibleTodayCols]);

  const isAlwaysVisible = useCallback((header: string) => {
    return header === allTodayHeaders[0];
  }, [allTodayHeaders]);

  const toggleTodayCol = useCallback((header: string) => {
    if (isAlwaysVisible(header)) return;
    const currentList = visibleTodayCols !== null ? visibleTodayCols : allTodayHeaders;
    if (currentList.includes(header)) {
      setVisibleTodayCols(currentList.filter(h => h !== header));
    } else {
      setVisibleTodayCols([...currentList, header]);
    }
  }, [visibleTodayCols, allTodayHeaders, isAlwaysVisible]);

  // Persist the Today's Listings column choices per-user (survives refresh + login).
  useEffect(() => {
    saveUserColumns("listing.visibleTodayCols", visibleTodayCols);
  }, [visibleTodayCols]);



  // ── Competitor chat state ──────────────────────────────────
  const [chatMessages, setChatMessages] = useState<ChatMsg[]>([
    {
      role: "system",
      content:
        "Hi! I'm your competitor analysis assistant. Ask me anything — like *\"Find what Ladivine styles we are missing from newyorkdress.com\"* or *\"Compare our pricing for Jovani with competitors\"*.",
      timestamp: new Date(),
    },
  ]);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [chatVendor, setChatVendor] = useState("");
  const [missingStyles, setMissingStyles] = useState<MissingStyle[]>([]);
  const [scrapeLoading, setScrapeLoading] = useState(false);
  const [scrapeError, setScrapeError] = useState("");
  const chatEndRef = useRef<HTMLDivElement>(null);

  // ── Data loading ───────────────────────────────────────────
  const loadOverview = useCallback(async (force = false) => {
    if (!overviewAllowed.current || (force && !canUse("refresh"))) return;
    setLoadError("");
    try {
      // Remove the legacy full-response cache; large listing sheets can exceed browser storage quotas.
      try { localStorage.removeItem(LISTING_OVERVIEW_CACHE_KEY); } catch { /* storage unavailable */ }
      const data = await api.getListingOverview(force);
      if (!overviewAllowed.current) return;
      setOverview(data);
      // The Connections tab only needs a timestamp, not another copy of the sheet data.
      try {
        localStorage.setItem(LISTING_OVERVIEW_CACHE_KEY, JSON.stringify({ savedAt: Date.now() }));
      } catch { /* a full browser store must not turn a successful load into an error */ }
    } catch (e) {
      console.error("Overview load failed", e);
      if (overviewAllowed.current) setLoadError(e instanceof Error ? e.message : "Unable to load listing data.");
    }
  }, [canUse]);

  const loadAll = useCallback(
    async (showSpinner = true, force = false) => {
      if (showSpinner) setLoading(true);
      else setRefreshing(true);
      await loadOverview(force);
      setLoading(false);
      setRefreshing(false);
    },
    [loadOverview]
  );

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleSyncSheet() {
    if (syncingSheet || !canUse("refresh")) return;
    setSyncingSheet(true);
    try {
      await loadOverview(true);
    } finally {
      setSyncingSheet(false);
    }
  }

  // Auto-scroll chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  // Check sync status once on load
  useEffect(() => {
    if (!syncAllowed.current) return;
    async function checkInitial() {
      try {
        const res = await api.getVendorSyncStatus();
        if (!syncAllowed.current) return;
        if (res.is_syncing) {
          setSyncingShopify(true);
        }
      } catch (e) { }
    }
    checkInitial();
  }, [canUse]);

  // Poll only when syncing
  useEffect(() => {
    if (!syncingShopify || !syncAllowed.current) return;

    const timer = setInterval(async () => {
      if (!syncAllowed.current) return;
      try {
        const res = await api.getVendorSyncStatus();
        if (!syncAllowed.current) return;
        if (!res.is_syncing) {
          setSyncingShopify(false);
          void loadOverview();
          alert("Shopify Sync Complete!");
        }
      } catch (e) { }
    }, 5000);

    return () => clearInterval(timer);
  }, [syncingShopify, loadOverview]);


  // ── Chat handler ───────────────────────────────────────────
  async function handleChatSend() {
    const msg = chatInput.trim();
    if (!msg || chatLoading) return;

    const userMsg: ChatMsg = {
      role: "user",
      content: msg,
      timestamp: new Date(),
    };
    setChatMessages((prev) => [...prev, userMsg]);
    setChatInput("");
    setChatLoading(true);

    try {
      const res = await api.competitorChat(msg, chatVendor || undefined);
      const assistantMsg: ChatMsg = {
        role: "assistant",
        content: res.reply,
        timestamp: new Date(),
      };
      setChatMessages((prev) => [...prev, assistantMsg]);
    } catch (e: any) {
      const errMsg: ChatMsg = {
        role: "assistant",
        content: `⚠️ Error: ${e.message || "Something went wrong"}`,
        timestamp: new Date(),
      };
      setChatMessages((prev) => [...prev, errMsg]);
    } finally {
      setChatLoading(false);
    }
  }

  // ── Competitor scrape ──────────────────────────────────────
  async function handleScrape() {
    if (!chatVendor.trim()) return;
    setScrapeLoading(true);
    setScrapeError("");
    setMissingStyles([]);
    try {
      const res = await api.competitorScrape(chatVendor.trim());
      if (res.error) setScrapeError(res.error);
      setMissingStyles(res.missing_styles || []);

      const sysMsg: ChatMsg = {
        role: "assistant",
        content: res.error
          ? `⚠️ Scrape had issues: ${res.error}. We have ${res.our_style_count} styles for ${chatVendor}.`
          : `Found ${res.missing_count} potentially missing styles for *${chatVendor}* on newyorkdress.com (we have ${res.our_style_count} styles in our catalog). Results shown below.`,
        timestamp: new Date(),
      };
      setChatMessages((prev) => [...prev, sysMsg]);
    } catch (e: any) {
      setScrapeError(e.message || "Scrape failed");
    } finally {
      setScrapeLoading(false);
    }
  }

  // ── Audit view (shared health layout) ──────────────────────
  const healthOn = embedded && view === "health" && tab === "overview" && overview?.source === "google_sheet";
  const viewSwitch = embedded && tab === "overview" && overview?.source === "google_sheet" ? (
    null
  ) : null;
  const healthActions = (
    <>
      {viewSwitch}
      <button type="button" className="tm-btn" aria-busy={Boolean(syncingSheet)} title="Sync Sheet" aria-label="Sync Sheet"
        disabled={syncingSheet || !canUse("refresh")} onClick={handleSyncSheet}>
        <RefreshCw size={14} />
      </button>
      <button type="button" className="tm-btn" aria-busy={Boolean(syncingShopify)} disabled={syncingShopify || !canUse("sync")}
        title={syncStep || "Sync Shopify"} aria-label="Sync Shopify"
        onClick={() => {
          if (syncingShopify || !canUse("sync")) return;
          setSyncingShopify(true);
          setSyncStep("Starting...");
          setSyncPct(0);
          const es = api.streamVendorAuditSync(true);
          syncStream.current?.close();
          syncStream.current = es;
          es.onmessage = (e) => {
            try {
              const d = JSON.parse(e.data);
              setSyncStep(d.count > 0 ? `${d.step} (${d.count.toLocaleString()} products saved)` : d.step || "");
              setSyncPct(d.pct || 0);
              if (d.done) {
                es.close();
                setSyncingShopify(false);
                setSyncStep(d.result?.error ? `Error: ${d.result.error}` : "Done! All data refreshed.");
                setTimeout(() => { setSyncStep(""); setSyncPct(0); }, 6000);
              }
            } catch { }
          };
          es.onerror = () => {
            es.close();
            setSyncingShopify(false);
            setSyncStep("Connection error — check server");
            setTimeout(() => setSyncStep(""), 5000);
          };
        }}>
        <Package size={14} />{syncingShopify ? <span className="text-[10px]">{syncPct}%</span> : null}
      </button>
    </>
  );

  // ── Render ─────────────────────────────────────────────────
  return (
    <PageLoadingBoundary skeletonKey="listing" tab={tab}
      scope="page"
      name="Listing Manager"
      variant="cards"
      loading={tab === "overview" && loading && !overview}
      error={Boolean(loadError)}
    >
    <div className={embedded ? "w-full min-w-0" : "w-full min-w-0 px-4 py-3 md:px-6"}>
      {tab === "overview" && loadError && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-rose-400/20 bg-rose-500/5 p-3 text-xs text-dark-text2">
          <span>{loadError}</span>
          <button type="button" className="btn-secondary shrink-0" disabled={loading || refreshing} onClick={() => void loadAll()}>Retry</button>
        </div>
      )}
      {/* Top bar */}
      {!healthOn && viewSwitch && <div className="mb-2 flex justify-end">{viewSwitch}</div>}
      {!healthOn && <div className="mb-3 flex items-center justify-between gap-3 pb-1">
        <div className="shrink-0">
          <PanelTitle className="text-xl font-bold">Listing Manager</PanelTitle>
          <p className="text-xs text-dark-text3 mt-0.5">
            Inventory overview · Competitor analysis
          </p>
        </div>
        <div className="relative flex shrink-0 items-center gap-2 whitespace-nowrap [&>button]:shrink-0 [&>button]:whitespace-nowrap">
          <button aria-busy={Boolean(syncingSheet)}
            onClick={handleSyncSheet}
            disabled={syncingSheet || !canUse("refresh")}
            className="btn-secondary inline-flex items-center gap-1.5"
          >
            <RefreshCw size={11} />
            {syncingSheet ? "Syncing..." : "Sync Sheet"}
          </button>
          <button aria-busy={Boolean(syncingShopify)}
            onClick={() => {
              if (syncingShopify || !canUse("sync")) return;
              setSyncingShopify(true);
              setSyncStep("Starting...");
              setSyncPct(0);
              const es = api.streamVendorAuditSync(true);
              syncStream.current?.close();
              syncStream.current = es;
              es.onmessage = (e) => {
                try {
                  const d = JSON.parse(e.data);
                  const label = d.count > 0
                    ? `${d.step} (${d.count.toLocaleString()} products saved)`
                    : d.step || "";
                  setSyncStep(label);
                  setSyncPct(d.pct || 0);
                  if (d.done) {
                    es.close();
                    setSyncingShopify(false);
                    setSyncStep(d.result?.error ? `Error: ${d.result.error}` : "Done! All data refreshed.");
                    setTimeout(() => { setSyncStep(""); setSyncPct(0); }, 6000);
                  }
                } catch { }
              };
              es.onerror = () => {
                es.close();
                setSyncingShopify(false);
                setSyncStep("Connection error — check server");
                setTimeout(() => setSyncStep(""), 5000);
              };
            }}
            disabled={syncingShopify || !canUse("sync")}
            className={`btn-secondary inline-flex items-center gap-1.5 ${Boolean(syncingShopify) ? "!w-auto px-2" : ""}`}
          >
            <Package size={11} />
            {syncingShopify ? `Syncing… ${syncPct}%` : "Sync Shopify"}
          {Boolean(syncingShopify) && <span className="text-[10px]">Syncing…</span>}</button>
          {syncStep && (
            <div className="absolute top-full mt-1 right-0 z-50 bg-dark-bg2 border border-dark-border rounded-lg px-3 py-2 text-[10px] text-dark-text3 max-w-xs">
              <div className="flex items-center gap-2 mb-1">
                <div className="h-1 flex-1 bg-dark-bg3 rounded-full overflow-hidden">
                  <div className="h-full bg-indigo-500 rounded-full transition-all duration-500" style={{ width: `${syncPct}%` }} />
                </div>
                <span className="shrink-0 text-indigo-400 font-medium">{syncPct}%</span>
              </div>
              <span className="text-dark-text2">{syncStep}</span>
            </div>
          )}

          {tab === "overview" && overview?.source === "google_sheet" && (
            <ColumnVisibilityMenu menu="listing-today" columns={allTodayHeaders.map(key => ({ key, label: key, locked: isAlwaysVisible(key) }))} isVisible={key => visibleTodayCols === null || visibleTodayCols.includes(key)} onToggle={toggleTodayCol} onReset={() => setVisibleTodayCols(null)} onShowAll={() => setVisibleTodayCols(null)} />
          )}

          <button aria-busy={Boolean(refreshing)}
            onClick={() => loadAll(false, true)}
            disabled={refreshing || !canUse("refresh")}
            className="btn-primary"
          >
            <RefreshCw size={11} />
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>}

      {/* Tabs */}
      {!embedded && <div className="flex gap-1 mb-3 border-b border-dark-border pb-0">
        {(
          [
            { key: "overview", label: "Overview" },
            // { key: "ai-audit", label: "AI Audit" },
            { key: "connections", label: "Connections" },
          ] as { key: ListingTab; label: string }[]
        ).filter(t => availableTabs.includes(t.key)).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${tab === t.key
              ? "bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px"
              : "text-dark-text3 hover:text-dark-text2"
              }`}
          >
            {t.label}
          </button>
        ))}
      </div>}

      {availableTabs.length === 0 && <p className="text-sm text-dark-text3">No Listing tabs are available for your account.</p>}

      {/* ═══════ OVERVIEW TAB ═══════ */}
      {healthOn && (
        <ProductListingHealth overview={overview} fetchedAt={null} refreshing={refreshing}
          onRefresh={() => void loadAll(false, true)} headerActions={healthActions} />
      )}
      {!healthOn && tab === "overview" && overview?.source === "google_sheet" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
            {[
              { label: "Today's Listings", value: overview.metrics?.today_listings ?? 0, icon: Package, color: "text-indigo-300", border: "border-indigo-500" },
              { label: "Active Today", value: overview.metrics?.today_active ?? 0, icon: CheckCircle, color: "text-emerald-300", border: "border-emerald-500" },
              { label: "MTD New Styles", value: overview.metrics?.mtd_new_styles ?? 0, icon: TrendingUp, color: "text-sky-300", border: "border-sky-500" },
              { label: "Business Days", value: overview.metrics?.business_days ?? 0, icon: Calendar, color: "text-amber-300", border: "border-amber-500" },
              { label: "Vendors Added", value: overview.metrics?.vendor_count ?? 0, icon: Users, color: "text-fuchsia-300", border: "border-fuchsia-500" },
            ].map((metric) => (
              <div key={metric.label} className={`card border-t-[3px] ${metric.border}`}>
                <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-dark-text3">
                  <metric.icon size={13} className={metric.color} />
                  {metric.label}
                </div>
                <div className={`text-2xl font-black ${metric.color}`}>
                  {Number(metric.value || 0).toLocaleString()}
                </div>
              </div>
            ))}
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
            <section className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2">
              <div className="flex items-center justify-between border-b border-dark-border px-4 py-3">
                <h3 className="text-sm font-bold text-dark-text">Top Vendors MTD</h3>
                <span className="text-[10px] text-dark-text3">{overview.top_vendors?.length || 0} vendors</span>
              </div>
              <div className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2">
                {(overview.top_vendors || []).map((vendor: { vendor: string; count: number }, idx: number) => (
                  <div key={vendor.vendor} className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-[10px] font-bold text-indigo-300">
                        {idx + 1}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-dark-text2">{vendor.vendor}</span>
                      <span className="text-sm font-black text-indigo-300">{vendor.count}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2">
              <div className="flex items-center justify-between border-b border-dark-border px-4 py-3">
                <h3 className="text-sm font-bold text-dark-text">{overview.mtd?.title || "MTD Tally"}</h3>
                <span className="text-[10px] text-dark-text3">{overview.mtd?.rows?.length || 0} rows</span>
              </div>
              <div className="max-h-[360px] overflow-auto px-4 pb-3">
                <ColorableTable id="ListingPage-1"><table className="w-full min-w-[720px] text-xs">
                  <thead className="sticky top-0 z-10 bg-dark-bg2">
                    <tr className="border-b-2 border-dark-border text-left text-[10px] uppercase tracking-wide text-dark-text3">
                      {(overview.mtd?.headers || []).map((header: string) => {
                        const lower = header.toLowerCase();
                        const isSortable = lower.includes("new styles") || lower.includes("date") || lower.includes("day");
                        return (
                          <th
                            key={header}
                            className={`px-2 py-2.5 font-semibold ${isSortable ? "cursor-pointer select-none hover:text-dark-text2" : ""}`}
                            onClick={isSortable ? () => {
                              if (mtdSortBy === header) {
                                setMtdSortDir(d => d === "asc" ? "desc" : "asc");
                              } else {
                                setMtdSortBy(header);
                                setMtdSortDir(lower.includes("date") || lower.includes("day") ? "asc" : "desc");
                              }
                            } : undefined}
                          >
                            <span className="inline-flex items-center gap-1">
                              {header}
                              {isSortable && (
                                mtdSortBy === header
                                  ? (mtdSortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />)
                                  : <ArrowUpDown size={10} className="opacity-30" />
                              )}
                            </span>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const rows = [...(overview.mtd?.rows || [])];
                      if (mtdSortBy) {
                        const lowerSortBy = mtdSortBy.toLowerCase();
                        const isNumeric = lowerSortBy.includes("new styles") || lowerSortBy.includes("count") || lowerSortBy.includes("qty") || lowerSortBy.includes("inventory");
                        const isDateCol = lowerSortBy.includes("date") || lowerSortBy.includes("day");

                        rows.sort((a, b) => {
                          const valA = a[mtdSortBy] || "";
                          const valB = b[mtdSortBy] || "";

                          if (isNumeric) {
                            const va = parseFloat(valA.replace(/[$,]/g, "")) || 0;
                            const vb = parseFloat(valB.replace(/[$,]/g, "")) || 0;
                            return mtdSortDir === "asc" ? va - vb : vb - va;
                          }

                          if (isDateCol) {
                            const da = Date.parse(valA);
                            const db = Date.parse(valB);
                            if (!isNaN(da) && !isNaN(db)) {
                              return mtdSortDir === "asc" ? da - db : db - da;
                            }
                          }

                          return mtdSortDir === "asc"
                            ? valA.localeCompare(valB, undefined, { numeric: true, sensitivity: 'base' })
                            : valB.localeCompare(valA, undefined, { numeric: true, sensitivity: 'base' });
                        });
                      }
                      return rows;
                    })().map((row: Record<string, string>, idx: number) => (
                      <tr key={idx} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
                        {(overview.mtd?.headers || []).map((header: string) => (
                          <td key={header} className="px-2 py-2 text-dark-text2">{row[header] || "-"}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table></ColorableTable>
              </div>
            </section>
          </div>

          <PC.Provider panelKey={embedded ? "product_errors.listing" : "products.listing"} user={auth.user}>
          <section className="rounded-xl border border-dark-border bg-dark-bg2">
            <div className="flex items-center justify-between border-b border-dark-border px-4 py-3">
              <h3 className="text-sm font-bold text-dark-text">{overview.today?.title || "Today's Listings"}</h3>
              <PC.Toolbar />
              <span className="text-[10px] text-dark-text3">{overview.today?.rows?.length || 0} rows</span>
            </div>
            <div className="max-h-[560px] overflow-auto px-4 pb-3">
              <ColorableTable id="ListingPage-2"><table className="w-full min-w-[900px] text-xs">
                <thead className="sticky top-0 z-10 bg-dark-bg2">
                  <tr className="border-b-2 border-dark-border text-left text-[10px] uppercase tracking-wide text-dark-text3">
                    {activeTodayCols.map((header: string) => {
                      const lower = header.toLowerCase();
                      const isPrice = lower.includes("price");
                      return (
                        <th key={header}
                          className={`px-2 py-2.5 font-semibold ${isPrice ? "cursor-pointer select-none hover:text-dark-text2" : ""}`}
                          onClick={isPrice ? () => {
                            if (todaySortBy === header) {
                              setTodaySortDir(d => d === "asc" ? "desc" : "asc");
                            } else {
                              setTodaySortBy(header);
                              setTodaySortDir("asc");
                            }
                          } : undefined}
                        >
                          <span className="inline-flex items-center gap-1">
                            {header}
                            {isPrice && (
                              todaySortBy === header
                                ? (todaySortDir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />)
                                : <ArrowUpDown size={10} className="opacity-30" />
                            )}
                          </span>
                        </th>
                      );
                    })}
                    <PC.Headers />
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const rows = [...(overview.today?.rows || [])];
                    const priceHeader = (overview.today?.headers || []).find((h: string) => h.toLowerCase().includes("price"));
                    if (todaySortBy && priceHeader) {
                      rows.sort((a, b) => {
                        const va = parseFloat((a[priceHeader] || "").replace(/[$,]/g, "")) || 0;
                        const vb = parseFloat((b[priceHeader] || "").replace(/[$,]/g, "")) || 0;
                        return todaySortDir === "asc" ? va - vb : vb - va;
                      });
                    }
                    return rows;
                  })().map((row: Record<string, string>, idx: number) => {
                    const styleHeader = (overview.today?.headers || []).find((h: string) => h.toLowerCase().includes("style"));
                    const styleNo = styleHeader ? (row[styleHeader] || "") : "";
                    const prodHeader = (overview.today?.headers || []).find((h: string) => {
                      const l = h.toLowerCase();
                      return (l.includes("product") || l.includes("title")) && !l.includes("style");
                    });
                    const sizeHeader = (overview.today?.headers || []).find((h: string) => h.toLowerCase().includes("size"));
                    const isExpanded = canUse("details") && expandedTodayRow === idx;
                    const imgUrl = todayImages[styleNo] || row["image_url"] || "";
                    return (
                      <tr key={idx} className={`border-b border-dark-border/50 transition-colors ${isExpanded ? "bg-dark-bg3/30" : "hover:bg-dark-bg3/50"} h-[52px]`}>
                        {activeTodayCols.map((header: string) => {
                          const value = row[header] || "-";
                          const isLink = /^https?:\/\//i.test(value);
                          const isStatus = header.toLowerCase() === "status";
                          const isProductCol = prodHeader ? header === prodHeader : false;
                          const isSizeCol = sizeHeader ? header === sizeHeader : false;
                          return (
                            <td key={header}
                              className={`px-2 py-2 text-dark-text2 ${isProductCol ? "cursor-pointer max-w-[320px]" : isSizeCol ? "max-w-[100px]" : "max-w-[360px]"}`}
                              onClick={canUse("details") && isProductCol && styleNo ? () => {
                                const next = isExpanded ? null : idx;
                                setExpandedTodayRow(next);
                                if (next && styleNo && !todayImages[styleNo] && !row["image_url"]) {
                                  api.getProductCard(styleNo).then((card: any) => {
                                    if (card?.first_image_url)
                                      setTodayImages(prev => ({ ...prev, [styleNo]: card.first_image_url }));
                                  }).catch(() => {});
                                }
                              } : undefined}
                            >
                              {isStatus ? (
                                <span className="inline-flex rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                  {value}
                                </span>
                              ) : isLink ? (
                                <a href={value} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] font-semibold text-indigo-300 hover:text-indigo-200">
                                  Open <ExternalLink size={10} />
                                </a>
                              ) : isSizeCol ? (
                                <span className="text-sm font-bold text-dark-text tracking-wide">{value}</span>
                              ) : isProductCol ? (
                                <div className="flex items-start gap-2.5">
                                  {imgUrl ? (
                                    <div
                                      className="h-12 w-10 shrink-0 overflow-hidden rounded-md border border-dark-border bg-dark-bg3 transition-colors hover:border-indigo-400"
                                      onMouseEnter={(e) => { if (canUse("details")) setHoverImage({ src: imgUrl, x: e.clientX, y: e.clientY }); }}
                                      onMouseMove={(e) => { if (canUse("details")) setHoverImage({ src: imgUrl, x: e.clientX, y: e.clientY }); }}
                                      onMouseLeave={() => setHoverImage(null)}
                                    >
                                      <img src={imgUrl} alt="" className="h-full w-full object-cover object-top" loading="lazy" />
                                    </div>
                                  ) : (
                                    <div className="flex h-12 w-10 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-dark-text3">
                                      <ShoppingBag size={14} />
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <span className="line-clamp-2">{value}</span>
                                    {isExpanded && styleNo && (
                                      <span className="mt-1.5 block text-xs font-semibold text-indigo-300">
                                        Style #: {styleNo}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                <span className="line-clamp-2">{value}</span>
                              )}
                            </td>
                          );
                        })}
                        <PC.Cells rowId={styleNo} styleNo={styleNo} />
                      </tr>
                    );
                  })}
                </tbody>
              </table></ColorableTable>
            </div>
          </section>
          </PC.Provider>
        </div>
      )}

      {tab === "overview" && overview && overview?.source !== "google_sheet" && (
        <>
          {/* Store cards */}
          <div className="grid grid-cols-4 gap-4 mb-5">
            {(["tdo", "wdo", "kos", "im"] as const).map((store) => {
              const s = overview.stores[store];
              if (!s) return null;
              return (
                <div
                  key={store}
                  className={`card border-t-[3px] ${STORE_COLORS[store]}`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <span
                      className={`text-sm font-bold ${STORE_TEXT[store]}`}
                    >
                      {s.label}
                    </span>
                    <span
                      className={`text-[9px] px-2 py-0.5 rounded-full font-bold ${STORE_BG[store]} ${STORE_TEXT[store]}`}
                    >
                      {s.total_products} listed
                    </span>
                  </div>

                  <div className="space-y-2">
                    <div className="flex justify-between text-xs">
                      <span className="text-dark-text3">Active</span>
                      <span className="text-emerald-400 font-semibold">
                        {s.active}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="text-dark-text3">Draft</span>
                      <span className="text-amber-400 font-semibold">
                        {s.draft}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="text-dark-text3">Missing</span>
                      <span className="text-red-400 font-semibold">
                        {s.missing}
                      </span>
                    </div>
                    <div className="border-t border-dark-border pt-2 flex justify-between text-xs">
                      <span className="text-dark-text3">Inventory</span>
                      <span className="font-bold">
                        {s.inventory.toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Summary cards */}
          <div className="grid grid-cols-6 gap-3 mb-5">
            <div className="card border-t-[3px] border-violet-500">
              <div className="flex items-center gap-1.5 mb-1">
                <Package size={12} className="text-violet-400" />
                <span className="text-[10px] text-dark-text3 font-medium">
                  Total Products
                </span>
              </div>
              <div className="text-lg font-bold">
                {overview.total_products.toLocaleString()}
              </div>
              <div className="text-[10px] text-dark-text3">in catalog</div>
            </div>

            <div className="card border-t-[3px] border-emerald-500">
              <div className="flex items-center gap-1.5 mb-1">
                <ShoppingCart size={12} className="text-emerald-400" />
                <span className="text-[10px] text-dark-text3 font-medium">
                  Total Inventory
                </span>
              </div>
              <div className="text-lg font-bold">
                {overview.total_inventory.toLocaleString()}
              </div>
              <div className="text-[10px] text-dark-text3">units across stores</div>
            </div>

            <div className="card border-t-[3px] border-sky-500">
              <div className="flex items-center gap-1.5 mb-1">
                <TrendingUp size={12} className="text-sky-400" />
                <span className="text-[10px] text-dark-text3 font-medium">
                  New Today
                </span>
              </div>
              <div className="text-lg font-bold">{overview.new_today}</div>
              <div className="text-[10px] text-dark-text3">listings added</div>
            </div>

            <div className="card border-t-[3px] border-amber-500">
              <div className="flex items-center gap-1.5 mb-1">
                <Calendar size={12} className="text-amber-400" />
                <span className="text-[10px] text-dark-text3 font-medium">
                  This Week
                </span>
              </div>
              <div className="text-lg font-bold">{overview.new_this_week}</div>
              <div className="text-[10px] text-dark-text3">new listings</div>
            </div>

            <div className="card border-t-[3px] border-rose-500">
              <div className="flex items-center gap-1.5 mb-1">
                <AlertCircle size={12} className="text-rose-400" />
                <span className="text-[10px] text-dark-text3 font-medium">
                  Zero Stock
                </span>
              </div>
              <div className="text-lg font-bold">{overview.zero_inventory}</div>
              <div className="text-[10px] text-dark-text3">products at 0 units</div>
            </div>

            <div className="card border-t-[3px] border-fuchsia-500">
              <div className="flex items-center gap-1.5 mb-1">
                <Users size={12} className="text-fuchsia-400" />
                <span className="text-[10px] text-dark-text3 font-medium">
                  Vendors
                </span>
              </div>
              <div className="text-lg font-bold">{overview.vendor_count}</div>
              <div className="text-[10px] text-dark-text3">
                avg {overview.avg_inventory} units/product
              </div>
            </div>
          </div>

          {/* Top vendors list */}
          <div className="card">
            <div className="flex items-center gap-2 mb-3">
              <Users size={14} className="text-indigo-400" />
              <h3 className="text-sm font-semibold">Top Vendors by Product Count</h3>
            </div>
            <div className="grid grid-cols-5 gap-3">
              {overview.top_vendors.map(
                (v: { vendor: string; count: number }, i: number) => (
                  <div
                    key={v.vendor}
                    className="bg-dark-bg3 rounded-lg p-3 border border-dark-border"
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-[10px] bg-indigo-500/20 text-indigo-400 rounded-full w-5 h-5 flex items-center justify-center font-bold">
                        {i + 1}
                      </span>
                      <span className="text-xs font-semibold truncate">
                        {v.vendor}
                      </span>
                    </div>
                    <div className="text-lg font-bold text-indigo-400">
                      {v.count}
                    </div>
                    <div className="text-[10px] text-dark-text3">products</div>
                  </div>
                )
              )}
            </div>
          </div>
        </>
      )}

      {/* ═══════ AI AUDIT TAB ═══════ */}
      {tab === "ai-audit" && (
        <ErrorBoundary>
          <ListingAuditPanel auth={auth} />
        </ErrorBoundary>
      )}


      {/* ═══════ COMPETITOR ANALYSIS TAB ═══════ */}
      {false && (
        <div className="grid grid-cols-2 gap-4" style={{ minHeight: "500px" }}>
          {/* Chat panel */}
          <div className="card flex flex-col" style={{ height: "600px" }}>
            <div className="flex items-center gap-2 mb-3 border-b border-dark-border pb-3">
              <MessageSquare size={14} className="text-indigo-400" />
              <h3 className="text-sm font-semibold">AI Assistant</h3>
              <span className="text-[10px] text-dark-text3">GPT-4o-mini</span>
            </div>

            {/* Vendor context selector */}
            <div className="flex items-center gap-2 mb-3">
              <span className="text-[10px] text-dark-text3">Vendor context:</span>
              <input
                value={chatVendor}
                onChange={(e) => setChatVendor(e.target.value)}
                placeholder="e.g. LaDivine, Jovani…"
                className="input-field text-[11px] w-40"
              />
              <button
                onClick={handleScrape}
                disabled={!chatVendor.trim() || scrapeLoading}
                className="btn-secondary text-[10px] flex items-center gap-1"
              >
                <Search size={10} />
                {scrapeLoading ? "Scraping…" : "Find Missing"}
              </button>
            </div>

            {/* Chat messages */}
            <div className="flex-1 overflow-y-auto space-y-3 mb-3 pr-1">
              {chatMessages.map((msg, i) => (
                <div
                  key={i}
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"
                    }`}
                >
                  <div
                    className={`max-w-[85%] rounded-xl px-3 py-2 text-xs leading-relaxed ${msg.role === "user"
                      ? "bg-indigo-500/20 text-indigo-100 border border-indigo-500/30"
                      : msg.role === "system"
                        ? "bg-dark-bg3 text-dark-text2 border border-dark-border"
                        : "bg-dark-bg3 text-dark-text border border-dark-border"
                      }`}
                  >
                    <div className="whitespace-pre-wrap">{msg.content}</div>
                    <div className="text-[9px] text-dark-text3 mt-1">
                      {msg.timestamp.toLocaleTimeString("en-US", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </div>
                  </div>
                </div>
              ))}
              {<PageLoadingBoundary loading={Boolean(chatLoading)} compact skeleton={<PageSkeleton name="Assistant response" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 3 }, (_, index) => <SkBlock key={index} width={index % 3 === 0 ? "65%" : "92%"} height={10} />)}</div></PageSkeleton>}>{null}</PageLoadingBoundary>}
              <div ref={chatEndRef} />
            </div>

            {/* Chat input */}
            <div className="flex items-center gap-2 border-t border-dark-border pt-3">
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleChatSend()}
                placeholder="Ask about competitors, missing styles…"
                className="input-field flex-1"
                disabled={chatLoading}
              />
              <button
                onClick={handleChatSend}
                disabled={!chatInput.trim() || chatLoading}
                className="btn-primary"
              >
                <Send size={12} />
              </button>
            </div>
          </div>

          {/* Missing styles results panel */}
          <div className="card flex flex-col" style={{ height: "600px" }}>
            <div className="flex items-center gap-2 mb-3 border-b border-dark-border pb-3">
              <Package size={14} className="text-amber-400" />
              <h3 className="text-sm font-semibold">Missing Styles</h3>
              {missingStyles.length > 0 && (
                <span className="text-[10px] bg-amber-500/15 text-amber-400 px-2 py-0.5 rounded-full font-bold">
                  {missingStyles.length} found
                </span>
              )}
            </div>

            {<PageLoadingBoundary loading={Boolean(scrapeLoading)} skeleton={<PageSkeleton name="Missing styles" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-2 p-1">{Array.from({ length: 4 }, (_, index) => <div key={index} className="flex items-start gap-3 rounded-lg border border-dark-border p-2.5"><SkBlock width={64} height={80} /><div className="flex-1 space-y-2"><SkBlock width="85%" height={12} /><SkBlock width={70} height={9} /><SkBlock width={120} height={9} /></div><SkBlock width={52} height={18} /></div>)}</div></PageSkeleton>}>{(scrapeLoading) ? null : (scrapeError && missingStyles.length === 0 ? (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <AlertCircle
                    size={20}
                    className="text-amber-400 mx-auto mb-2"
                  />
                  <p className="text-xs text-dark-text3">{scrapeError}</p>
                </div>
              </div>
            ) : missingStyles.length === 0 ? (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <Search
                    size={20}
                    className="text-dark-text3 mx-auto mb-2"
                  />
                  <p className="text-xs text-dark-text3 mb-1">
                    No results yet
                  </p>
                  <p className="text-[10px] text-dark-text3">
                    Enter a vendor name and click "Find Missing" to scan
                    competitor sites
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                {missingStyles.map((style, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-3 bg-dark-bg3 rounded-lg p-2.5 border border-dark-border hover:border-dark-border2 transition-colors"
                  >
                    {/* Product image */}
                    <div className="w-16 h-20 rounded-lg overflow-hidden bg-dark-bg2 border border-dark-border shrink-0">
                      {style.image ? (
                        <img
                          src={style.image}
                          alt={style.title}
                          className="w-full h-full object-cover"
                          loading="lazy"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = "none";
                          }}
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Package size={14} className="text-dark-text3" />
                        </div>
                      )}
                    </div>

                    {/* Product info */}
                    <div className="flex-1 min-w-0">
                      <h4 className="text-xs font-semibold text-dark-text truncate">
                        {style.title}
                      </h4>
                      {style.style_number && (
                        <span className="text-[10px] text-indigo-400 font-mono">
                          #{style.style_number}
                        </span>
                      )}
                      <a
                        href={style.link}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 text-[10px] text-sky-400 hover:text-sky-300 mt-1"
                      >
                        <ExternalLink size={9} />
                        View on competitor site
                      </a>
                    </div>

                    {/* Status badge */}
                    <span className="text-[9px] bg-red-500/15 text-red-400 px-2 py-0.5 rounded-full font-bold shrink-0">
                      Missing
                    </span>
                  </div>
                ))}
              </div>
            ))}</PageLoadingBoundary>}
          </div>
        </div>
      )}
      {/* ═══════ CONNECTIONS TAB ═══════ */}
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

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Shopify Admin API */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-violet-500/10 flex items-center justify-center">
                    <ShoppingBag size={15} className="text-violet-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Shopify Admin API</h4>
                    <p className="text-[9px] text-dark-text3">Multi-store commerce data</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Fetches products, variants, inventory levels, and pricing across all stores (TDO, WDO, KOS, IM) for the Listing Manager overview and vendor sync.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Overview", "Vendor Sync", "Sync Shopify"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">API version:</span>
                  <span className="text-dark-text2 font-semibold text-right">2024-04</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Stores:</span>
                  <span className="text-dark-text2 font-semibold text-right">TDO, WDO, KOS, IM</span>
                </div>
              </div>
            </div>

            {/* Google Sheets API */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-emerald-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Product data import</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Reads product spreadsheet data for listing sync, inventory reconciliation, and vendor catalog imports.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Overview sheet", "Product sync", "Inventory data", "Catalog import"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Overview Sheet:</span>
                  <a
                    href={overview?.source_url || "https://docs.google.com/spreadsheets/d/1hUwcTNMGtAcD1dydFPpq7U5agMCP3Xi0scD8b_s-udw/edit?gid=0#gid=0"}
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
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Scope:</span>
                  <span className="text-dark-text2 font-semibold text-right">Product catalog</span>
                </div>
              </div>
            </div>

            {/* Google Analytics 4 */}
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                    <BarChart2 size={15} className="text-emerald-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Analytics 4</h4>
                    <p className="text-[9px] text-dark-text3">Analytics Data API</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Provides traffic, sessions, product pageviews, and revenue data for catalog performance analysis.
              </p>
              <div className="mb-4">
                <div className="text-[10px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                <div className="flex flex-wrap gap-1.5">
                  {["Product analytics", "Catalog insights", "AI Audit scoring"].map(item => (
                    <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[10px] text-dark-text2">{item}</span>
                  ))}
                </div>
              </div>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Default property:</span>
                  <span className="text-dark-text2 font-semibold text-right">348087917</span>
                </div>
                <div className="flex justify-between items-center gap-3">
                  <span className="text-dark-text3">Metric windows:</span>
                  <span className="text-dark-text2 font-semibold text-right">7 / 14 / 30 / 60 / 90 days</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {hoverImage && tab === "overview" && canUse("details") && (
        <div
          className="pointer-events-none fixed z-[9999] overflow-hidden rounded-xl border-2 border-indigo-400 bg-dark-bg2 shadow-2xl shadow-black/70"
          style={{
            left: Math.min(hoverImage.x + 18, window.innerWidth - 250),
            top: Math.max(12, Math.min(hoverImage.y - 90, window.innerHeight - 290)),
            width: 220,
            height: 280,
          }}
        >
          <img src={hoverImage.src} alt="" className="h-full w-full object-cover object-top" />
        </div>
      )}
    </div>
    </PageLoadingBoundary>
  );
}
