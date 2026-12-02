import { PanelTitle } from "../components/products/PanelTitle";
import {
  FilterToolbar, AdjustableColumnsProvider, AdjustableCol, RefreshButton,
  PinnedColumnsDropdown, PinnedTableRow, type ColumnOverrides, ProductTablePagination,
} from "../components/custom-pages/Filters";


import { CustomDropdown } from "../components/ui/CustomDropdown";
import ColorableTable from "../components/table/ColorableTable";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { marketingToolbarDates, useMarketingDateRange } from "../components/marketingFilters";
import { OrdersToolbar as MarketingToolbar, OrdersPageTitle as MarketingPageTitle } from "../components/orders/OrdersToolbar";
import { TableLoadingBoundary } from "../components/ui/TableLoadingBoundary";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { SkCardGrid, SkChart, SkBlock, SkTable } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { useState, useEffect, useRef, useCallback } from "react";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";
import { api } from "../lib/api";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import type { ContentDashboardData } from "../types";
import { RefreshCw, Shield, FileText, Clock, AlertCircle, BarChart2, ExternalLink, Columns } from "lucide-react";
import {
  useGetContentDashboardQuery,
  useGetBlogInsightsQuery,
  useGetBlogSnapshotQuery,
} from "../store/contentApi";
import { StatRowSkeleton, ChartSkeleton, TableSkeleton, InlineLoader } from "../components/ui/Skeleton";
import { XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, AreaChart, Area } from "recharts";
import { Search, X, Settings, ChevronDown } from "lucide-react";
import BlogDrawer from "../components/BlogDrawer";

import ContentDailyQuota, { type DailyQuotaData } from "../components/ContentDailyQuota";
import BlogTopicsSection, { BLOG_TOPIC_PIN_TABLES, type BlogTopicPinTable } from "../components/BlogTopicsSection";
import { daysAgoISO, todayISO, diffDays } from "../lib/dateRange";


interface Props {
  auth: { canView: (s: string) => boolean; user?: { role: string } | null; sections?: SectionAccess | null };
}

type QuotaRange = "today" | "7d" | "selected";
const SECTION_COLORS = ["#6366f1", "#8b5cf6", "#22c55e", "#f59e0b", "#06b6d4", "#ec4899"];

const CONTENT_COLUMNS = [
  { key: "image",    label: "Image" },
  { key: "article",  label: "Article" },
  { key: "date",     label: "Date" },
  { key: "semrushVolume", label: "Volume" },
  { key: "semrushPosition", label: "Position" },
  { key: "views",    label: "Views" },
  { key: "impr",     label: "Impr/Clicks" },
  { key: "time",     label: "Time" },
  { key: "revenue",  label: "Revenue" },
  { key: "author",   label: "Author" },
  { key: "type",     label: "Type" },
  { key: "status",   label: "Status" },
] as const;
type ContentColumnKey = typeof CONTENT_COLUMNS[number]["key"];
const DEFAULT_CONTENT_COLUMNS: Record<ContentColumnKey, boolean> = {
  image: true, article: true, date: true, semrushVolume: true, semrushPosition: true, views: true, impr: true,
  time: true, revenue: true, author: true, type: true,
  status: true,
};
const CONTENT_COLUMN_SOURCE: Record<ContentColumnKey, string> = {
  image: "Google Sheets API - Content Data Sheet and Shopify Media CDN",
  article: "Google Sheets API - Content Data Sheet",
  date: "Google Sheets API - Content Data Sheet",
  semrushVolume: "SEMrush API - Keyword Volume Metrics",
  semrushPosition: "SEMrush API - Organic Position Metrics",
  views: "Google Analytics 4 Data API - Page Views",
  impr: "Google Search Console API - Impressions and Clicks",
  time: "Google Analytics 4 Data API - Average Engagement Time",
  revenue: "Shopify Admin API - Orders Revenue Attribution",
  author: "Google Sheets API - Content Data Sheet",
  type: "Google Sheets API - Content Data Sheet",
  status: "Google Sheets API - Content Data Sheet",
};

const CONTENT_COLUMN_SYNC_GROUP: Record<ContentColumnKey, "sheet" | "semrush" | "ga4" | "gsc" | "shopify"> = {
  image: "sheet",
  article: "sheet",
  date: "sheet",
  semrushVolume: "semrush",
  semrushPosition: "semrush",
  views: "ga4",
  impr: "gsc",
  time: "ga4",
  revenue: "shopify",
  author: "sheet",
  type: "sheet",
  status: "sheet",
};
function healthScoreLabel(score: number) {
  if (score >= 90) return "Strong";
  if (score >= 75) return "Good";
  if (score >= 60) return "Watch";
  return "Risk";
}

function healthScoreTone(score: number) {
  if (score >= 90) return { border: "border-emerald-500/30", bg: "bg-emerald-500/10", text: "text-emerald-300", bar: "bg-emerald-400" };
  if (score >= 75) return { border: "border-lime-500/30", bg: "bg-lime-500/10", text: "text-lime-300", bar: "bg-lime-400" };
  if (score >= 60) return { border: "border-amber-500/30", bg: "bg-amber-500/10", text: "text-amber-300", bar: "bg-amber-400" };
  return { border: "border-rose-500/30", bg: "bg-rose-500/10", text: "text-rose-300", bar: "bg-rose-400" };
}

function toTopicTitle(value: string): string {
  const cleaned = value
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned
    ? cleaned.replace(/\b\w/g, (c) => c.toUpperCase())
    : "Untitled";
}

