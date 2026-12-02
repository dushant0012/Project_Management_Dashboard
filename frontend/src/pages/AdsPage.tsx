import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar } from "../components/custom-pages/Filters";
import AdsTable, { AdsTableToolbarTarget } from "../components/ads/AdsTable";
import ColorableTable from "../components/table/ColorableTable";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { marketingToolbarDates, useMarketingDateRange } from "../components/marketingFilters";
import { OrdersToolbar as MarketingToolbar, OrdersPageTitle as MarketingPageTitle } from "../components/orders/OrdersToolbar";
import { lazy, useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { 
  Calendar, RefreshCw, Shield, Search, ShoppingBag, 
  Layers, AlertCircle, Sparkles, Database, Globe, ExternalLink
} from "lucide-react";
import { adsApi, useLazyGetAdsOverviewQuery } from "../store/adsApi";
import { metaAdsApi, metaReportTag, useGetMetaOverviewQuery } from "../store/metaAdsApi";
import type { MetaAccount } from "../components/ads/meta/metaSource.ts";
import { previousPeriod } from "../components/ads/meta/metaKpis.ts";
import { daysAgoISO, todayISO, diffDays } from "../lib/dateRange";
import { useDispatch } from "react-redux";
import type { AppDispatch } from "../store";
import type { useAuth } from "../hooks/useAuth";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";

import { LazyPane } from "../lib/lazyPane";

const AdsAuditTab = lazy(() => import("../components/ads/audit/AdsAuditTab"));
const MetaOverviewTab = lazy(() => import("../components/ads/meta/MetaOverviewTab"));
const MetaCreateAdTab = lazy(() => import("../components/ads/meta/MetaCreateAdTab"));
const ConversionSheetTab = lazy(() => import("../components/ads/ConversionSheetTab"));
const ConversionsLiveTab = lazy(() => import("../components/ads/ConversionsLiveTab"));




interface Props {
  auth: ReturnType<typeof useAuth>;
}

const ADS_CONNECTIONS = [
  {
    name: "Google Analytics 4",
    type: "Analytics Data API",
    icon: Search,
    tone: "indigo",
    description: "Syncs paid search, social referral clicks, conversion funnel stage drop-offs, and UTM-driven campaign attribution metrics.",
    usedIn: ["Traffic Overview", "Campaign Breakdown", "Audit Report"],
    details: [
      { label: "Default Property ID", value: "348087917" },
      { label: "Metric windows", value: "7 / 14 / 30 / 60 / 90 days" },
    ],
  },
  {
    name: "Meta Ads (Facebook & Instagram)",
    type: "Marketing API",
    icon: Layers,
    tone: "emerald",
    description: "Fetches live ad spend, reach, impressions, frequency, and Facebook-side clicks & link clicks to align with site sessions.",
    usedIn: ["Paid Performance", "Ad Gallery", "ROI Audit"],
    details: [] as { label: string; value: string }[],
  },
  {
    name: "Shopify Storefront",
    type: "GraphQL Admin API",
    icon: ShoppingBag,
    tone: "rose",
    description: "Pulls order history, variant prices, and customer details. Used to calculate total order revenue against meta ad spend.",
    usedIn: ["Order Tracking", "ROI Metrics"],
    details: [
      { label: "Store", value: "thedressoutlet.myshopify.com" },
      { label: "Order source", value: "Shopify orders (connection health not checked here)" },
    ],
  },
  {
    name: "Redis Cache",
    type: "Performance Caching",
    icon: Database,
    tone: "indigo",
    description: "Caches parsed overview, breakdowns, and audit reports to guarantee fast dashboard load times.",
    usedIn: ["Overview", "Meta Trends", "Audit Caching"],
    details: [
      { label: "Overview TTL", value: "5 minutes (300s)" },
      { label: "Audit TTL", value: "15 minutes (900s)" },
    ],
  },
];

const PRESETS: { label: string; days: number }[] = [
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
  { label: "60d", days: 60 },
  { label: "90d", days: 90 },
];

function CsMatrix({ section, cols }: { section: string; cols: { header: string; source: string; note?: string; updatedAt: string }[] }) {
  return (
    <div className="overflow-x-auto">
      <ColorableTable id="AdsPage-1"><AdsTable key={section} tableId={"connection-sheet:" + section} headers={["Name", ...cols.map(column => column.header)]} className="w-full text-left text-xs">
        <thead>
          <tr className="border-b-2 border-dark-border bg-dark-bg2 text-[10px] font-semibold text-dark-text2">
            <th className="px-2 py-2.5 min-w-[120px] bg-dark-bg2">Name</th>
            {cols.map(c => (
              <th key={c.header} className="px-2 py-2.5 min-w-[130px] whitespace-nowrap">{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-dark-border/50 text-dark-text">
          <tr className="hover:bg-dark-bg3/50 transition-colors h-10">
            <td className="px-2 py-2 font-semibold text-dark-text bg-dark-bg2">Connection</td>
            {cols.map(c => (
              <td key={c.header} className="px-2 py-2">
                <div className="text-dark-text2">{c.source}</div>
                {c.note && <div className="text-[10px] text-dark-text3 mt-0.5">{c.note}</div>}
              </td>
            ))}
          </tr>
          <tr className="hover:bg-dark-bg3/50 transition-colors h-10">
            <td className="px-2 py-2 font-semibold text-dark-text bg-dark-bg2">Updated At</td>
            {cols.map(c => (
              <td key={c.header} className="px-2 py-2 text-dark-text2 tabular-nums">{c.updatedAt || "-"}</td>
            ))}
          </tr>
        </tbody>
      </AdsTable></ColorableTable>
    </div>
  );
}

export default function AdsPage({ auth }: Props) {
  const [tableToolbar, setTableToolbar] = useState<HTMLDivElement | null>(null);
  const dispatch = useDispatch<AppDispatch>();
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "ads");
  const tabOn = useCallback((key: string) => isDashboardTabOn(dashboards, "ads", key), [dashboards]);
  const canConversions = Boolean(dashboard?.enabled) && auth.canSubViewAdsConversions("ads") && tabOn("live_conversions");
  const canOrderTracking = Boolean(dashboard?.enabled) && auth.canSubViewAdsOrderTracking("ads") && tabOn("order_tracking");
  const canFeature = useCallback((name: string) => {
    if (!canUseDashboardFeature(dashboard, `can_feature_ads_${name}`, auth.user?.role, auth.sections?.ads, dashboards)) return false;
    if (name.startsWith("conversions_") && !canConversions) return false;
    if (name === "order_tracking_refresh" && !canOrderTracking) return false;
    const visited = new Set<string>();
    let key: string | null | undefined = `can_feature_ads_${name}`;
    while (key) {
      if (visited.has(key) || !tabOn(key.replace(/^can_feature_ads_/, ""))) return false;
      visited.add(key);
      const feature = dashboard?.features?.find(item => item.key === key);
      if (!feature) return false;
      key = feature.parent_key;
    }
    return true;
  }, [dashboard, dashboards, auth.user?.role, auth.sections?.ads, canConversions, canOrderTracking, tabOn]);
  const featureAccessRef = useRef(canFeature);
  featureAccessRef.current = canFeature;
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const { start, end, setStart, setEnd, setRange, grouped } = useMarketingDateRange("ads.start", "ads.end", daysAgoISO(29), todayISO());
  const location = useLocation();
  const navigate = useNavigate();
  const [requestedTab, setTab] = useState("campaigns");
  const [requestedConnectionSubTab, setConnectionSubTab] = useState<"meta" | "gallery" | "live-conversions" | "conversions">("meta");
  const connectionTabs = ([
    { key: "meta", label: "Meta Ads", feature: "cs_meta" },
    { key: "gallery", label: "Gallery", feature: "cs_gallery" },
    { key: "live-conversions", label: "Live Conversions", feature: "cs_live_conversions" },
    { key: "conversions", label: "Order Tracking", feature: "cs_order_tracking" },
  ] as const).filter(item => canFeature(item.feature));
  const connectionSubTab = connectionTabs.some(item => item.key === requestedConnectionSubTab) ? requestedConnectionSubTab : connectionTabs[0]?.key;
  useEffect(() => { if (connectionSubTab && connectionSubTab !== requestedConnectionSubTab) setConnectionSubTab(connectionSubTab); }, [connectionSubTab, requestedConnectionSubTab]);

  // These observe existing subscribers without starting extra reports.
  const comparisonRange = start && end ? previousPeriod(start, end) : { start: "", end: "" };
  const { fulfilledTimeStamp: metaOverviewFetchedAt, status: overviewStatus } = metaAdsApi.endpoints.getMetaOverview.useQueryState({ start, end });
  const { status: comparisonStatus } = metaAdsApi.endpoints.getMetaOverview.useQueryState(comparisonRange);
  const { fulfilledTimeStamp: metaGalleryFetchedAt, status: galleryStatus } = metaAdsApi.endpoints.getMetaGallery.useQueryState({ start, end });
  const { status: gallerySummaryStatus } = metaAdsApi.endpoints.getMetaGallery.useQueryState({ start, end, summary: true });
  const { status: placementsStatus } = metaAdsApi.endpoints.getMetaPlacements.useQueryState({ start, end });
  const { status: trendStatus } = metaAdsApi.endpoints.getMetaTrend.useQueryState({ start, end });
  const { status: breakdownsStatus } = metaAdsApi.endpoints.getMetaBreakdowns.useQueryState({ start, end });
  const metaReportsFetching = [overviewStatus, comparisonStatus, galleryStatus, gallerySummaryStatus, placementsStatus, trendStatus, breakdownsStatus].some(status => status === "pending");
  const { fulfilledTimeStamp: conversionsLiveFetchedAt } = adsApi.endpoints.getConversionsLive.useQueryState({ start, end });
  const { fulfilledTimeStamp: conversionOrdersFetchedAt } = adsApi.endpoints.getConversionOrders.useQueryState({ start, end });


  // -- RTK Query  replaces manual useRef Map cache ----------------------
  // Cache lives in Redux store (survives navigation/remount).
  // keepUnusedDataFor: 180s (set in adsApi.ts).
  // refetchOnFocus: true (silent background update when tab regains focus).
  const [refreshOverview, { isFetching }] = useLazyGetAdsOverviewQuery();
  const refreshRequestRef = useRef<ReturnType<typeof refreshOverview> | null>(null);
  const canRefresh = canFeature("refresh");
  useEffect(() => {
    if (!canRefresh) {
      refreshRequestRef.current?.unsubscribe();
      refreshRequestRef.current?.abort();
      refreshRequestRef.current = null;
    }
  }, [canRefresh]);
  useEffect(() => () => {
    refreshRequestRef.current?.unsubscribe();
    refreshRequestRef.current?.abort();
  }, []);

  function applyPreset(days: number) {
    setRange(daysAgoISO(days - 1), todayISO());
    // RTK Query auto-refetches when args (start/end) change
  }

  const currentSpan = diffDays(start, end);
  const activePreset = PRESETS.find(p => p.days === currentSpan && end === todayISO());
  
  const tabs = useMemo(() => {
    const list: string[] = [];
    // Campaigns, Ad sets and Ads are the Meta report. They belong in the sidebar, same as the other Marketing views.
    if (canFeature("meta")) {
      list.push("campaigns");
      if (canFeature("hierarchy")) list.push("adsets", "ads");
    }
    if (canConversions) list.push("live-conversions");
    if (canOrderTracking) list.push("conversions");
    if (canFeature("connection_sheet")) list.push("connection_sheet");
    if (canFeature("connection")) list.push("connection");
    return list;
  }, [canFeature, canConversions, canOrderTracking]);
  const normalizedTab = requestedTab === "meta" ? "campaigns" : requestedTab;
  const tab = tabs.includes(normalizedTab) ? normalizedTab : tabs[0];
  const metaView = tab === "campaigns" || tab === "adsets" || tab === "ads";
  const canRefreshCurrent = canRefresh && (tab !== "connection" || canFeature("meta"));
  const refreshingMeta = (metaView || tab === "connection") && canFeature("meta") && metaReportsFetching;
  const refreshing = isFetching || refreshingMeta;
  const { currentData: metaConnOv } = useGetMetaOverviewQuery({ start, end }, { skip: tab !== "connection" || !canFeature("meta") });
  const metaAccount = metaConnOv?.account as MetaAccount | undefined;
  const metaDetails = [
    { label: "Ad account", value: metaAccount ? (metaAccount.name ? `${metaAccount.name} (${metaAccount.id})` : metaAccount.id) : "—" },
    { label: "Account currency", value: metaAccount?.currency || "Unavailable" },
    { label: "Reporting timezone", value: metaAccount?.timezone || "Unavailable" },
    { label: "Report cache", value: "Reports may be cached up to 5 min" },
  ];

  useEffect(() => {
    if (tab && tab !== requestedTab) setTab(tab);
  }, [requestedTab, tab]);
  // Older links used ?tab=meta for the campaign report.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("tab") !== "meta") return;
    params.set("tab", "campaigns");
    navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
  }, [location.pathname, location.search, navigate]);



  const TAB_LABELS: Record<string, string> = {
    campaigns: "Campaigns",
    adsets: "Ad sets",
    ads: "Ads",
    gallery:   "Gallery",
    "create-ad": "Create Ad",
    "live-conversions": "Conversions",
    conversions: "Order Tracking",
    connection_sheet: "Connection Sheet",
    connection: "Connections",
    meta:      "Campaigns",
    issues:    "Issues",
  };
  const inPanel = useWorkspaceSubtabs(tabs.map(key => ({ key, label: TAB_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1) })), tab, key => setTab(key as never));

  return (
    <AdsTableToolbarTarget.Provider value={{ target: tableToolbar, canConfigure: canFeature("columns") }}>
    <div className="ads-page w-full min-w-0 max-w-none p-6">
      {/* Top bar */}
      <div className={grouped ? "contents" : "flex items-center justify-between mb-5"}>
        <MarketingPageTitle><div>
          <PanelTitle className="text-xl font-bold">Ads Department</PanelTitle>
          <p className="text-xs text-dark-text3 mt-0.5">
            Meta Ads (Facebook &amp; Instagram) performance, conversions and order tracking
          </p>
        </div></MarketingPageTitle>
        <MarketingToolbar><FilterToolbar
          columns={<div ref={setTableToolbar} className="flex flex-wrap items-center gap-2 empty:hidden" />}
          {...marketingToolbarDates(start, end, setRange)}
          refresh={{ refreshing, disabled: !canRefreshCurrent, title: "Reload reports; Meta reports may be cached on the server for up to 5 minutes.", onRefresh: () => {
            if (!mountedRef.current || !featureAccessRef.current("refresh")) return;
            if (metaView || tab === "connection") {
              if (!featureAccessRef.current("meta")) return;
              dispatch(metaAdsApi.util.invalidateTags([metaReportTag({ start, end }), metaReportTag(comparisonRange)]));
            } else {
              refreshRequestRef.current?.unsubscribe();
              refreshRequestRef.current = refreshOverview({ start, end });
            }
          } }}
        /></MarketingToolbar>
      </div>

      {!tab && <div className="p-8 text-center text-sm text-dark-text3">No Ads views are enabled for your account.</div>}
      {/* Tabs */}
      {!inPanel && <div className="flex gap-1 mb-5 border-b border-dark-border pb-0">
        {tabs.map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            disabled={t === "create-ad"}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors flex items-center gap-1.5 ${
              t === "create-ad"
                ? "opacity-30 cursor-not-allowed text-dark-text3"
                : tab === t
                ? "bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px"
                : "text-dark-text3 hover:text-dark-text2"
            }`}
          >
            {TAB_LABELS[t] || t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>}





      {/* -- Audit tab � independent loading via useGetAdsAuditQuery -- */}


      {tab === "audit" && (
        <LazyPane label="ads audit"><AdsAuditTab start={start} end={end} /></LazyPane>
      )}

      {tab === "live-conversions" && (
        <LazyPane label="live conversions"><ConversionsLiveTab start={start} end={end} canViewSummary={canFeature("conversions_summary")} canViewTable={canFeature("conversions_table")} canRefresh={canFeature("conversions_refresh")} /></LazyPane>
      )}



      {/* -- Meta Ads tab � independent loading via metaAdsApi ---- */}
      {metaView && (
        <div className="space-y-4">
          <LazyPane label="meta ads"><MetaOverviewTab level={tab as "campaigns" | "adsets" | "ads"} start={start} end={end} canUseFeature={canFeature} canEditRecords={auth.canEdit?.("ads") === true} /></LazyPane>
        </div>
      )}

      {/* -- Gallery Tab commented out per owner (paid ads now nested inside the Ads tab). Kept for quick restore:
      {tab === "gallery" && (
        <div className="space-y-4">
          <div>
            <h2 className="text-base font-bold text-dark-text">Paid Ads Gallery</h2>
            <p className="text-[11px] text-dark-text3 mt-0.5">
              Paid ad creatives with placement performance and engagement data
            </p>
          </div>
          <MetaGalleryTab start={start} end={end} embeddedPaidOnly />
        </div>
      )}
      -- end Gallery Tab -- */}

      {/* -- Connection tab � static UI, no API dependency --------- */}
      {tab === "create-ad" && (
        <div className="space-y-4">
          <div>
            <h2 className="text-base font-bold text-dark-text">Create Ad</h2>
            <p className="text-[11px] text-dark-text3 mt-0.5">
              Create a paused Meta ad inside an existing campaign ad set using local media and product links
            </p>
          </div>
          <LazyPane label="create ad"><MetaCreateAdTab /></LazyPane>
        </div>
      )}

      {tab === "conversions" && (
        <div className="space-y-4">
          <div>
            <h2 className="text-base font-bold text-dark-text">Order Tracking</h2>
          </div>
          <LazyPane label="order tracking"><ConversionSheetTab start={start} end={end} canRefresh={canFeature("order_tracking_refresh")} /></LazyPane>
        </div>
      )}

      {tab === "connection_sheet" && (() => {
        function formatDateTime(ts?: number | string | null): string {
          if (!ts) return "Loading...";
          try {
            const d = new Date(ts);
            if (isNaN(d.getTime())) return "Loading...";
            const day = String(d.getDate()).padStart(2, '0');
            const month = d.toLocaleString('default', { month: 'short' });
            const year = d.getFullYear();
            const time = d.toLocaleTimeString('default', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
            return `${month}-${day}-${year} ${time}`;
          } catch {
            return "Loading...";
          }
        }

        const metaOverviewUpdatedAt = formatDateTime(metaOverviewFetchedAt);
        const metaGalleryUpdatedAt = formatDateTime(metaGalleryFetchedAt);
        const conversionsLiveUpdatedAt = formatDateTime(conversionsLiveFetchedAt);
        const conversionsOrdersUpdatedAt = formatDateTime(conversionOrdersFetchedAt);

        const metaCols = [
          { header: "Campaign", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Type", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Spend", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Purchases", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Purchase Amt", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "ROAS", source: "Calculated (Meta Ads API)", note: "Purchase Amt / Spend", updatedAt: metaOverviewUpdatedAt },
          { header: "CPA", source: "Calculated (Meta Ads API)", note: "Spend / Purchases", updatedAt: metaOverviewUpdatedAt },
          { header: "CTR", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "CPC", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Impressions", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Budget", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Delivery", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Freq", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
          { header: "Audience", source: "Meta Ads API", updatedAt: metaOverviewUpdatedAt },
        ];

        const galleryCols = [
          { header: "Creative Preview", source: "Meta Ads API", updatedAt: metaGalleryUpdatedAt },
          { header: "Post ID", source: "Meta Ads API", updatedAt: metaGalleryUpdatedAt },
          { header: "Ad Name", source: "Meta Ads API", updatedAt: metaGalleryUpdatedAt },
          { header: "Spend", source: "Meta Ads API", updatedAt: metaGalleryUpdatedAt },
          { header: "ROAS", source: "Meta Ads API", note: "Purchase Amt / Spend", updatedAt: metaGalleryUpdatedAt },
          { header: "Clicks", source: "Meta Ads API", updatedAt: metaGalleryUpdatedAt },
          { header: "Impressions", source: "Meta Ads API", updatedAt: metaGalleryUpdatedAt },
          { header: "Engagement", source: "Meta Ads API", updatedAt: metaGalleryUpdatedAt },
        ];

        const liveConversionsCols = [
          { header: "Source System", source: "Meta Ads / Shopify / GA4", updatedAt: conversionsLiveUpdatedAt },
          { header: "Source", source: "Meta Ads / Shopify / GA4", updatedAt: conversionsLiveUpdatedAt },
          { header: "Campaign", source: "Meta Ads / Shopify / GA4", updatedAt: conversionsLiveUpdatedAt },
          { header: "Spend", source: "Meta Ads / Shopify / GA4", updatedAt: conversionsLiveUpdatedAt },
          { header: "Purchases", source: "Meta Ads / Shopify / GA4", updatedAt: conversionsLiveUpdatedAt },
          { header: "Orders", source: "Meta Ads / Shopify / GA4", updatedAt: conversionsLiveUpdatedAt },
          { header: "Purchase Value", source: "Meta Ads / Shopify / GA4", updatedAt: conversionsLiveUpdatedAt },
          { header: "ROAS", source: "Calculated (Meta Ads / Shopify / GA4)", note: "Purchase Value / Spend", updatedAt: conversionsLiveUpdatedAt },
          { header: "CPA", source: "Calculated (Meta Ads / Shopify / GA4)", note: "Spend / Purchases", updatedAt: conversionsLiveUpdatedAt },
        ];

        const conversionsCols = [
          { header: "Order", source: "Shopify (Shopify Admin API)", updatedAt: conversionsOrdersUpdatedAt },
          { header: "First Visit Page", source: "Shopify (Shopify Admin API)", updatedAt: conversionsOrdersUpdatedAt },
          { header: "Last Visit Page", source: "Shopify (Shopify Admin API)", updatedAt: conversionsOrdersUpdatedAt },
          { header: "Order Value", source: "Shopify (Shopify Admin API)", updatedAt: conversionsOrdersUpdatedAt },
          { header: "No. of Items", source: "Shopify (Shopify Admin API)", updatedAt: conversionsOrdersUpdatedAt },
          { header: "Conversion Window", source: "Shopify (Shopify Admin API)", updatedAt: conversionsOrdersUpdatedAt },
        ];

        return (
          <div className="space-y-4">
            {/* Sub-tab bar */}
            <div className="flex gap-1 border-b border-dark-border">
              {connectionTabs.map(t => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setConnectionSubTab(t.key)}
                  className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors border-t border-x border-transparent ${
                    connectionSubTab === t.key
                      ? "bg-dark-bg2 text-dark-text border-dark-border border-b-dark-bg2 -mb-px"
                      : "text-dark-text3 hover:text-dark-text2"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Sub-tab contents */}
            {!connectionSubTab && <p className="p-5 text-xs text-dark-text3">No connection-sheet views are enabled for your account.</p>}
            {connectionSubTab === "meta" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix section="meta" cols={metaCols} />
              </div>
            )}

            {connectionSubTab === "gallery" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix section="gallery" cols={galleryCols} />
              </div>
            )}

            {connectionSubTab === "live-conversions" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix section="live-conversions" cols={liveConversionsCols} />
              </div>
            )}

            {connectionSubTab === "conversions" && (
              <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5">
                <CsMatrix section="conversions" cols={conversionsCols} />
              </div>
            )}
          </div>
        );
      })()}

      {tab === "connection" && (
        <div className="space-y-4">
          <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
            <Shield size={16} className="text-indigo-400 mt-0.5 shrink-0" />
            <div>
              <h4 className="text-xs font-semibold text-indigo-400 font-sans tracking-wide">Data Sources</h4>
              <p className="text-[11px] text-dark-text3 mt-0.5">
                Sources used by Ads reports. This list documents the integrations; it does not verify their current connection health.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 mb-2">
            <Database size={14} className="text-dark-text3" />
            <span className="text-xs text-dark-text3">{ADS_CONNECTIONS.length} documented sources</span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {ADS_CONNECTIONS.map((conn) => {
              const c = conn.name.startsWith("Meta Ads") ? { ...conn, type: `Marketing API ${metaAccount?.api_version ?? "—"}`, details: metaDetails } : conn;
              const Icon = c.icon;
              return (
                <div key={c.name} className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
                  <div className="flex items-start gap-3 mb-4">
                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center border ${
                      c.tone === "emerald" 
                        ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/20" 
                        : c.tone === "amber"
                        ? "bg-amber-500/10 text-amber-300 border-amber-500/20"
                        : "bg-indigo-500/10 text-indigo-300 border-indigo-500/20"
                    }`}>
                      <Icon size={16} />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-dark-text">{c.name}</h4>
                      <p className="text-[11px] text-dark-text3">{c.type}</p>
                    </div>
                  </div>
                  <p className="text-xs text-dark-text3 mb-4 leading-relaxed">{c.description}</p>
                  <div className="mb-4">
                    <div className="text-[11px] text-dark-text3 uppercase tracking-wider mb-2">Used In</div>
                    <div className="flex flex-wrap gap-1.5">
                      {c.usedIn.map((item) => (
                        <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">{item}</span>
                      ))}
                    </div>
                  </div>
                  <div className="border-t border-dark-border/40 pt-3 space-y-2 text-xs">
                    {c.details.map((d: any) => (
                      <div key={d.label} className="flex justify-between items-center gap-3">
                        <span className="text-dark-text3">{d.label}:</span>
                        <span className="text-dark-text2 font-semibold text-right">{d.value ?? ""}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
    </AdsTableToolbarTarget.Provider>
  );
}