function blogTitleFromUrl(url: string): string {
  const raw = (url || "").trim();
  if (!raw) return "Untitled";

  try {
    const parsed = new URL(raw, "https://www.thedressoutlet.com");
    const slug = parsed.pathname.split("/").filter(Boolean).pop() || raw;
    return toTopicTitle(decodeURIComponent(slug));
  } catch {
    const cleanPath = raw.split(/[?#]/)[0];
    const slug = cleanPath.split("/").filter(Boolean).pop() || cleanPath;
    return toTopicTitle(decodeURIComponent(slug));
  }
}

function contentTitleForRow(row: any): string {
  const title = String(row?.title || "").trim();
  const titleLooksNoisy =
    !title ||
    /^https?:\/\//i.test(title) ||
    title.includes("?") ||
    title.includes("&_uid=") ||
    title.includes("preview_theme_id");

  return titleLooksNoisy ? blogTitleFromUrl(row?.live_url || title || String(row?.id || "")) : title;
}

function fmtAvgTime(seconds: number | null | undefined): string {
  const s = Number(seconds);
  if (!s || s <= 0) return "-";
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return r === 0 ? `${m}m` : `${m}m ${r}s`;
}

function fmtRevenue(value: number | null | undefined): string {
  const n = Number(value || 0);
  if (!n) return "$0";
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}

function contentStatusBadge(status: string | null | undefined): string {
  const s = (status || "Pending").trim();
  if (s === "Posted") return "badge-ok";
  if (s === "Changed") return "badge-warn";
  return "badge-pend";
}

function shortContentType(type: string | null | undefined): string {
  const t = (type || "").trim();
  if (!t) return "Collection";
  return t.toLowerCase() === "blogs" ? "Blogs" : "Collection";
}

function blogHref(url: string): string {
  if (/^https?:\/\//i.test(url || "")) return url;
  return `https://www.thedressoutlet.com${url || ""}`;
}

function contentAdminHref(row: any): string {
  const raw = String(row?.live_url || "").trim();
  const explicitAdminHref = String(row?.admin_href || "").trim();
  if (explicitAdminHref) return explicitAdminHref;
  if (!raw) return "";
  const adminBase = "https://admin.shopify.com/store/thedressoutlet";
  try {
    const parsed = new URL(raw, "https://www.thedressoutlet.com");
    const parts = parsed.pathname.split("/").filter(Boolean);
    const handle = parts[parts.length - 1] || "";
    const query = encodeURIComponent(handle || contentTitleForRow(row));
    if (parts[0] === "products") return `${adminBase}/products?query=${query}`;
    if (parts[0] === "collections") return `${adminBase}/collections?query=${query}`;
    if (parts[0] === "blogs") return `${adminBase}/content/blog-posts?query=${encodeURIComponent(contentTitleForRow(row) || handle || raw)}`;
  } catch {
    // Fall through to a broad admin search when the URL is malformed.
  }
  return `${adminBase}/content?query=${encodeURIComponent(contentTitleForRow(row) || raw)}`;
}
function TopViewedBlogsSection({
  topBlogs,
  loading,
  rangeLabel,
}: {
  topBlogs: any[];
  loading: boolean;
  rangeLabel: string;
}) {
  return (
    <div className="card mt-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-xs font-semibold">Top 5 Most Viewed Blogs</h3>
          <p className="text-[10px] text-dark-text3">{rangeLabel} - same source as content table</p>
        </div>
        {topBlogs.length > 0 && (
          <div className="text-right">
            <div className="text-[9px] uppercase tracking-wider text-dark-text3">Combined</div>
            <div className="text-base font-bold text-dark-text">
              {topBlogs.reduce((sum, blog) => sum + Number(blog.total_views || 0), 0).toLocaleString()}
            </div>
          </div>
        )}
      </div>

      {<PageLoadingBoundary loading={Boolean(loading && topBlogs.length === 0)} compact skeleton={<PageSkeleton name="Content" variant="detail" className="!min-h-0 !h-auto"><div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-2.5">{[0, 1, 2, 3, 4].map(index => <div key={index} className="rounded-xl border border-dark-border/70 p-3 space-y-3"><div className="flex gap-2.5"><SkBlock width={40} height={40} /><div className="flex-1 space-y-2"><SkBlock height={12} /><SkBlock width="70%" height={12} /></div></div><SkBlock width="40%" height={20} /><SkBlock height={6} /></div>)}</div></PageSkeleton>}>{topBlogs.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-2.5">
          {topBlogs.slice(0, 5).map((blog, index) => {
            const color = SECTION_COLORS[index % SECTION_COLORS.length];
            const maxViews = Math.max(...topBlogs.map(item => Number(item.total_views || 0)), 1);
            const views = Number(blog.total_views || 0);
            const pct = Math.max(4, (views / maxViews) * 100);
            return (
              <a
                key={blog.url || index}
                href={blogHref(blog.url)}
                target="_blank"
                rel="noreferrer"
                className="group rounded-xl border border-dark-border/70 bg-dark-bg3/35 p-3 hover:border-indigo-500/35 hover:bg-dark-bg3/65 transition-all"
              >
                <div className="flex items-start gap-2.5">
                  <div
                    className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0 text-xs font-bold text-white shadow-lg"
                    style={{ background: `linear-gradient(135deg, ${color}, ${color}aa)`, boxShadow: `0 4px 12px ${color}35` }}
                  >
                    {index + 1}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold leading-4 text-dark-text group-hover:text-indigo-300 break-words line-clamp-3 min-h-[48px]">
                      {blogTitleFromUrl(blog.url)}
                    </div>
                    <div className="mt-1 text-[10px] text-dark-text3">
                      {(Number(blog.total_sessions || 0)).toLocaleString()} sessions
                    </div>
                  </div>
                  <ExternalLink size={13} className="mt-1 text-dark-text3 group-hover:text-indigo-300 shrink-0" />
                </div>
                <div className="mt-3 flex items-end justify-between gap-3">
                  <div>
                    <div className="text-xl font-bold tabular-nums leading-none" style={{ color }}>
                      {views.toLocaleString()}
                    </div>
                    <div className="mt-1 text-[9px] uppercase tracking-wider text-dark-text3">views</div>
                  </div>
                </div>
                <div className="mt-2 h-1.5 rounded-full bg-dark-bg overflow-hidden">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${pct}%`, background: `linear-gradient(90deg, ${color}88, ${color})` }}
                  />
                </div>
              </a>
            );
          })}
        </div>
      ) : (
        <div className="h-[140px] flex items-center justify-center text-dark-text3 text-xs">
          No blog data yet.
        </div>
      )}</PageLoadingBoundary>}
    </div>
  );
}

export default function ContentPage({ auth }: Props) {
  const [tab, setTab] = useState("overview");
  // Per-person keys (Settings → Access Control → Configure) and global tab switches (Settings → Menu).
  const { dashboards } = useDashboardMenu();
  const contentDashboard = dashboards.find(item => item.id === "content");
  const canUseContent = (name: string) =>
    canUseDashboardFeature(contentDashboard, `can_feature_content_${name}`, auth.user?.role, auth.sections?.content, dashboards);
  const [connectionSheetMode, setConnectionSheetMode] = useState<"all" | "issues">("all");
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [detectingAiHuman, setDetectingAiHuman] = useState(false);
  const [sheetSyncMsg, setSheetSyncMsg] = useState<string | null>(null);
  const [contentDataUpdatedAt, setContentDataUpdatedAt] = useState<Date | null>(null);
  const [sheetUpdatedAt, setSheetUpdatedAt] = useState<Date | null>(null);
  const { start: startDate, end: endDate, setRange, grouped } = useMarketingDateRange("content.startDate", "content.endDate", daysAgoISO(29), todayISO());
  const [refreshing, setRefreshing] = useState(false);
  const [reviewRefreshKey, setReviewRefreshKey] = useState(0);
  const [enlargedContentImage, setEnlargedContentImage] = useState<string | null>(null);

  // â”€â”€ RTK Query â€” each section loads independently â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Dashboard stats: no longer blocks the page
  const {
    currentData: dashData,
    isFetching: dashFetching,
    refetch: refetchDash,
  } = useGetContentDashboardQuery();

  // Blog analytics â€” GA4 calls, load after dashboard
  const {
    currentData: insightsData,
    isFetching: insightsFetching,
  } = useGetBlogInsightsQuery({ days: 30, top: 5 });

  const {
    currentData: snapshotData,
    isFetching: snapshotFetching,
  } = useGetBlogSnapshotQuery({ days: 30, top: 5 });

  // Derive values from RTK Query data (replaces useState for these)
  const data = dashData as ContentDashboardData | undefined;
  const insights: any = insightsData ?? null;
  const snapshot: any = snapshotData ?? null;
  const dashLoading = !dashData && dashFetching;

  // Content "All blogs" table state
  const [contentRows, setContentRows] = useState<any[]>([]);
  const [topBlogs, setTopBlogs] = useState<any[]>([]);
  const [topBlogsLoading, setTopBlogsLoading] = useState(false);
  const [contentLoading, setContentLoading] = useState(true);
  const [contentPage, setContentPage] = useState(1);
  const [contentTotal, setContentTotal] = useState(0);
  const [contentSearchInput, setContentSearchInput] = useUserPreferenceState("content.searchInput", "");
  const [contentSearch, setContentSearch] = useUserPreferenceState("content.search", "");
  const [contentType, setContentType] = useState("");
  const [contentStatus, setContentStatus] = useState("");
  const [contentDateSort, setContentDateSort] = useUserPreferenceState<"" | "desc" | "asc">("content.dateSort", "");
  const [contentPageviewsSort, setContentPageviewsSort] = useState<"" | "desc" | "asc">("");
  const [contentImprClicksSort, setContentImprClicksSort] = useState<"" | "desc" | "asc">("");
  const [contentAvgTimeSort, setContentAvgTimeSort] = useState<"" | "desc" | "asc">("");
  const [contentHealthScoreSort, setContentHealthScoreSort] = useState<"" | "desc" | "asc">("");
  const [contentRevenueSort, setContentRevenueSort] = useState<"" | "desc" | "asc">("");
  const [contentSemrushVolumeSort, setContentSemrushVolumeSort] = useState<"" | "desc" | "asc">("");
  const [contentSemrushPositionSort, setContentSemrushPositionSort] = useState<"" | "desc" | "asc">("");
  const contentRequestSeq = useRef(0);
  const [quotaEmployee, setQuotaEmployee] = useState("");
  const [quotaData, setQuotaData] = useState<DailyQuotaData | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaRange, setQuotaRange] = useState<QuotaRange>("today");
  const CONTENT_PAGE_SIZE = 50;
  const quotaEndDate = quotaRange === "selected" ? endDate : todayISO();
  const quotaStartDate =
    quotaRange === "today" ? quotaEndDate :
    quotaRange === "7d" ? daysAgoISO(6) :
    startDate;

  // Pageviews modal
  const [pvModalUrl, setPvModalUrl] = useState<string | null>(null);
  const [pvModalData, setPvModalData] = useState<{date:string;pageviews:number}[]>([]);
  const [pvLoading, setPvLoading] = useState(false);
  const [revenueModalUrl, setRevenueModalUrl] = useState<string | null>(null);
  const [revenueModalData, setRevenueModalData] = useState<any | null>(null);
  const [revenueLoading, setRevenueLoading] = useState(false);

  // Review modal
  const [reviewModalId, setReviewModalId] = useState<number | null>(null);
  const [reviewModalData, setReviewModalData] = useState<any | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [blogDrawerId, setBlogDrawerId] = useState<number | null>(null);
  const [blogDrawerUrl, setBlogDrawerUrl] = useState<string | undefined>(undefined);

  // Column visibility
  const [visibleCols, setVisibleCols] = useUserPreferenceState<Record<ContentColumnKey, boolean>>("content.visibleColumns", DEFAULT_CONTENT_COLUMNS);
  const [contentColumnOrder, setContentColumnOrder] = useUserPreferenceState<string[]>("content.columnOrder", CONTENT_COLUMNS.map(column => column.key));
  const [contentPins, setContentPins] = useUserPreferenceState<string[]>("content.pinnedColumns", ["article"]);
  const [blogTopicPins, setBlogTopicPins] = useUserPreferenceState<Partial<Record<BlogTopicPinTable, string[]>>>("content.blogTopicPins", {});
  const [activeBlogPinTable, setActiveBlogPinTable] = useState<BlogTopicPinTable>("webTopics");
  const [selectedPinTable, setSelectedPinTable] = useState("content");
  const selectedBlogPinTable = selectedPinTable === "content" ? null : activeBlogPinTable;
  const selectedTablePins = selectedBlogPinTable ? blogTopicPins[selectedBlogPinTable] || [] : contentPins;

  const [contentColumnAppearance, setContentColumnAppearance] = useUserPreferenceState<ColumnOverrides>("content.columnAppearance", {});
  const isColVisible = useCallback((key: ContentColumnKey) => visibleCols[key] !== false, [visibleCols]);
  const toggleCol = (key: ContentColumnKey) => {
    if (key === "image" || key === "article") return;
    setVisibleCols(previous => ({ ...previous, [key]: previous[key] === false }));
  };
  const contentVisibleKeys = CONTENT_COLUMNS.filter(column => isColVisible(column.key)).map(column => column.key);
  const orderedContentKeys = [...new Set([...contentColumnOrder, ...contentVisibleKeys])].filter(key => contentVisibleKeys.includes(key as ContentColumnKey));
  const contentTableOrder = [...contentPins.filter(key => orderedContentKeys.includes(key)).slice(0, 2), ...orderedContentKeys.filter(key => !contentPins.includes(key))];
  const visibleColCount = CONTENT_COLUMNS.filter(c => isColVisible(c.key)).length;

  useEffect(() => {
    if (["__content_removed", "reports", "pipeline", "analytics", "ai-insights"].includes(tab)) {
      setTab("overview");
    }
  }, [tab]);

  useEffect(() => {
    fetchContent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for review requests to open the blog drawer automatically.
  useEffect(() => {
    const handler = (e: any) => {
      const d = e?.detail;
      if (d?.id) {
        setBlogDrawerId(Number(d.id));
        setBlogDrawerUrl(d.url || undefined);
        // bump review refresh so UI sections reload if needed
        setReviewRefreshKey(k => k + 1);
      }
    };
    window.addEventListener("open-blog-drawer", handler as EventListener);
    return () => window.removeEventListener("open-blog-drawer", handler as EventListener);
  }, []);

  // Debounce content search
  useEffect(() => {
    const t = setTimeout(() => setContentSearch(contentSearchInput), 400);
    return () => clearTimeout(t);
  }, [contentSearchInput]);

  // Debounce date filter so rapid changes don't cause multiple fetches
  useEffect(() => {
    if (!data) return;
    const timer = setTimeout(() => {
      setContentPage(1);
      fetchContent(1);
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate]);

  // Immediate fetch for other filters (no debounce needed)
  useEffect(() => {
    if (!data) return;
    setContentPage(1);
    fetchContent(1);
    fetchTopBlogsFromContent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentSearch, contentType, contentStatus, contentDateSort, contentPageviewsSort, contentImprClicksSort, contentAvgTimeSort, contentHealthScoreSort, contentRevenueSort, contentSemrushVolumeSort, contentSemrushPositionSort, quotaEmployee]);

  useEffect(() => {
    fetchTopBlogsFromContent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate, quotaEmployee, contentSearch, contentStatus]);

  useEffect(() => {
    if (tab !== "overview") return;
    loadDailyQuota();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, startDate, endDate, quotaEmployee, quotaRange]);

  async function loadDailyQuota() {
    setQuotaLoading(true);
    try {
      const r = await api.getContentDailyQuota({
        date: quotaEndDate,
        date_from: quotaStartDate,
        date_to: quotaEndDate,
        employee: quotaEmployee || undefined,
      });
      setQuotaData(r);
      if (!quotaEmployee) {
        if (r.employee) setQuotaEmployee(r.employee);
        else if (r.employees?.[0]) setQuotaEmployee(r.employees[0]);
      }
    } catch (e) {
      console.error(e);
      setQuotaData(null);
    } finally {
      setQuotaLoading(false);
    }
  }

  async function refreshPage() {
    setRefreshing(true);
    try {
      refetchDash();
      setContentPage(1);
      await fetchContent(1);
      await loadDailyQuota();
      setReviewRefreshKey((k) => k + 1);
    } finally {
      setRefreshing(false);
    }
  }

  async function syncSheet() {
    setSyncingSheet(true);
    setSheetSyncMsg(null);
    try {
      const r = await api.syncContentFromSheet() as {
        imported: number; updated: number; auto_queued: number;
        skipped_docs: number; skipped_no_url: number; source_rows: number;
      };
      setSheetSyncMsg(
        `${r.imported} new, ${r.updated} updated, ${r.auto_queued} AI reviews queued`
      );
      // Invalidate dashboard cache so fresh data shows
      setSheetUpdatedAt(new Date());
      refetchDash();
      setContentPage(1);
      await fetchContent(1);
    } catch (e: any) {
      setSheetSyncMsg(e?.message || "Sheet sync failed");
    } finally {
      setSyncingSheet(false);
    }
  }

  async function detectAiHuman() {
    setDetectingAiHuman(true);
    setSheetSyncMsg(`AI/Human detection started for ${startDate} to ${endDate}. This can take a few minutes.`);
    try {
      await new Promise(requestAnimationFrame);
      const r = await api.backfillAiHumanDetection({
        date_from: startDate,
        date_to: endDate,
        overwrite: true,
      }) as any;
      if (r?.error) throw new Error(r.error);
      setSheetSyncMsg(
        `AI/Human ${startDate} to ${endDate}: ${r.detected} detected, ${r.unknown} unknown, ${r.failed} failed${r.total != null ? ` (${r.total} rows)` : ""}`
      );
      setContentPage(1);
      await fetchContent(1);
    } catch (e: any) {
      setSheetSyncMsg(e?.message || "AI/Human detection failed");
    } finally {
      setDetectingAiHuman(false);
    }
  }

  async function fetchContent(page = contentPage) {
    const requestId = ++contentRequestSeq.current;
    setContentLoading(true);
    try {
      const params: any = { page, per_page: CONTENT_PAGE_SIZE };
      if (startDate) params.date_from = startDate;
      if (endDate) params.date_to = endDate;
      if (quotaEmployee) params.employee = quotaEmployee;
      if (contentType) params.type = contentType;
      if (contentStatus) params.status = contentStatus;
      if (contentSearch) params.search = contentSearch;
      if (contentDateSort) params.date_sort = contentDateSort;
      if (contentPageviewsSort) params.pageviews_sort = contentPageviewsSort;
      if (contentImprClicksSort) params.impr_clicks_sort = contentImprClicksSort;
      if (contentAvgTimeSort) params.avg_time_sort = contentAvgTimeSort;
      if (contentHealthScoreSort) params.health_score_sort = contentHealthScoreSort;
      if (contentRevenueSort) params.revenue_sort = contentRevenueSort;
      if (contentSemrushVolumeSort) params.semrush_volume_sort = contentSemrushVolumeSort;
      if (contentSemrushPositionSort) params.semrush_position_sort = contentSemrushPositionSort;
      const needsMetricSort = Boolean(contentAvgTimeSort || contentRevenueSort);
      params.include_metrics = needsMetricSort;
      const r = await api.listContentData(params) as { data: any[]; total: number };
      if (requestId !== contentRequestSeq.current) return;
      setContentRows(r.data || []);
      setContentTotal(r.total || 0);
      setContentDataUpdatedAt(new Date());
      setContentLoading(false);

      if (!needsMetricSort) {
        const hydrated = await api.listContentData({ ...params, include_metrics: true }) as { data: any[]; total: number };
        if (requestId !== contentRequestSeq.current) return;
        setContentRows(hydrated.data || []);
        setContentTotal(hydrated.total || 0);
        setContentDataUpdatedAt(new Date());
      }
    } catch (e) {
      console.error(e);
    } finally {
      if (requestId === contentRequestSeq.current) setContentLoading(false);
    }
  }

  async function fetchTopBlogsFromContent() {
    setTopBlogsLoading(true);
    try {
      const params: any = {
        page: 1,
        per_page: 5,
        type: "Blogs",
        pageviews_sort: "desc",
      };
      if (startDate) params.date_from = startDate;
      if (endDate) params.date_to = endDate;
      if (quotaEmployee) params.employee = quotaEmployee;
      if (contentStatus) params.status = contentStatus;
      if (contentSearch) params.search = contentSearch;
      const r = await api.listContentData(params) as { data: any[]; total: number };
      setTopBlogs((r.data || []).map((row) => ({
        url: row.live_url,
        total_views: Number(row.pageviews_30d || 0),
        total_sessions: Number(row.clicks_30d || 0),
      })));
    } catch (e) {
      console.error(e);
      setTopBlogs([]);
    } finally {
      setTopBlogsLoading(false);
    }
  }

  async function openPvModal(url: string) {
    if (!canUseContent("pageviews")) return;
    if (!url) return;
    setPvModalUrl(url);
    setPvLoading(true);
    try {
      const span = diffDays(startDate, endDate);
      const r = await api.getUrlPageviews(url, endDate, span);
      setPvModalData(r.data || []);
    } catch (e) {
      console.error(e);
      setPvModalData([]);
    } finally {
      setPvLoading(false);
    }
  }

  async function openRevenueModal(row: any) {
    if (!canUseContent("revenue_orders")) return;
    const url = row?.live_url || "";
    if (!url || shortContentType(row?.type) !== "Blogs") return;
    setRevenueModalUrl(url);
    setRevenueLoading(true);
    setRevenueModalData(null);
    try {
      const r = await api.getContentBlogRevenueOrders({
        url,
        date_from: startDate,
        date_to: endDate,
        days: metricsSpan,
      });
      setRevenueModalData(r);
    } catch (e: any) {
      setRevenueModalData({ orders: [], total_revenue: 0, total_orders: 0, error: e?.message || "Failed to load orders" });
    } finally {
      setRevenueLoading(false);
    }
  }

  async function openReviewModal(contentId: number) {
    // Open the BlogDrawer and trigger an AI review, polling until complete.
    setBlogDrawerId(contentId);
    setBlogDrawerUrl(undefined);
    try {
      await api.triggerContentReview(contentId);
      const MAX_POLLS = 15;
      for (let i = 0; i < MAX_POLLS; i++) {
        await new Promise(r => setTimeout(r, 2000));
        try {
          const res = await api.getContentReview(contentId) as any;
          const st = res?.review?.status;
          if (st === 'completed' || st === 'failed') break;
        } catch {
          // ignore
        }
      }
      setReviewRefreshKey(k => k + 1);
    } catch (e: any) {
      alert(e?.message || 'Failed to trigger review');
    }
  }

  // No full-page blocking guard â€” page renders immediately
  // Each section shows skeleton while its own data loads
  const k = data?.kpis;
  const metricsSpan = diffDays(startDate, endDate);
  const metricsRangeLabel = `${metricsSpan}d - ${startDate} -> ${endDate}`;
  const formatUpdatedAt = (value: Date | null) => value
    ? value.toLocaleString("en-US", { month: "short", day: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "Not loaded yet";
  // Page tab ids → catalog tab keys (Menu switches and per-person keys use snake_case).
  const tabs = ["overview", "connectionSheet", "connection"].filter(key => {
    const name = key === "connectionSheet" ? "connection_sheet" : key;
    return key === "overview" || (canUseContent(name) && isDashboardTabOn(dashboards, "content", name));
  });
  const activeTab = tabs.includes(tab) ? tab : "overview";
  const inPanel = useWorkspaceSubtabs(tabs.map(key => ({ key, label: key === "connectionSheet" ? "Connection Sheet" : key.charAt(0).toUpperCase() + key.slice(1) })), activeTab, key => setTab(key as never));
  const tabLabel = (t: string) => t === "connectionSheet" ? "Connection Sheet" : t.charAt(0).toUpperCase() + t.slice(1);
  return (
    <AdjustableColumnsProvider scope="content" columns={CONTENT_COLUMNS.map(column => ({ ...column, width: column.key === "image" ? 64 : column.key === "article" ? 320 : column.key === "author" ? 160 : 140 }))} order={contentColumnOrder} onOrderChange={setContentColumnOrder} locked={contentPins}>
    <PC.Provider panelKey="content" resizable columnStyles={contentColumnAppearance} onColumnStyleChange={(key, patch) => setContentColumnAppearance(previous => ({ ...previous, [key]: { ...previous[key], ...patch } }))}>
    <PageLoadingBoundary skeletonKey="content" name="Content" loading={activeTab === "overview" && contentLoading && contentRows.length === 0} error={false} scope="page" tab={activeTab}>
    <div className="w-full min-w-0 p-4 lg:p-6">
      {/* Top bar */}
      <div className={grouped ? "contents" : "mb-5 flex flex-wrap items-center justify-between gap-3"}>
        <MarketingPageTitle><div>
          <PanelTitle className="text-xl font-bold">Content Operations</PanelTitle>
          <p className="text-xs text-dark-text3 mt-0.5">Overview of all content operations and performance</p>
        </div></MarketingPageTitle>
        <MarketingToolbar><FilterToolbar
          updatedAt={contentDataUpdatedAt}
          pinned={<PinnedColumnsDropdown
            tabLabel="Table"
            tabs={[{ value: "content", label: "Content" }, { value: "topics", label: BLOG_TOPIC_PIN_TABLES[activeBlogPinTable].label }]}
            selectedTab={selectedPinTable}
            onTabChange={setSelectedPinTable}
            columns={selectedBlogPinTable ? BLOG_TOPIC_PIN_TABLES[selectedBlogPinTable].columns : CONTENT_COLUMNS.filter(column => isColVisible(column.key))}
            pinned={selectedTablePins}
            onToggle={key => {
              const toggle = (previous: string[]) => previous.includes(key) ? previous.filter(item => item !== key) : previous.length < 2 ? [...previous, key] : previous;
              if (selectedBlogPinTable) setBlogTopicPins(previous => ({ ...previous, [selectedBlogPinTable]: toggle(previous[selectedBlogPinTable] || []) }));
              else setContentPins(toggle);
            }}
            onClear={() => { if (selectedBlogPinTable) setBlogTopicPins(previous => ({ ...previous, [selectedBlogPinTable]: [] })); else setContentPins([]); }}
          />}
          columns={<PC.MasterToolbar native={{
            columns: [...new Set([...contentColumnOrder, ...CONTENT_COLUMNS.map(column => column.key)])].map(key => CONTENT_COLUMNS.find(column => column.key === key)!).filter(Boolean).map(column => column.label),
            visibleColumns: CONTENT_COLUMNS.filter(column => isColVisible(column.key)).map(column => column.label),
            lockedColumns: ["Image", "Article"],
            onToggleColumn: label => { const column = CONTENT_COLUMNS.find(item => item.label === label); if (column) toggleCol(column.key); },
            onShowAll: () => setVisibleCols(DEFAULT_CONTENT_COLUMNS),
            onReset: () => { setVisibleCols(DEFAULT_CONTENT_COLUMNS); setContentColumnOrder(CONTENT_COLUMNS.map(column => column.key)); },
            onReorder: (source, target) => { const from = CONTENT_COLUMNS.find(column => column.label === source)?.key; const to = CONTENT_COLUMNS.find(column => column.label === target)?.key; if (!from || !to) return; const next = [...orderedContentKeys]; next.splice(next.indexOf(from), 1); next.splice(next.indexOf(to), 0, from); setContentColumnOrder(next); },
            columnOverrides: Object.fromEntries(CONTENT_COLUMNS.map(column => [column.label, contentColumnAppearance[column.key] || {}])),
            onUpdateOverride: (label, patch) => { const key = CONTENT_COLUMNS.find(column => column.label === label)?.key; if (key) setContentColumnAppearance(previous => ({ ...previous, [key]: { ...previous[key], ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) } })); },
          }} />}
          {...marketingToolbarDates(startDate, endDate, setRange)}
          actions={<><RefreshButton onRefresh={syncSheet} refreshing={syncingSheet} label="Sync Sheet" busyLabel="Syncing..." title="Pull content_data from Google Sheets (Work tab) and auto-queue AI reviews" />
            {sheetSyncMsg && <span className="max-w-[260px] truncate text-[10px] text-dark-text3" title={sheetSyncMsg}>{sheetSyncMsg}</span>}</>}
          csvExport={{ tableIds: [selectedBlogPinTable ? (activeBlogPinTable === "aiTopics" ? "BlogTopicsSection-1" : "BlogTopicsSection-2") : "ContentPage-2"], filename: `content-${selectedBlogPinTable || "articles"}.csv` }}
          refresh={{ onRefresh: refreshPage, refreshing }}
        /></MarketingToolbar>
      </div>

      {/* Tabs */}
      {!inPanel && <div className="flex gap-1 mb-5 border-b border-dark-border pb-0">
        {tabs.map(t => (
          <button key={t} onClick={() => setTab(t)}
            className={`px-4 py-2 text-xs font-medium rounded-t-lg transition-colors ${
              activeTab === t
                ? "bg-dark-bg2 text-dark-text border border-dark-border border-b-dark-bg2 -mb-px"
                : "text-dark-text3 hover:text-dark-text2"
            }`}
          >
            {tabLabel(t)}
          </button>
        ))}
      </div>}

      {activeTab === "connectionSheet" && (() => {
        const updatedAt = {
          sheet: formatUpdatedAt(sheetUpdatedAt || contentDataUpdatedAt),
          semrush: formatUpdatedAt(contentDataUpdatedAt),
          ga4: formatUpdatedAt(contentDataUpdatedAt),
          gsc: formatUpdatedAt(contentDataUpdatedAt),
          shopify: formatUpdatedAt(contentDataUpdatedAt),
        };
        const columns = CONTENT_COLUMNS.filter(col => connectionSheetMode === "all" || visibleCols[col.key] === false);
        return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
            <div>
              <h2 className="text-xs font-bold text-dark-text">Connection Sheet</h2>
              <p className="mt-0.5 text-[11px] text-dark-text3">Column source and latest update time for the content table.</p>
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
                title="Shows columns currently hidden from the Content table"
              >
                Issues
              </button>
            </div>
          </div>

          <div className="card overflow-hidden">
            <div className="overflow-auto">
              <ColorableTable id="ContentPage-1"><table className="w-full min-w-max table-fixed text-xs">
                <thead>
                  <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                    <th className="sticky left-0 z-20 w-[150px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left font-semibold">Row</th>
                    {columns.map(col => (
                      <th key={col.key} className="w-[240px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left font-semibold last:border-r-0">
                        <span className="block truncate" title={col.label}>{col.label}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-dark-border/50 h-10">
                    <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-2 py-2 font-bold text-indigo-200">Connection</td>
                    {columns.map(col => (
                      <td key={col.key} className="border-r border-dark-border/50 px-2 py-2 text-dark-text2 last:border-r-0">
                        <span className="inline-flex max-w-full items-center rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] font-semibold leading-4">
                          <span className="whitespace-normal break-words" title={CONTENT_COLUMN_SOURCE[col.key]}>{CONTENT_COLUMN_SOURCE[col.key]}</span>
                        </span>
                      </td>
                    ))}
                  </tr>
                  <tr className="h-10">
                    <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-2 py-2 font-bold text-emerald-200">Updated At</td>
                    {columns.map(col => (
                      <td key={col.key} className="border-r border-dark-border/50 px-2 py-2 text-dark-text2 last:border-r-0">
                        <span className="block whitespace-normal break-words" title={updatedAt[CONTENT_COLUMN_SYNC_GROUP[col.key]]}>{updatedAt[CONTENT_COLUMN_SYNC_GROUP[col.key]]}</span>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table></ColorableTable>
            </div>
            {columns.length === 0 && (
              <div className="border-t border-dark-border px-4 py-5 text-center text-xs text-dark-text3">
                No hidden columns right now.
              </div>
            )}
          </div>
        </div>
        );
      })()}
      {activeTab === "overview" && (
        <>
          {/* Inline refresh indicator when dashboard re-fetches in background */}
          {dashFetching && data && (
            <div className="mb-2"><InlineLoader label="Refreshing content data..." /></div>
          )}

          {/* Daily quota */}
          <div className="mb-5">
            <ContentDailyQuota
              data={quotaData}
              loading={quotaLoading}
              employee={quotaEmployee}
              onEmployeeChange={setQuotaEmployee}
              quotaDate={quotaEndDate}
              quotaStartDate={quotaStartDate}
              quotaRange={quotaRange}
              onQuotaRangeChange={setQuotaRange}
            />
          </div>

          {/* KPI Row */}
          <div className="hidden">
            {k ? [
              { label: "Content Health Score", value: k.health_score, suffix: " /100", color: "text-emerald-400", icon: Shield, bgIcon: "bg-emerald-500/10", delta: "+3 pts" },
              { label: "Articles Published", value: k.articles_published_week, color: "text-indigo-400", icon: FileText, bgIcon: "bg-indigo-500/10", delta: "+20%" },
              { label: "Articles in Progress", value: k.articles_in_progress, color: "text-violet-400", icon: Clock, bgIcon: "bg-violet-500/10", delta: "2 behind" },
              { label: "Articles in Review", value: k.articles_in_review, color: "text-amber-400", icon: FileText, bgIcon: "bg-amber-500/10", delta: "+2" },
              { label: "Missed Deadlines", value: k.missed_deadlines, color: "text-red-400", icon: AlertCircle, bgIcon: "bg-red-500/10", delta: "-1" },
              { label: "Avg. Content Score", value: k.avg_content_score.toFixed(0), suffix: " /100", color: "text-emerald-400", icon: BarChart2, bgIcon: "bg-emerald-500/10", delta: "-0.5" },
            ].map((kpi, i) => (
              <div key={i} className="card">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[10px] text-dark-text3 font-medium">{kpi.label}</span>
                  <div className={`w-6 h-6 ${kpi.bgIcon} rounded-md flex items-center justify-center`}>
                    <kpi.icon size={12} className={kpi.color} />
                  </div>
                </div>
                <div className={`text-xl font-bold ${kpi.color}`}>
                  {kpi.value}<span className="text-xs font-normal text-dark-text3">{kpi.suffix || ""}</span>
                </div>
                <div className="text-[10px] text-dark-text3 mt-1">
                  <span className={kpi.delta.startsWith("+") ? "text-emerald-400" : kpi.delta.startsWith("-") ? "text-red-400" : "text-amber-400"}>
                    {kpi.delta}
                  </span>{" "}vs last week
                </div>
              </div>
            )) : null}
          </div>

      {activeTab === "overview" && (
        <div className="min-w-0 mb-5">
          <div className="mb-3">
            <h2 className="text-xs font-semibold text-dark-text">Content</h2>
          </div>
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
              <input value={contentSearchInput} onChange={e => setContentSearchInput(e.target.value)}
                placeholder="Search title, url, employee..."
                className="input-field h-9 text-xs pl-7 w-52 max-w-full" />
              {contentSearchInput && contentSearchInput !== contentSearch && (
                <button onClick={() => { setContentSearchInput(""); setContentSearch(""); }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3">
                  <X size={12} />
                </button>
              )}
            </div>

            <CustomDropdown ariaLabel="Content type" value={contentType} onChange={value => setContentType(value)} options={[{ value: '', label: 'All Types' }, { value: 'Blogs', label: 'Blogs' }, { value: 'Collection', label: 'Collection' }]} className="min-w-[140px] [&_[role=button]]:h-9" portal matchTriggerWidth />

            <CustomDropdown ariaLabel="Content status" value={contentStatus} onChange={value => setContentStatus(value)} options={[{ value: '', label: 'All Statuses' }, { value: 'Changed', label: 'Changed' }, { value: 'Posted', label: 'Posted' }]} className="min-w-[140px] [&_[role=button]]:h-9" portal matchTriggerWidth />

            <CustomDropdown ariaLabel="Sort by views" value={contentPageviewsSort} onChange={value => {
              setContentPageviewsSort(value as "" | "desc" | "asc");
              setContentDateSort("");
              setContentImprClicksSort("");
              setContentAvgTimeSort("");
              setContentHealthScoreSort("");
              setContentRevenueSort("");
            }} options={[{ value: '', label: 'Views: Default' }, { value: 'desc', label: 'Views: High to Low' }, { value: 'asc', label: 'Views: Low to High' }]} className="min-w-[140px] [&_[role=button]]:h-9" portal matchTriggerWidth />

            <span className="text-[10px] text-dark-text3 ml-2">{contentTotal.toLocaleString()} rows</span>
            <span className="text-[10px] text-dark-text3" title="Views & avg time use this range">Metrics: {metricsRangeLabel}</span>
            {sheetSyncMsg && (
              <span className={`text-[10px] ${detectingAiHuman ? "text-amber-300" : "text-dark-text3"} max-w-[360px] truncate`} title={sheetSyncMsg}>
                {sheetSyncMsg}
              </span>
            )}
          </div>

          <div className="card overflow-hidden p-0 min-w-0 flex flex-col max-h-[calc(100vh-230px)]">
            <div className="min-w-0 flex-1 overflow-auto [container-type:inline-size]">
              <ColorableTable id="ContentPage-2"><table data-fixed-columns className="w-max min-w-full text-xs table-fixed border-separate border-spacing-0">
                <colgroup>
                  {contentTableOrder.map(key => <AdjustableCol key={key} columnKey={key} defaultWidth={key === "image" ? 64 : key === "article" ? 320 : key === "author" ? 160 : 140} />)}
                  <PC.Cols />
                </colgroup>
                <thead className="sticky top-0 z-[60] bg-dark-bg2">
                  <PinnedTableRow columnKeys={contentVisibleKeys} order={contentColumnOrder} pinned={contentPins} appearance={contentColumnAppearance} className="text-[11px] [&>th]:!text-[11px] [&>th_*]:!text-[11px] [&>th]:bg-dark-bg2 [&>th]:py-2.5 [&>th]:align-middle [&>th]:text-center [&>th]:border-b-2 [&>th]:border-b-dark-border">
                    {isColVisible("image") && <th className="py-2.5 px-3 font-medium">Image</th>}
                    {isColVisible("article") && <th className="py-2.5 px-3 text-left font-semibold">Article</th>}
                    {isColVisible("date") && (
                    <th className="py-2.5 px-2 text-left">
                      <button
                        onClick={() => {
                          setContentDateSort(s => s === "desc" ? "asc" : "desc");
                          setContentPageviewsSort("");
                          setContentImprClicksSort("");
                          setContentAvgTimeSort("");
                          setContentHealthScoreSort("");
                          setContentRevenueSort("");
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2 font-semibold transition-colors"
                        title="Sort by date"
                      >
                        Date{contentDateSort === "desc" ? " v" : contentDateSort === "asc" ? " ^" : ""}
                      </button>
                    </th>)}
                    {isColVisible("semrushVolume") && (
                    <th className="py-2.5 px-2 text-right">
                      <button
                        onClick={() => {
                          setContentSemrushVolumeSort(s => s === "desc" ? "asc" : "desc");
                          setContentDateSort("");
                          setContentPageviewsSort("");
                          setContentImprClicksSort("");
                          setContentAvgTimeSort("");
                          setContentHealthScoreSort("");
                          setContentRevenueSort("");
                          setContentSemrushPositionSort("");
                        }}
                        className="ml-auto inline-flex items-center justify-end gap-1 rounded px-1.5 py-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2 font-semibold transition-colors"
                        title="Sort by Semrush volume"
                      >
                        Volume{contentSemrushVolumeSort === "desc" ? " v" : contentSemrushVolumeSort === "asc" ? " ^" : ""}
                      </button>
                    </th>)}
                    {isColVisible("semrushPosition") && (
                    <th className="py-2.5 px-2 text-right">
                      <button
                        onClick={() => {
                          setContentSemrushPositionSort(s => s === "asc" ? "desc" : "asc");
                          setContentDateSort("");
                          setContentPageviewsSort("");
                          setContentImprClicksSort("");
                          setContentAvgTimeSort("");
                          setContentHealthScoreSort("");
                          setContentRevenueSort("");
                          setContentSemrushVolumeSort("");
                        }}
                        className="ml-auto inline-flex items-center justify-end gap-1 rounded px-1.5 py-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2 font-semibold transition-colors"
                        title="Sort by Semrush position"
                      >
                        Position{contentSemrushPositionSort === "desc" ? " v" : contentSemrushPositionSort === "asc" ? " ^" : ""}
                      </button>
                    </th>)}
                    {isColVisible("views") && (
                    <th className="py-2.5 px-2 text-right">
                      <button
                        onClick={() => {
                          setContentPageviewsSort(s => s === "desc" ? "asc" : "desc");
                          setContentDateSort("");
                          setContentImprClicksSort("");
                          setContentAvgTimeSort("");
                          setContentHealthScoreSort("");
                          setContentRevenueSort("");
                        }}
                        className="ml-auto inline-flex items-center justify-end gap-1 rounded px-1.5 py-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2 font-semibold transition-colors"
                        title={`Sort by pageviews (${metricsSpan}d)`}
                      >
                        Views{contentPageviewsSort === "desc" ? " v" : contentPageviewsSort === "asc" ? " ^" : ""}
                      </button>
                    </th>)}
                    {isColVisible("impr") && (
                    <th className="py-2.5 px-2 text-right">
                      <button
                        onClick={() => {
                          setContentImprClicksSort(s => s === "desc" ? "asc" : "desc");
                          setContentDateSort("");
                          setContentPageviewsSort("");
                          setContentAvgTimeSort("");
                          setContentHealthScoreSort("");
                          setContentRevenueSort("");
                        }}
                        className="ml-auto inline-flex items-center justify-end gap-1 rounded px-1.5 py-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2 font-semibold transition-colors"
                        title={`Impressions / clicks (${metricsSpan}d)`}
                      >
                        Impr / Clicks{contentImprClicksSort === "desc" ? " v" : contentImprClicksSort === "asc" ? " ^" : ""}
                      </button>
                    </th>)}
                    {isColVisible("time") && (
                    <th className="py-2.5 px-2 text-right">
                      <button
                        onClick={() => {
                          setContentAvgTimeSort(s => s === "desc" ? "asc" : "desc");
                          setContentDateSort("");
                          setContentPageviewsSort("");
                          setContentImprClicksSort("");
                          setContentHealthScoreSort("");
                          setContentRevenueSort("");
                        }}
                        className="ml-auto inline-flex items-center justify-end gap-1 rounded px-1.5 py-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2 font-semibold transition-colors"
                        title={`Avg engagement (${metricsSpan}d, blogs)`}
                      >
                        Time{contentAvgTimeSort === "desc" ? " v" : contentAvgTimeSort === "asc" ? " ^" : ""}
                      </button>
                    </th>)}
                    {isColVisible("revenue") && (
                    <th className="py-2.5 px-2 text-right">
                      <button
                        onClick={() => {
                          setContentRevenueSort(s => s === "desc" ? "asc" : "desc");
                          setContentDateSort("");
                          setContentPageviewsSort("");
                          setContentImprClicksSort("");
                          setContentAvgTimeSort("");
                          setContentHealthScoreSort("");
                        }}
                        className="ml-auto inline-flex items-center justify-end gap-1 rounded px-1.5 py-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2 font-semibold transition-colors"
                        title={`Attributed revenue (${metricsSpan}d)`}
                      >
                        Revenue{contentRevenueSort === "desc" ? " v" : contentRevenueSort === "asc" ? " ^" : ""}
                      </button>
                    </th>)}
                    {isColVisible("author") && <th className="py-2.5 px-2 text-left font-semibold">Author</th>}
                    {isColVisible("type") && <th className="py-2.5 px-2 text-left font-semibold">Type</th>}
                    {isColVisible("status") && <th className="py-2.5 px-2 text-center font-semibold">Status</th>}
                    <PC.Headers />
                  </PinnedTableRow>
                </thead>
                <tbody className="divide-y divide-dark-border/50">
                  {<TableLoadingBoundary loading={Boolean(contentLoading && contentRows.length === 0)} colSpan={visibleColCount} skeleton={<PageSkeleton name="Content" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-2 px-4">
                        {Array.from({ length: 8 }).map((_, i) => (
                          <div key={i} className="flex gap-3 items-center">
                            <div className="w-8 h-10 rounded-md bg-dark-bg3/60  shrink-0" />
                            <div className="flex-1 space-y-1.5">
                              <div className="h-3 bg-dark-bg3/60  rounded w-3/4" />
                              <div className="h-2.5 bg-dark-bg3/40  rounded w-1/2" />
                            </div>
                          </div>
                        ))}
                      </div></PageSkeleton>}>{contentRows.length === 0 ? (
                    <tr><td colSpan={visibleColCount} className="p-0"><div className="sticky left-0 w-[100cqw] text-center py-12 text-dark-text3">No content rows</div></td><PC.Spacer /></tr>
                  ) : (
                    contentRows.map((r: any) => {
                      const titleText = contentTitleForRow(r);
                      const statusLabel = (r.status || "Pending").trim();
                      const typeLabel = shortContentType(r.type);
                      const adminHref = contentAdminHref(r);
                      return (
                      <PinnedTableRow key={r.id} columnKeys={contentVisibleKeys} order={contentColumnOrder} pinned={contentPins} appearance={contentColumnAppearance} className="group h-[52px] hover:bg-dark-bg3/50 transition-colors [&>td]:align-middle [&>td]:text-center [&>td]:border-b [&>td]:border-b-dark-border/50 [&>td]:py-1.5">
                        {isColVisible("image") && (
                        <td className="py-2 px-2 align-middle">
                          <div
                            className="w-8 h-10 rounded-md overflow-hidden bg-dark-bg3 border border-dark-border/80 shrink-0 mx-auto shadow-sm shadow-black/20 group-hover:border-indigo-400/40 transition-colors cursor-zoom-in"
                            onClick={() => r.image_url && canUseContent("image") && setEnlargedContentImage(r.image_url)}
                            title={r.image_url ? "Click to enlarge" : ""}
                          >
                            {r.image_url ? (
                              <img
                                src={r.image_url}
                                alt=""
                                className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                                loading="lazy"
                                onError={(e) => { e.currentTarget.style.display = "none"; }}
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center">
                                <FileText size={12} className="text-dark-text3" />
                              </div>
                            )}
                          </div>
                        </td>)}
                        {isColVisible("article") && (
                        <td className="py-2 px-2 min-w-0 align-middle">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              onClick={() => { setBlogDrawerId(r.id); setBlogDrawerUrl(r.live_url); }}
                              className="min-w-0 flex-1 text-indigo-300 hover:text-indigo-200 font-semibold truncate block text-left text-[12px] leading-5"
                              title={titleText}
                            >
                              {titleText}
                            </button>
                            {adminHref && (
                              <a
                                href={adminHref}
                                target="_blank"
                                rel="noreferrer"
                                onClick={e => e.stopPropagation()}
                                className="shrink-0 rounded p-1 text-dark-text3 transition-colors hover:bg-indigo-500/10 hover:text-indigo-300"
                                title="Open in Shopify admin"
                              >
                                <ExternalLink size={12} />
                              </a>
                            )}
                          </div>
                        </td>)}
                        {isColVisible("date") && (
                        <td className="py-2 px-2 text-dark-text3 text-[11px] align-middle">
                          {r.date || "-"}
                        </td>)}
                        {isColVisible("semrushVolume") && (
                        <td className="py-2 px-2 text-right text-cyan-300 tabular-nums font-semibold text-[11px] align-middle">
                          {Number(r.semrush_volume || 0).toLocaleString()}
                        </td>)}
                        {isColVisible("semrushPosition") && (
                        <td className="py-2 px-2 text-right text-indigo-300 tabular-nums font-semibold text-[11px] align-middle">
                          {Number(r.semrush_position || 0) > 0 ? `#${Number(r.semrush_position || 0).toLocaleString()}` : "-"}
                        </td>)}
                        {isColVisible("views") && (
                        <td className="py-2 px-2 text-right align-middle">
                          <button
                            onClick={() => openPvModal(r.live_url)}
                            className="inline-flex justify-end rounded px-1.5 py-1 text-indigo-300 hover:bg-indigo-500/10 hover:text-indigo-200 text-[11px] tabular-nums font-semibold transition-colors"
                            title={`Day-wise pageviews (${metricsSpan}d)`}
                          >
                            {Number(r.pageviews_30d || 0).toLocaleString()}
                          </button>
                        </td>)}
                        {isColVisible("impr") && (
                        <td className="py-2 px-2 text-right tabular-nums align-middle" title="Impressions / clicks">
                          <div className="text-[11px] font-semibold text-sky-300">{Number(r.impressions_30d || 0).toLocaleString()}</div>
                          <div className="text-[10px] text-dark-text3">{Number(r.clicks_30d || 0).toLocaleString()} clicks</div>
                        </td>)}
                        {isColVisible("time") && (
                        <td className="py-2 px-2 text-right text-violet-300 tabular-nums font-medium text-[11px] align-middle" title={`Avg engagement (${metricsSpan}d, blogs)`}>
                          {fmtAvgTime(r.avg_time_seconds)}
                        </td>)}
                        {isColVisible("revenue") && (
                        <td className="py-2 px-2 text-right text-emerald-300 tabular-nums font-semibold text-[11px] align-middle" title={`${Number(r.orders_30d || 0).toLocaleString()} orders - ${Number(r.items_30d || 0).toLocaleString()} items`}>
                          {typeLabel === "Blogs" ? (
                            <button onClick={() => openRevenueModal(r)} className="rounded px-1.5 py-1 hover:bg-emerald-500/10 hover:text-emerald-200 transition-colors">
                              {fmtRevenue(r.revenue_30d)}
                            </button>
                          ) : (
                            fmtRevenue(r.revenue_30d)
                          )}
                        </td>)}
                        {isColVisible("author") && (
                        <td className="py-2 px-2 text-dark-text2 truncate text-[11px] align-middle" title={r.employee || ""}>
                          {r.employee || "-"}
                        </td>)}
                        {isColVisible("type") && (
                        <td className="py-2 px-2 text-dark-text3 align-middle" title={r.type || ""}>
                          <span className="inline-flex max-w-full items-center rounded-md border border-dark-border/80 bg-dark-bg3/60 px-2 py-1 text-[10px] font-medium text-dark-text2">
                            <span className="truncate">{typeLabel}</span>
                          </span>
                        </td>)}
                        {isColVisible("status") && (
                        <td className="py-2 px-2 text-center align-middle">
                          <span
                            className={`inline-flex max-w-full justify-center truncate text-[10px] font-bold px-2.5 py-1 rounded-md ${contentStatusBadge(statusLabel)}`}
                            title={statusLabel}
                          >
                            {statusLabel}
                          </span>
                        </td>)}
                        <PC.Cells rowId={r.id} />
                      </PinnedTableRow>
                    );
                    })
                  )}</TableLoadingBoundary>}
                </tbody>
              </table></ColorableTable>
            </div>

            <ProductTablePagination
              page={contentPage}
              totalPages={Math.max(1, Math.ceil(contentTotal / CONTENT_PAGE_SIZE))}
              pageSize={CONTENT_PAGE_SIZE}
              totalCount={contentTotal}
              noun="articles"
              onPageChange={next => { setContentPage(next); void fetchContent(next); }}
            />
          </div>

          <div className="mt-5">
            <BlogTopicsSection pinnedByTable={blogTopicPins} onPinTableChange={setActiveBlogPinTable} />
          </div>

          {/* Pageviews modal */}
          {pvModalUrl && (
            <>
              <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setPvModalUrl(null)} />
              <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setPvModalUrl(null)}>
                <div className="bg-dark-bg2 border border-dark-border rounded-2xl shadow-2xl w-full max-w-xl p-5" onClick={e => e.stopPropagation()}>
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] text-dark-text3 uppercase tracking-wider">Pageviews ({metricsSpan}d)</div>
                      <div className="text-xs font-bold leading-snug break-all">{pvModalUrl}</div>
                    </div>
                    <button onClick={() => setPvModalUrl(null)} className="text-dark-text3 hover:text-dark-text shrink-0"><X size={16} /></button>
                  </div>
                  {<PageLoadingBoundary loading={Boolean(pvLoading)} compact skeleton={<PageSkeleton name="Page views" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-4"><SkCardGrid count={3} columns={3} cardHeight={70} /><SkChart height={200} /><SkTable rows={5} rowHeight={32} columns={[{ key: "date", label: "Date", kind: "text", width: "50%" }, { key: "pageviews", label: "Pageviews", kind: "number", width: "50%" }]} /></div></PageSkeleton>}>{(pvLoading) ? null : (pvModalData.length > 0 ? (() => {
                    const total = pvModalData.reduce((sum, row) => sum + Number(row.pageviews || 0), 0);
                    const high = pvModalData.reduce((best, row) => Number(row.pageviews || 0) > Number(best.pageviews || 0) ? row : best, pvModalData[0]);
                    const low = pvModalData.reduce((best, row) => Number(row.pageviews || 0) < Number(best.pageviews || 0) ? row : best, pvModalData[0]);
                    return (
                      <div className="space-y-4">
                        <div className="grid grid-cols-3 gap-2">
                          <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
                            <div className="text-[9px] text-dark-text3 uppercase tracking-wider">Total</div>
                            <div className="text-xl font-bold tabular-nums">{total.toLocaleString()}</div>
                          </div>
                          <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
                            <div className="text-[9px] text-dark-text3 uppercase tracking-wider">High</div>
                            <div className="text-xs font-bold tabular-nums">{Number(high.pageviews || 0).toLocaleString()}</div>
                            <div className="text-[10px] text-dark-text3">{high.date}</div>
                          </div>
                          <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
                            <div className="text-[9px] text-dark-text3 uppercase tracking-wider">Low</div>
                            <div className="text-xs font-bold tabular-nums">{Number(low.pageviews || 0).toLocaleString()}</div>
                            <div className="text-[10px] text-dark-text3">{low.date}</div>
                          </div>
                        </div>

                        <ResponsiveContainer width="100%" height={200}>
                          <AreaChart data={pvModalData}>
                            <defs>
                              <linearGradient id="pvModalGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} />
                                <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
                              </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                            <XAxis dataKey="date" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                            <YAxis tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} />
                            <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 11 }} />
                            <Area type="monotone" dataKey="pageviews" stroke="#6366f1" fill="url(#pvModalGrad)" strokeWidth={2} />
                          </AreaChart>
                        </ResponsiveContainer>

                        <div className="max-h-[220px] overflow-y-auto border border-dark-border rounded-lg">
                          <ColorableTable id="ContentPage-3"><table className="w-full text-xs">
                            <thead className="sticky top-0 bg-dark-bg2 text-dark-text3">
                              <tr>
                                <th className="text-left px-2 py-2.5 font-semibold">Date</th>
                                <th className="text-right px-2 py-2.5 font-semibold">Pageviews</th>
                              </tr>
                            </thead>
                            <tbody>
                              {[...pvModalData].reverse().map((row) => (
                                <tr key={row.date} className="border-t border-dark-border/50 h-10">
                                  <td className="px-2 py-2 text-dark-text2">{row.date}</td>
                                  <td className="px-2 py-2 text-right tabular-nums text-dark-text">{Number(row.pageviews || 0).toLocaleString()}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table></ColorableTable>
                        </div>
                      </div>
                    );
                  })() : (
                    <div className="h-[200px] flex items-center justify-center text-dark-text3 text-xs">No data</div>
                  ))}</PageLoadingBoundary>}
                </div>
              </div>
            </>
          )}

          {/* Review modal */}
          {reviewModalId && (
            <>
              <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setReviewModalId(null)} />
              <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setReviewModalId(null)}>
                <div className="bg-dark-bg2 border border-dark-border rounded-2xl shadow-2xl w-full max-w-xl p-5" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <div className="text-[10px] text-dark-text3 uppercase tracking-wider">AI Review</div>
                      <div className="text-xs font-bold">Content ID {reviewModalId}</div>
                    </div>
                    <button onClick={() => setReviewModalId(null)} className="text-dark-text3 hover:text-dark-text"><X size={16} /></button>
                  </div>
                  {<PageLoadingBoundary loading={Boolean(reviewLoading)} compact skeleton={<PageSkeleton name="Content review" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 9 }, (_, index) => <SkBlock key={index} width={index % 3 === 0 ? "65%" : "92%"} height={10} />)}</div></PageSkeleton>}>{(reviewLoading) ? null : (reviewModalData ? (
                    <pre className="text-xs text-dark-text3 max-h-[60vh] overflow-auto">{JSON.stringify(reviewModalData, null, 2)}</pre>
                  ) : (
                    <div className="h-[120px] flex items-center justify-center text-dark-text3 text-xs">No review data</div>
                  ))}</PageLoadingBoundary>}
                </div>
              </div>
            </>
          )}
          {blogDrawerId !== null && (
            <BlogDrawer contentId={blogDrawerId} url={blogDrawerUrl} onClose={() => { setBlogDrawerId(null); setBlogDrawerUrl(undefined); }} />
          )}
        </div>
      )}

          {false && (
          <>
          {/* Top 5 Most Viewed Blogs + Snapshot panel */}
          <div className="grid grid-cols-[1.6fr_1fr] gap-4 mb-5">
            {/* Top 5 Blogs â€” skeleton while GA4 loads, data fills in */}
            {<PageLoadingBoundary loading={Boolean(topBlogsLoading && topBlogs.length === 0)} compact skeleton={<PageSkeleton name="Content" variant="detail" className="!min-h-0 !h-auto">{(
              <div className="card">
                <div className="h-4 bg-dark-bg3/60  rounded w-48 mb-4" />
                <div className="space-y-3">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div key={i} className="flex gap-3 items-center">
                      <div className="w-8 h-8 rounded-full bg-dark-bg3/60  shrink-0" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-3 bg-dark-bg3/60  rounded w-3/4" />
                        <div className="h-2 bg-dark-bg3/40  rounded w-24" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}</PageSkeleton>}>{(
            <div className="card">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-xs font-semibold">Top 5 Most Viewed Blogs</h3>
                  <p className="text-[10px] text-dark-text3">Last 30 days - click any row to open</p>
                </div>
                {topBlogs.length > 0 && (
                  <div className="text-right">
                    <div className="text-[9px] uppercase tracking-wider text-dark-text3">Combined</div>
                    <div className="text-base font-bold text-dark-text">
                      {topBlogs.reduce((s, b) => s + b.total_views, 0).toLocaleString()}
                    </div>
                  </div>
                )}
              </div>
              {topBlogs.length > 0 ? (
                <div className="space-y-2.5">
                  {(() => {
                    const maxViews = Math.max(...topBlogs.map(b => b.total_views));
                    const fmtTime = (s: number) => {
                      if (!s || s <= 0) return null;
                      if (s < 60) return `${Math.round(s)}s`;
                      const m = Math.floor(s / 60);
                      const r = Math.round(s % 60);
                      return r === 0 ? `${m}m` : `${m}m ${r}s`;
                    };
                    return topBlogs.map((b, i) => {
                      const enriched = insights?.top_blogs.find((x: any) => x.url === b.url);
                      const section = enriched?.section ?? (b.url.split("/")[2] || "-");
                      const pct = (b.total_views / maxViews) * 100;
                      const color = SECTION_COLORS[i % SECTION_COLORS.length];
                      const impressions = snapshot?.metrics?.[b.url]?.users ?? 0;
                      const engageSec = snapshot?.metrics?.[b.url]?.avg_engagement_per_user ?? 0;
                      const engageStr = fmtTime(engageSec);
                      return (
                        <a
                          key={b.url}
                          href={`https://www.thedressoutlet.com${b.url}`}
                          target="_blank"
                          rel="noreferrer"
                          className="group block relative p-3 rounded-xl bg-dark-bg3/30 hover:bg-dark-bg3/60 border border-dark-border/40 hover:border-dark-border transition-all duration-200 hover:translate-x-0.5"
                        >
                          <div className="absolute left-0 top-2 bottom-2 w-1 rounded-full opacity-60 group-hover:opacity-100 transition-opacity"
                            style={{ background: color }} />

                          <div className="flex items-center gap-3 pl-2">
                            <div
                              className="relative w-9 h-9 rounded-lg flex items-center justify-center shrink-0 shadow-lg"
                              style={{
                                background: `linear-gradient(135deg, ${color}, ${color}aa)`,
                                boxShadow: `0 4px 12px ${color}40`,
                              }}
                            >
                              <span className="text-xs font-bold text-white">{i + 1}</span>
                            </div>

                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-1">
                                <span className="text-xs font-semibold text-dark-text group-hover:text-indigo-300 transition-colors truncate">
                                  {blogTitleFromUrl(b.url)}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 mb-1.5">
                                <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded font-semibold capitalize"
                                  style={{ background: `${color}20`, color: color }}>
                                  {section}
                                </span>
                                {impressions > 0 && (
                                  <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                                    {impressions.toLocaleString()} impressions
                                  </span>
                                )}
                                <span className="text-[9px] text-dark-text3">
                                  - {b.total_sessions.toLocaleString()} sessions
                                </span>
                              </div>
                              <div className="h-1.5 bg-dark-bg3/60 rounded-full overflow-hidden">
                                <div
                                  className="h-full rounded-full transition-all duration-500 ease-out"
                                  style={{
                                    width: `${pct}%`,
                                    background: `linear-gradient(90deg, ${color}88, ${color})`,
                                    boxShadow: `0 0 8px ${color}80`,
                                  }}
                                />
                              </div>
                            </div>

                            <div className="text-right shrink-0 pl-2 flex items-center gap-3">
                              <div>
                                <div className="text-xl font-bold tabular-nums leading-tight" style={{ color }}>
                                  {b.total_views.toLocaleString()}
                                </div>
                                <div className="text-[8.5px] uppercase tracking-wider text-dark-text3">views</div>
                              </div>
                              {engageStr && (
                                <div className="border-l border-dark-border/50 pl-3">
                                  <div className="text-base font-bold tabular-nums text-violet-300 leading-tight flex items-center gap-1">
                                    <span className="text-[10px]">Time</span>{engageStr}
                                  </div>
                                  <div className="text-[8.5px] uppercase tracking-wider text-dark-text3">avg time</div>
                                </div>
                              )}
                            </div>
                          </div>
                        </a>
                      );
                    });
                  })()}
                </div>
              ) : (
                <div className="h-[220px] flex items-center justify-center text-dark-text3 text-xs">
                  No blog data yet.
                </div>
              )}
            </div>
            )}</PageLoadingBoundary>}

            {/* Snapshot panel */}
            {snapshot && topBlogs.length > 0 ? (
              <div className="card flex flex-col gap-2 overflow-hidden">
                <h3 className="text-xs font-semibold">Snapshot</h3>

                {/* CARD 1: 30-day trend per top blog â€” compact date-aware sparklines */}
                <div className="bg-dark-bg3/30 rounded-lg p-2">
                  <div className="text-[9px] uppercase tracking-wider text-dark-text3 mb-1.5 font-semibold">30-day trend - per blog</div>
                  <div className="space-y-2">
                    {topBlogs.map((b, i) => {
                      const trend = snapshot.trends[b.url] || [];
                      const color = SECTION_COLORS[i % SECTION_COLORS.length];
                      const isLast = i === topBlogs.length - 1;
                      return (
                        <div key={b.url}>
                          <div className="flex items-center justify-between mb-0.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[9px] font-bold text-dark-text3">#{i + 1}</span>
                              <span className="text-[10px] text-dark-text2 truncate" title={blogTitleFromUrl(b.url)}>
                                {blogTitleFromUrl(b.url)}
                              </span>
                            </div>
                            <span className="text-[10px] font-bold tabular-nums shrink-0 pl-1" style={{ color }}>
                              {b.total_views.toLocaleString()}
                            </span>
                          </div>
                          {trend.length > 1 ? (
                            <ResponsiveContainer width="100%" height={isLast ? 42 : 28}>
                              <AreaChart data={trend} margin={{ top: 2, right: 2, left: -32, bottom: 0 }}>
                                <defs>
                                  <linearGradient id={`overviewTrend${i}`} x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor={color} stopOpacity={0.45} />
                                    <stop offset="100%" stopColor={color} stopOpacity={0} />
                                  </linearGradient>
                                </defs>
                                <XAxis
                                  dataKey="date"
                                  tick={isLast ? { fontSize: 7, fill: "rgb(var(--chart-axis))" } : false}
                                  tickLine={false}
                                  axisLine={false}
                                  interval="preserveStartEnd"
                                  minTickGap={32}
                                  tickFormatter={(d: string) => d.slice(5)}
                                  height={isLast ? 14 : 0}
                                />
                                <YAxis hide domain={[0, "auto"]} />
                                <Tooltip
                                  cursor={{ stroke: color, strokeWidth: 1, strokeDasharray: "2 2" }}
                                  contentStyle={{ background: "rgb(var(--chart-tooltip))", border: "1px solid rgb(var(--border-light))", borderRadius: 6, fontSize: 10, padding: "3px 6px" }}
                                  labelStyle={{ color: "rgb(var(--text-secondary))", fontSize: 9 }}
                                  formatter={(v: number) => [v.toLocaleString(), "Views"]}
                                />
                                <Area
                                  type="monotone"
                                  dataKey="pageviews"
                                  stroke={color}
                                  strokeWidth={1.5}
                                  fill={`url(#overviewTrend${i})`}
                                  activeDot={{ r: 2.5, fill: color, stroke: "rgb(var(--chart-tooltip))", strokeWidth: 1 }}
                                />
                              </AreaChart>
                            </ResponsiveContainer>
                          ) : (
                            <div className="h-[24px] flex items-center text-[9px] text-dark-text3">No trend data</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* CARD 2: Top 5 blogs by revenue generated */}
                <div className="bg-gradient-to-br from-emerald-500/8 to-emerald-500/4 border border-emerald-500/20 rounded-lg p-2.5">
                  <div className="text-[9px] uppercase tracking-wider text-emerald-400/80 mb-2 font-semibold flex items-center gap-1">
                    ðŸ’° Top blogs by revenue
                  </div>
                  {snapshot.revenue_blogs && snapshot.revenue_blogs.length > 0 ? (() => {
                    const maxRev = Math.max(...snapshot.revenue_blogs.map((r: any) => r.revenue), 1);
                    return (
                      <div className="space-y-2">
                        {snapshot.revenue_blogs.slice(0, 5).map((rb: any, i: number) => {
                          const pct = (rb.revenue / maxRev) * 100;
                          return (
                            <a
                              key={rb.url}
                              href={`https://www.thedressoutlet.com${rb.url}`}
                              target="_blank"
                              rel="noreferrer"
                              className="block group"
                            >
                              <div className="flex items-center gap-2 mb-0.5">
                                <span className="text-[9px] font-bold text-dark-text3 w-3 shrink-0">{i + 1}</span>
                                <span className="text-[10px] text-dark-text2 group-hover:text-emerald-300 truncate flex-1 min-w-0 transition-colors"
                                  title={blogTitleFromUrl(rb.url)}>
                                  {blogTitleFromUrl(rb.url)}
                                </span>
                                <span className="text-[10.5px] font-bold text-emerald-400 shrink-0 tabular-nums">
                                  ${rb.revenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 pl-5">
                                <div className="flex-1 h-1 bg-dark-bg3/60 rounded-full overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-gradient-to-r from-emerald-500/70 to-emerald-400"
                                    style={{ width: `${pct}%`, boxShadow: "0 0 6px rgba(16, 185, 129, 0.5)" }}
                                  />
                                </div>
                                <span className="text-[8.5px] text-dark-text3 shrink-0 tabular-nums">
                                  {rb.transactions} {rb.transactions === 1 ? "order" : "orders"}
                                </span>
                              </div>
                            </a>
                          );
                        })}
                      </div>
                    );
                  })() : (
                    <div className="py-4 text-center">
                      <p className="text-[11px] text-dark-text2 font-medium mb-1">No revenue data yet</p>
                      <p className="text-[10px] text-dark-text3 leading-relaxed">
                        GA4 e-commerce events not configured.<br />Set up <span className="font-mono text-dark-text2">purchase</span> events on /blogs/* sessions to see this.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="card flex items-center justify-center text-dark-text3 text-xs h-full">
                {snapshot === null ? "Loading snapshot..." : "No data"}
              </div>
            )}
          </div>
          </>
          )}


          <TopViewedBlogsSection topBlogs={topBlogs} loading={topBlogsLoading} rangeLabel={metricsRangeLabel} />

        </>
      )}

      {activeTab === "__content_removed" && (
        <div className="min-w-0">
          <ContentDailyQuota
            data={quotaData}
            loading={quotaLoading}
            employee={quotaEmployee}
            onEmployeeChange={setQuotaEmployee}
            quotaDate={quotaEndDate}
            quotaStartDate={quotaStartDate}
            quotaRange={quotaRange}
            onQuotaRangeChange={setQuotaRange}
          />
          <div className="mb-3">
            <h2 className="text-xs font-semibold text-dark-text">Content</h2>
          </div>
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
              <input value={contentSearchInput} onChange={e => setContentSearchInput(e.target.value)}
                placeholder="Search title, url, employee..."
                className="input-field h-9 text-xs pl-7 w-52 max-w-full" />
              {contentSearchInput && contentSearchInput !== contentSearch && (
                <button onClick={() => { setContentSearchInput(""); setContentSearch(""); }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3">
                  <X size={12} />
                </button>
              )}
            </div>

            <CustomDropdown ariaLabel="Content type" value={contentType} onChange={value => setContentType(value)} options={[{ value: '', label: 'All Types' }, { value: 'Blogs', label: 'Blogs' }, { value: 'Collection', label: 'Collection' }]} className="min-w-[140px] [&_[role=button]]:h-9" portal matchTriggerWidth />

            <CustomDropdown ariaLabel="Content status" value={contentStatus} onChange={value => setContentStatus(value)} options={[{ value: '', label: 'All Statuses' }, { value: 'Changed', label: 'Changed' }, { value: 'Posted', label: 'Posted' }]} className="min-w-[140px] [&_[role=button]]:h-9" portal matchTriggerWidth />

            <CustomDropdown ariaLabel="Sort by views" value={contentPageviewsSort} onChange={value => {
              setContentPageviewsSort(value as "" | "desc" | "asc");
              setContentImprClicksSort("");
              setContentAvgTimeSort("");
              setContentHealthScoreSort("");
              setContentRevenueSort("");
            }} options={[{ value: '', label: 'Views: Default' }, { value: 'desc', label: 'Views: High to Low' }, { value: 'asc', label: 'Views: Low to High' }]} className="min-w-[140px] [&_[role=button]]:h-9" portal matchTriggerWidth />

            <span className="text-[10px] text-dark-text3 ml-2">{contentTotal.toLocaleString()} rows</span>
            <span className="text-[10px] text-dark-text3" title="Views & avg time use this range">Metrics: {metricsRangeLabel}</span>
            {sheetSyncMsg && (
              <span className={`text-[10px] ${detectingAiHuman ? "text-amber-300" : "text-dark-text3"} max-w-[360px] truncate`} title={sheetSyncMsg}>
                {sheetSyncMsg}
              </span>
            )}
          </div>

          <div className="card overflow-hidden p-0 min-w-0 flex flex-col max-h-[calc(100vh-18rem)]">
            <div className="min-w-0 overflow-y-auto">
              <ColorableTable id="ContentPage-4"><table className="w-full text-xs table-fixed min-w-0">
                <colgroup>
                  <col className="w-11" />
                  <col />
                  <col className="w-[3.25rem]" />
                  <col className="w-[3.25rem]" />
                  <col className="w-[4.25rem]" />
                  <col className="w-[2.75rem]" />
                  <col className="w-[4.5rem]" />
                  <col className="w-[4.25rem]" />
                </colgroup>
                <thead className="sticky top-0 z-10 bg-dark-bg2">
                  <tr className="text-dark-text3 border-b-2 border-dark-border text-[10px] uppercase tracking-wide">
                    <th className="py-2.5 px-1" />
                    <th className="py-2.5 px-1.5 text-left font-semibold normal-case">Article</th>
                    <th className="py-2.5 px-1 text-right">
                      <button
                        onClick={() => {
                          setContentPageviewsSort(s => s === "desc" ? "asc" : "desc");
                          setContentDateSort("");
                          setContentImprClicksSort("");
                          setContentAvgTimeSort("");
                          setContentHealthScoreSort("");
                          setContentRevenueSort("");
                        }}
                        className="text-dark-text3 hover:text-dark-text2 font-medium"
                        title={`Sort by pageviews (${metricsSpan}d)`}
                      >
                        Views{contentPageviewsSort === "desc" ? " v" : contentPageviewsSort === "asc" ? " ^" : ""}
                      </button>
                    </th>
                    <th className="py-2.5 px-1 text-right">
                      <button
                        onClick={() => {
                          setContentAvgTimeSort(s => s === "desc" ? "asc" : "desc");
                          setContentDateSort("");
                          setContentPageviewsSort("");
                          setContentImprClicksSort("");
                          setContentHealthScoreSort("");
                          setContentRevenueSort("");
                        }}
                        className="text-dark-text3 hover:text-dark-text2 font-medium"
                        title={`Avg engagement (${metricsSpan}d, blogs)`}
                      >
                        Time{contentAvgTimeSort === "desc" ? " v" : contentAvgTimeSort === "asc" ? " ^" : ""}
                      </button>
                    </th>
                    <th className="py-2.5 px-1 text-right">
                      <button
                        onClick={() => {
                          setContentRevenueSort(s => s === "desc" ? "asc" : "desc");
                          setContentDateSort("");
                          setContentPageviewsSort("");
                          setContentImprClicksSort("");
                          setContentAvgTimeSort("");
                          setContentHealthScoreSort("");
                        }}
                        className="text-dark-text3 hover:text-dark-text2 font-medium"
                        title={`Attributed revenue (${metricsSpan}d)`}
                      >
                        Revenue{contentRevenueSort === "desc" ? " v" : contentRevenueSort === "asc" ? " ^" : ""}
                      </button>
                    </th>
                    <th className="py-2.5 px-1.5 text-left font-semibold normal-case">Author</th>
                    <th className="py-2.5 px-1 text-left font-semibold normal-case">Type</th>
                    <th className="py-2.5 px-1 text-center font-semibold normal-case">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {<TableLoadingBoundary loading={Boolean(contentLoading && contentRows.length === 0)} colSpan={8} skeleton={<PageSkeleton name="Content rows" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={5} rowHeight={40} columns={["","Article","Views","Time","Revenue","Author","Type","Status"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "12.50%" }))} /></PageSkeleton>}>{contentRows.length === 0 ? (
                    <tr><td colSpan={8} className="text-center py-12 text-dark-text3">No content rows</td></tr>
                  ) : (
                    contentRows.map((r: any) => {
                      const titleText = contentTitleForRow(r);
                      const statusLabel = (r.status || "Pending").trim();
                      const typeLabel = shortContentType(r.type);
                      const adminHref = contentAdminHref(r);
                      return (
                      <tr key={r.id} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors h-[52px]">
                        <td className="py-2 px-1 align-middle">
                          <div className="w-9 h-11 rounded overflow-hidden bg-dark-bg3 border border-dark-border shrink-0 mx-auto">
                            {r.image_url ? (
                              <img
                                src={r.image_url}
                                alt=""
                                className="w-full h-full object-cover"
                                loading="lazy"
                                onError={(e) => { e.currentTarget.style.display = "none"; }}
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center">
                                <FileText size={12} className="text-dark-text3" />
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-1.5 min-w-0 align-middle">
                          <div className="flex items-center gap-1 min-w-0">
                            <button
                              onClick={() => { setBlogDrawerId(r.id); setBlogDrawerUrl(r.live_url); }}
                              className="min-w-0 flex-1 text-indigo-400 hover:text-indigo-300 font-medium truncate block text-left text-[11px]"
                              title={titleText}
                            >
                              {titleText}
                            </button>
                            {adminHref && (
                              <a
                                href={adminHref}
                                target="_blank"
                                rel="noreferrer"
                                onClick={e => e.stopPropagation()}
                                className="shrink-0 rounded p-0.5 text-dark-text3 transition-colors hover:bg-indigo-500/10 hover:text-indigo-300"
                                title="Open in Shopify admin"
                              >
                                <ExternalLink size={11} />
                              </a>
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-1 text-right align-middle">
                          <button
                            onClick={() => openPvModal(r.live_url)}
                            className="text-indigo-400 hover:text-indigo-300 text-[10px] tabular-nums font-semibold"
                            title={`Day-wise pageviews (${metricsSpan}d)`}
                          >
                            {Number(r.pageviews_30d || 0).toLocaleString()}
                          </button>
                        </td>
                        <td className="py-2 px-1 text-right text-violet-300 tabular-nums font-medium text-[10px] align-middle" title={`Avg engagement (${metricsSpan}d, blogs)`}>
                          {fmtAvgTime(r.avg_time_seconds)}
                        </td>
                        <td className="py-2 px-1 text-right text-emerald-300 tabular-nums font-semibold text-[10px] align-middle" title={`${Number(r.orders_30d || 0).toLocaleString()} orders - ${Number(r.items_30d || 0).toLocaleString()} items`}>
                          {typeLabel === "Blogs" ? (
                            <button onClick={() => openRevenueModal(r)} className="hover:text-emerald-200 hover:underline">
                              {fmtRevenue(r.revenue_30d)}
                            </button>
                          ) : (
                            fmtRevenue(r.revenue_30d)
                          )}
                        </td>
                        <td className="py-2 px-1.5 text-dark-text3 truncate text-[10px] align-middle" title={r.employee || ""}>
                          {r.employee || "-"}
                        </td>
                        <td className="py-2 px-1 text-dark-text3 truncate text-[10px] align-middle" title={r.type || ""}>
                          {typeLabel}
                        </td>
                        <td className="py-2 px-1 text-center align-middle">
                          <span
                            className={`inline-block max-w-full truncate text-[9px] font-bold px-1 py-0.5 rounded ${contentStatusBadge(statusLabel)}`}
                            title={statusLabel}
                          >
                            {statusLabel}
                          </span>
                        </td>
                      </tr>
                    );
                    })
                  )}</TableLoadingBoundary>}
                </tbody>
              </table></ColorableTable>
            </div>

            <ProductTablePagination
              page={contentPage}
              totalPages={Math.max(1, Math.ceil(contentTotal / CONTENT_PAGE_SIZE))}
              pageSize={CONTENT_PAGE_SIZE}
              totalCount={contentTotal}
              noun="articles"
              onPageChange={next => { setContentPage(next); void fetchContent(next); }}
            />
          </div>

          {/* Pageviews modal */}
          {pvModalUrl && (
            <>
              <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setPvModalUrl(null)} />
              <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setPvModalUrl(null)}>
                <div className="bg-dark-bg2 border border-dark-border rounded-2xl shadow-2xl w-full max-w-xl p-5" onClick={e => e.stopPropagation()}>
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] text-dark-text3 uppercase tracking-wider">Pageviews ({metricsSpan}d)</div>
                      <div className="text-xs font-bold leading-snug break-all">{pvModalUrl}</div>
                    </div>
                    <button onClick={() => setPvModalUrl(null)} className="text-dark-text3 hover:text-dark-text shrink-0"><X size={16} /></button>
                  </div>
                  {<PageLoadingBoundary loading={Boolean(pvLoading)} compact skeleton={<PageSkeleton name="Page views" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-4"><SkCardGrid count={3} columns={3} cardHeight={70} /><SkChart height={200} /><SkTable rows={5} rowHeight={32} columns={[{ key: "date", label: "Date", kind: "text", width: "50%" }, { key: "pageviews", label: "Pageviews", kind: "number", width: "50%" }]} /></div></PageSkeleton>}>{(pvLoading) ? null : (pvModalData.length > 0 ? (() => {
                    const total = pvModalData.reduce((sum, row) => sum + Number(row.pageviews || 0), 0);
                    const high = pvModalData.reduce((best, row) => Number(row.pageviews || 0) > Number(best.pageviews || 0) ? row : best, pvModalData[0]);
                    const low = pvModalData.reduce((best, row) => Number(row.pageviews || 0) < Number(best.pageviews || 0) ? row : best, pvModalData[0]);
                    return (
                      <div className="space-y-4">
                        <div className="grid grid-cols-3 gap-2">
                          <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
                            <div className="text-[9px] text-dark-text3 uppercase tracking-wider">Total</div>
                            <div className="text-xl font-bold tabular-nums">{total.toLocaleString()}</div>
                          </div>
                          <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
                            <div className="text-[9px] text-dark-text3 uppercase tracking-wider">High</div>
                            <div className="text-xs font-bold tabular-nums">{Number(high.pageviews || 0).toLocaleString()}</div>
                            <div className="text-[10px] text-dark-text3">{high.date}</div>
                          </div>
                          <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
                            <div className="text-[9px] text-dark-text3 uppercase tracking-wider">Low</div>
                            <div className="text-xs font-bold tabular-nums">{Number(low.pageviews || 0).toLocaleString()}</div>
                            <div className="text-[10px] text-dark-text3">{low.date}</div>
                          </div>
                        </div>

                        <ResponsiveContainer width="100%" height={200}>
                          <AreaChart data={pvModalData}>
                            <defs>
                              <linearGradient id="pvModalGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} />
                                <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
                              </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--chart-grid))" />
                            <XAxis dataKey="date" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} />
                            <YAxis tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickLine={false} axisLine={false} />
                            <Tooltip contentStyle={{ background: "rgb(var(--bg2))", border: "1px solid rgb(var(--border2))", color: "rgb(var(--text))", borderRadius: 8, fontSize: 11 }} />
                            <Area type="monotone" dataKey="pageviews" stroke="#6366f1" fill="url(#pvModalGrad)" strokeWidth={2} />
                          </AreaChart>
                        </ResponsiveContainer>

                        <div className="max-h-[220px] overflow-y-auto border border-dark-border rounded-lg">
                          <ColorableTable id="ContentPage-5"><table className="w-full text-xs">
                            <thead className="sticky top-0 bg-dark-bg2 text-dark-text3">
                              <tr>
                                <th className="text-left px-2 py-2.5 font-semibold">Date</th>
                                <th className="text-right px-2 py-2.5 font-semibold">Pageviews</th>
                              </tr>
                            </thead>
                            <tbody>
                              {[...pvModalData].reverse().map((row) => (
                                <tr key={row.date} className="border-t border-dark-border/50 h-10">
                                  <td className="px-2 py-2 text-dark-text2">{row.date}</td>
                                  <td className="px-2 py-2 text-right tabular-nums text-dark-text">{Number(row.pageviews || 0).toLocaleString()}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table></ColorableTable>
                        </div>
                      </div>
                    );
                  })() : (
                    <div className="h-[200px] flex items-center justify-center text-dark-text3 text-xs">No data</div>
                  ))}</PageLoadingBoundary>}
                </div>
              </div>
            </>
          )}

          {/* Review modal */}
          {reviewModalId && (
            <>
              <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setReviewModalId(null)} />
              <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setReviewModalId(null)}>
                <div className="bg-dark-bg2 border border-dark-border rounded-2xl shadow-2xl w-full max-w-xl p-5" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <div className="text-[10px] text-dark-text3 uppercase tracking-wider">AI Review</div>
                      <div className="text-xs font-bold">Content ID {reviewModalId}</div>
                    </div>
                    <button onClick={() => setReviewModalId(null)} className="text-dark-text3 hover:text-dark-text"><X size={16} /></button>
                  </div>
                  {<PageLoadingBoundary loading={Boolean(reviewLoading)} compact skeleton={<PageSkeleton name="Content review" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-3 p-3">{Array.from({ length: 9 }, (_, index) => <SkBlock key={index} width={index % 3 === 0 ? "65%" : "92%"} height={10} />)}</div></PageSkeleton>}>{(reviewLoading) ? null : (reviewModalData ? (
                    <pre className="text-xs text-dark-text3 max-h-[60vh] overflow-auto">{JSON.stringify(reviewModalData, null, 2)}</pre>
                  ) : (
                    <div className="h-[120px] flex items-center justify-center text-dark-text3 text-xs">No review data</div>
                  ))}</PageLoadingBoundary>}
                </div>
              </div>
            </>
          )}
          {blogDrawerId !== null && (
            <BlogDrawer contentId={blogDrawerId} url={blogDrawerUrl} onClose={() => { setBlogDrawerId(null); setBlogDrawerUrl(undefined); }} />
          )}
        </div>
      )}

      {enlargedContentImage && (
        <>
          <div className="fixed inset-0 bg-black/75 z-50" onClick={() => setEnlargedContentImage(null)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-6" onClick={() => setEnlargedContentImage(null)}>
            <div className="relative max-w-5xl max-h-[88vh]" onClick={e => e.stopPropagation()}>
              <button
                onClick={() => setEnlargedContentImage(null)}
                className="absolute -right-3 -top-3 z-10 rounded-full border border-dark-border bg-dark-bg2 p-2 text-dark-text3 hover:text-dark-text shadow-xl"
              >
                <X size={16} />
              </button>
              <img
                src={enlargedContentImage}
                alt=""
                className="max-h-[88vh] max-w-full rounded-xl border border-dark-border bg-dark-bg3 object-contain shadow-2xl"
              />
            </div>
          </div>
        </>
      )}

      {revenueModalUrl && (
        <>
          <div className="tdo-dialog-scrim fixed inset-0 bg-black/60 z-50" onClick={() => setRevenueModalUrl(null)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-8" onClick={() => setRevenueModalUrl(null)}>
            <div className="bg-dark-bg2 border border-dark-border rounded-2xl shadow-2xl w-full max-w-3xl p-5" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-4">
                <div className="min-w-0">
                  <div className="text-[10px] text-dark-text3 uppercase tracking-wider">Direct blog orders ({metricsSpan}d)</div>
                  <div className="text-xs font-bold truncate">{revenueModalUrl}</div>
                </div>
                <button onClick={() => setRevenueModalUrl(null)} className="text-dark-text3 hover:text-dark-text"><X size={16} /></button>
              </div>

              {<PageLoadingBoundary loading={Boolean(revenueLoading)} compact skeleton={<PageSkeleton name="Content revenue" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-4"><SkCardGrid count={2} columns={2} cardHeight={72} /><SkTable rows={4} rowHeight={40} columns={["Order","Customer","Products","Revenue"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "25.00%" }))} /></div></PageSkeleton>}>{(revenueLoading) ? null : (revenueModalData?.orders?.length > 0 ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
                      <div className="text-[9px] text-dark-text3 uppercase tracking-wider">Revenue</div>
                      <div className="text-xl font-bold tabular-nums">{fmtRevenue(revenueModalData.total_revenue)}</div>
                    </div>
                    <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2">
                      <div className="text-[9px] text-dark-text3 uppercase tracking-wider">Orders</div>
                      <div className="text-xl font-bold tabular-nums">{Number(revenueModalData.total_orders || 0).toLocaleString()}</div>
                    </div>
                  </div>

                  <div className="max-h-[55vh] overflow-y-auto border border-dark-border rounded-lg">
                    <ColorableTable id="ContentPage-6"><table className="w-full text-xs">
                      <thead className="sticky top-0 bg-dark-bg2 text-dark-text3">
                        <tr>
                          <th className="text-left px-2 py-2.5 font-semibold">Order</th>
                          <th className="text-left px-2 py-2.5 font-semibold">Customer</th>
                          <th className="text-left px-2 py-2.5 font-semibold">Products</th>
                          <th className="text-right px-2 py-2.5 font-semibold">Revenue</th>
                        </tr>
                      </thead>
                      <tbody>
                        {revenueModalData.orders.map((o: any) => (
                          <tr key={`${o.store}-${o.order_id}`} className="border-t border-dark-border/50 align-top h-10">
                            <td className="px-2 py-2">
                              <div className="font-semibold text-dark-text">{o.order_name || o.order_id}</div>
                              <div className="text-[10px] text-dark-text3">{(o.created_at || "").slice(0, 10)} - {o.store}</div>
                            </td>
                            <td className="px-2 py-2">
                              <div className="text-dark-text2">{o.customer_name || "Unknown"}</div>
                              <div className="text-[10px] text-dark-text3 truncate max-w-[180px]" title={o.customer_email || ""}>{o.customer_email || "No email"}</div>
                            </td>
                            <td className="px-2 py-2 text-dark-text2">
                              {(o.items || []).slice(0, 3).map((item: any, i: number) => (
                                <div key={i} className="truncate max-w-[260px]" title={`${item.title || ""} ${item.sku || ""}`}>
                                  {item.quantity}x {item.title || item.sku || "Item"}
                                </div>
                              ))}
                              {(o.items || []).length > 3 && (
                                <div className="text-[10px] text-dark-text3">+{(o.items || []).length - 3} more</div>
                              )}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-emerald-300 font-semibold">{fmtRevenue(o.revenue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                </div>
              ) : (
                <div className="h-[180px] flex flex-col items-center justify-center text-dark-text3 text-xs gap-1">
                  <div>No direct Shopify orders found for this blog landing page.</div>
                  {revenueModalData?.error && <div>{revenueModalData.error}</div>}
                </div>
              ))}</PageLoadingBoundary>}
            </div>
          </div>
        </>
      )}

      {activeTab === "connection" && (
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

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                    <FileText size={15} className="text-emerald-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Sheets API</h4>
                    <p className="text-[9px] text-dark-text3">Google Workspace Integration</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Pulls active publication drafts, employee schedules, and current blog content pipelines directly from the master spreadsheet.
              </p>
              <div className="border-t border-dark-border/40 pt-3 space-y-2 text-[10px]">
                <div className="flex justify-between items-center">
                  <span className="text-dark-text3 font-sans">Content Plan Sheet:</span>
                  <a
                    href="https://docs.google.com/spreadsheets/d/11-yw4l9GV1S1KDccs0Qo53IMhVqwenZCg3v4NtgwizI/edit"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-emerald-400 hover:text-emerald-300 font-semibold flex items-center gap-1 underline transition-colors"
                  >
                    Open Sheet
                  </a>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-dark-text3 font-sans">Blog Pipeline Sheet:</span>
                  <a
                    href="https://docs.google.com/spreadsheets/d/1PFIK8wQ9M_xJ2vZWQJQGyE8X60eHz-37MHshpZBbBTI/edit"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-emerald-400 hover:text-emerald-300 font-semibold flex items-center gap-1 underline transition-colors"
                  >
                    Open Sheet
                  </a>
                </div>
              </div>
            </div>

            <div className="card border-dark-border hover:border-indigo-500/30 transition-all duration-300">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                    <BarChart2 size={15} className="text-indigo-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-dark-text">Google Analytics 4</h4>
                    <p className="text-[9px] text-dark-text3">Data API v1 Beta</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-[9px] px-2 py-0.5 rounded-full font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  Connected
                </div>
              </div>
              <p className="text-[10px] text-dark-text3 mb-4 leading-relaxed">
                Aggregates and syncs daily traffic statistics, pageviews, and organic traffic curves over 30/60/90 day periods.
              </p>
            </div>

          </div>
        </div>
      )}

    </div>
</PageLoadingBoundary>
    </PC.Provider>
    </AdjustableColumnsProvider>
  );
}
