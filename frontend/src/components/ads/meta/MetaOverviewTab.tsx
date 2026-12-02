import { ColumnVisibilityMenu } from "../../table/ColumnVisibilityMenu";

import { PinnedColumnsDropdown, PinnedTableRow, useTableColumnPins } from "../../custom-pages/Filters";
import { useUserPreferenceState } from "../../../hooks/useUserPreferenceState";
import { loadUserPreference, moveColumnOrder, normalizeColumnOrder, toggleColumnVisibility } from "../../../lib/columnPrefs";
import { AdsTableToolbar } from "../AdsTable";
import ColorableTable from "../../table/ColorableTable";
import { PRODUCT_TABLE_HEADER_PILL, PRODUCT_TABLE_HEADER_CELL, ProductTablePagination } from "../../ProductTableChrome";
import ProductSelect from "../../products/ProductSelect";
import { PanelColumnControls as PC } from "../../../components/panelColumns/PanelColumnControls";
import BodySkeleton from "../../loading/BodySkeleton";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useGetMetaOverviewQuery, useGetMetaTrendQuery, useGetMetaBreakdownsQuery, useGetMetaGalleryQuery, useGetMetaPlacementsQuery, useLazyGetMetaAdPreviewQuery } from "../../../store/metaAdsApi";
import { attachPlacements, placementLabel, splitPlacements } from "./metaPlacements";
import { SkBlock } from "../../ui/SkeletonPrimitives";
import { DollarSign, ShoppingCart, MousePointerClick, Eye, Target, TrendingUp, TrendingDown, Users, BarChart3, AlertTriangle, ArrowUp, ArrowDown, ArrowUpDown, ArrowUpRight, ArrowDownRight, ExternalLink, RefreshCw, Search, Image as ImageIcon } from "lucide-react";
import { XAxis, YAxis, Tooltip, ResponsiveContainer, ComposedChart, Bar, Line } from "recharts";
import { campaignSignals, type CampaignSignal } from "./campaignSignals.ts";
import { previousPeriod, percentChange, formatMoney, comparisonLabel, overviewKpis } from "./metaKpis.ts";
import { chartTheme } from "../../../lib/theme";
import { buildMetaHierarchy, type HierarchyRow } from "./metaHierarchy.ts";
import type { MetaRecordSelection } from "./MetaRecordModal";
import { META_LEGACY_TABLE_COLORS, META_RECORD_COLUMNS } from "./metaTablePresentation";
import AdThumbnail from "./AdThumbnail";
import MetaHealth from "./MetaHealth";
import { ViewSwitch } from "../../task_management/ui";
import { ListChecks, Table2 } from "lucide-react";

const MetaRecordModal = lazy(() => import("./MetaRecordModal"));

type ReportingLevel = "campaigns" | "adsets" | "ads";
const LEVEL_LABELS = { campaigns: "Campaigns", adsets: "Ad sets", ads: "Ads" };

type Tile = { key: string; label: string; icon: typeof DollarSign; fmt: (v: number, currency: string | null) => string; accent: string; invert?: boolean; description?: string };

const primaryTiles: Tile[] = [
  { key: "spend",     label: "Spend",                  icon: DollarSign,   fmt: (v, currency) => formatMoney(v, true, currency), accent: "indigo" },
  { key: "revenue",   label: "Meta purchase value",     icon: TrendingUp,   fmt: (v, currency) => formatMoney(v, true, currency), accent: "green" },
  { key: "roas",      label: "ROAS",                   icon: TrendingUp,   fmt: (v) => `${v.toFixed(2)}x`,    accent: "emerald" },
  { key: "purchases", label: "Purchases",              icon: ShoppingCart, fmt: (v) => v.toLocaleString(),    accent: "orange" },
  { key: "cpa",       label: "Cost per purchase",      icon: Target,       fmt: (v, currency) => formatMoney(v, true, currency), accent: "red", invert: true },
  { key: "ctr",       label: "CTR (all clicks)",       icon: BarChart3,    fmt: (v) => `${v.toFixed(2)}%`, accent: "cyan" },
];

const moreTiles: Tile[] = [
  { key: "cpc",       label: "CPC",   icon: MousePointerClick, fmt: (v, currency) => formatMoney(v, true, currency), accent: "amber",  invert: true },
  { key: "cpm",       label: "CPM",   icon: Eye,               fmt: (v, currency) => formatMoney(v, true, currency), accent: "violet", invert: true },
  { key: "reach",     label: "Campaign reach (summed)", icon: Users, fmt: (v) => v.toLocaleString(), accent: "green", description: "Sum of campaign reach; the same person may be counted in multiple campaigns." },
  { key: "wastedPct", label: "Campaigns without sales", icon: TrendingDown, fmt: (v) => `${v.toFixed(0)}%`, accent: "red", invert: true, description: "Percentage of all campaigns that spent money but recorded no purchases." },
];

function classifyCampaign(name: string): { type: string; color: string } {
  const lower = name.toLowerCase();
  if (lower.includes("retarget") || lower.includes("retg"))
    return { type: "Retargeting", color: "text-white bg-amber-700 border-amber-700" };
  if (lower.includes("dpa") || lower.includes("catalog") || lower.includes("catalogue"))
    return { type: "Catalog", color: "text-white bg-blue-600 border-blue-600" };
  if (lower.includes("asc") || lower.includes("advantage+"))
    return { type: "Prospecting (ASC)", color: "text-white bg-emerald-600 border-emerald-600" };
  return { type: "Prospecting (Manual)", color: "text-white bg-indigo-600 border-indigo-600" };
}

function audienceBadge(c: any): { label: string; color: string; dot: string } | null {
  const clicks = c.clicks ?? 0;
  const purchases = c.purchases ?? 0;
  const convRate = clicks > 0 ? (purchases / clicks) * 100 : 0;
  if (clicks > 120 && purchases === 0)
    return { label: "Mismatch", color: "text-red-400", dot: "bg-red-400" };
  if (clicks > 150 && convRate < 0.5)
    return { label: "Low Intent", color: "text-amber-400", dot: "bg-amber-400" };
  return { label: "Clean", color: "text-emerald-400", dot: "bg-emerald-400" };
}

function topPlacement(ad: any) {
  const placements = [...(ad.placements ?? [])].sort((a: any, b: any) => (b.spend ?? 0) - (a.spend ?? 0));
  const top = placements[0];
  if (!top) return "unknown";
  return placementLabel(top.channel, top.position);
}

function adChannels(ad: any): string[] {
  const list = (ad.placements ?? []).map((p: any) => String(p.channel || "").toLowerCase()).filter(Boolean);
  return Array.from(new Set(list));
}

function urlLabel(url: string) {
  if (!url) return "-";
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`.slice(0, 44);
  } catch {
    return url.slice(0, 44);
  }
}

function MiniChannelBadge({ channel }: { channel: string }) {
  const c = String(channel).toLowerCase();
  const classes: Record<string, string> = {
    facebook: "bg-blue-600 text-white border-blue-600",
    instagram: "bg-pink-600 text-white border-pink-600",
    messenger: "bg-cyan-700 text-white border-cyan-700",
    audience_network: "bg-purple-600 text-white border-purple-600",
  };
  const label: Record<string, string> = {
    facebook: "FB",
    instagram: "IG",
    messenger: "MSG",
    audience_network: "AUD",
  };
  return (
    <span className={`table-value-pill uppercase tracking-wide ${classes[c] || "bg-slate-600 text-white border-slate-600"}`}>
      {label[c] || channel}
    </span>
  );
}

const kpiIconTone: Record<string, string> = {
  indigo: "bg-indigo-50 text-indigo-500 dark:bg-indigo-500/10 dark:text-indigo-400",
  emerald: "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400",
  red: "bg-rose-50 text-rose-500 dark:bg-rose-500/10 dark:text-rose-400",
  amber: "bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400",
  cyan: "bg-cyan-50 text-cyan-600 dark:bg-cyan-500/10 dark:text-cyan-400",
  violet: "bg-violet-50 text-violet-500 dark:bg-violet-500/10 dark:text-violet-400",
  orange: "bg-orange-50 text-orange-500 dark:bg-orange-500/10 dark:text-orange-400",
  green: "bg-green-50 text-green-600 dark:bg-green-500/10 dark:text-green-400",
};

function DeltaBadge({ current, previous, invert }: { current: number | null; previous: number | null; invert?: boolean }) {
  const pct = percentChange(current, previous);
  if (pct == null) return null;
  const up = pct >= 0;
  const positive = invert ? !up : up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center rounded-full px-1.5 text-[11px] font-medium tabular-nums ${positive ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-red-500/10 text-red-600 dark:text-red-400"}`}>
      <Icon size={11} aria-hidden="true" />{Math.abs(pct).toFixed(1)}%
    </span>
  );
}

function cleanUiText(value: any): string {
  return String(value || "")
    .replace(/[\uFFFD]+/g, " / ")
    .replace(/_/g, " ")
    .replace(/\s+-\s+/g, " / ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function BreakdownBar({ label, spend, purchases, roas, maxSpend, extraLabel, extraVal, extraColor, currency }: {
  label: string; spend: number; purchases: number; roas: number;
  maxSpend: number; extraLabel?: string; extraVal?: string; extraColor?: string; currency: string | null;
}) {
  const width = maxSpend > 0 ? Math.max((spend / maxSpend) * 100, 2) : 0;
  const roasGood = roas >= 3;
  return (
    <div className="group hover:bg-dark-bg3/20 rounded-lg px-2 py-1.5 transition-all">
      <div className="ads-breakdown-row flex items-center justify-between mb-1">
        <span className="ads-breakdown-label text-[11px] text-dark-text font-medium capitalize truncate max-w-[160px]" title={cleanUiText(label)}>
          {cleanUiText(label)}
        </span>
        <div className="ads-breakdown-metrics flex items-center gap-3 shrink-0">
          {extraLabel && (
            <span className={`text-[10px] tabular-nums ${extraColor || "text-dark-text3"}`}>{extraLabel}: {extraVal}</span>
          )}
          <span className="text-[10px] text-dark-text3 tabular-nums">{purchases} pur</span>
          <span className={`text-[10px] font-bold tabular-nums w-12 text-right ${roasGood ? "text-emerald-400" : roas >= 1.5 ? "text-amber-400" : "text-red-400"}`}>
            {roas.toFixed(1)}x
          </span>
          <span className="text-[11px] text-dark-text2 tabular-nums min-w-16 text-right">{formatMoney(spend, false, currency)}</span>
        </div>
      </div>
      <div className="h-1.5 bg-dark-bg3 rounded-full overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-700"
          style={{
            width: `${width}%`,
            background: roasGood
              ? "linear-gradient(90deg, #059669, #34d399)"
              : roas >= 1.5
              ? "linear-gradient(90deg, #d97706, #fbbf24)"
              : "linear-gradient(90deg, #dc2626, #f87171)",
          }}
        />
      </div>
    </div>
  );
}

function buildMetaPreviewSrcDoc(html: string) {
  const previewCss = "<style>html,body{width:100%!important;max-width:100%!important;margin:0!important;overflow-x:hidden!important}body{box-sizing:border-box!important}*,*::before,*::after{box-sizing:border-box!important}body>*{max-width:100%!important}::-webkit-scrollbar:horizontal{display:none!important;height:0!important}</style>";
  const source = String(html || "");
  if (source.toLowerCase().includes("</head>")) return source.replace(/<\/head>/i, `${previewCss}</head>`);
  return `${previewCss}${source}`;
}

type NodeLevel = "campaign" | "adset" | "ad" | "placement";

function nodeMetrics(node: any) {
  const spend = Number(node.spend || 0);
  const impressions = Number(node.impressions || 0);
  const clicks = Number(node.clicks || 0);
  const purchases = Number(node.purchases || 0);
  const purchaseValue = Number(node.purchase_value || 0);
  const roas = node.roas != null && node.roas !== "" ? Number(node.roas) : (spend > 0 ? purchaseValue / spend : 0);
  const ctr = node.ctr != null && node.ctr !== "" ? Number(node.ctr) : (impressions > 0 ? (clicks / impressions) * 100 : 0);
  const cpa = purchases > 0 && node.spend != null ? spend / purchases : null;
  return { spend, impressions, clicks, purchases, roas, ctr, cpa };
}

function roasTextClass(roas: number) {
  if (roas >= 3) return "text-emerald-600 dark:text-emerald-400";
  if (roas > 0 && roas < 1.5) return "text-red-600 dark:text-red-400";
  return "text-dark-text2";
}

// Owner-facing quick-read signal chips shown under the campaign name (kept as on live).
const SIGNAL_TONE_STYLE: Record<CampaignSignal["tone"], string> = {
  good: "bg-emerald-600 text-white border-emerald-600",
  warn: "bg-amber-700 text-white border-amber-700",
  bad: "bg-red-600 text-white border-red-600",
};
function StatusPill({ status }: { status?: string }) {
  const s = String(status || "UNKNOWN").toUpperCase();
  const map: Record<string, { dot: string; label: string }> = {
    ACTIVE: { dot: "bg-emerald-400", label: "Active" },
    IN_PROCESS: { dot: "bg-indigo-400", label: "Learning" },
    PAUSED: { dot: "bg-slate-200", label: "Paused" },
    CAMPAIGN_PAUSED: { dot: "bg-slate-200", label: "Paused" },
    ADSET_PAUSED: { dot: "bg-slate-200", label: "Paused" },
    ARCHIVED: { dot: "bg-slate-200", label: "Archived" },
    WITH_ISSUES: { dot: "bg-amber-400", label: "Issues" },
    PENDING_REVIEW: { dot: "bg-indigo-400", label: "In Review" },
    UNKNOWN: { dot: "bg-slate-200", label: "Not reported" },
  };
  const d = map[s] ?? map.UNKNOWN;
  const tone = s === "ACTIVE" ? "border-emerald-600 bg-emerald-600 text-white"
    : ["IN_PROCESS", "PENDING_REVIEW"].includes(s) ? "border-indigo-600 bg-indigo-600 text-white"
    : s === "WITH_ISSUES" ? "border-amber-700 bg-amber-700 text-white"
    : "border-slate-600 bg-slate-600 text-white";
  return (
    <span data-cell-value className={`table-value-pill whitespace-nowrap ${tone}`}>
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${d.dot}`} />
      {d.label}
    </span>
  );
}

// Metric + descriptor cells shared by every row level so columns line up perfectly.
function MetricCells({ vc, node, level, campaignName, adSetName, currency }: { vc: Record<string, boolean>; node: any; level: NodeLevel; campaignName?: string; adSetName?: string; currency: string | null }) {
  const m = nodeMetrics(node);
  const hasPlacements = (node.placements ?? []).length > 0;
  const isAd = level === "ad";
  const purchaseValue = Number(node.purchase_value || 0);
  const cpc = node.cpc != null && node.cpc !== "" ? Number(node.cpc) : (m.clicks > 0 ? m.spend / m.clicks : 0);
  const views = Number(node.video_views || 0);
  const reach = Number(node.reach || 0);
  const freq = node.frequency != null && node.frequency !== "" ? Number(node.frequency) : (reach > 0 ? m.impressions / reach : 0);
  const likes = Number(node.likes ?? node.post_engagement?.likes ?? 0);
  const shares = Number(node.shares ?? node.post_engagement?.shares ?? 0);
  const dash = <span className="text-dark-text3">-</span>;
  // "Top:" marks the highest-spend placement on aggregate rows; a placement row is just itself.
  const placementText = level === "placement" ? topPlacement(node) : `Top: ${topPlacement(node)}`;
  return (
    <>
      {vc.delivery && <td data-align="description" className="px-2 py-2"><StatusPill status={node.effective_status} /></td>}
      {vc.ad_spend && <td className="px-2 py-2 text-right tabular-nums font-semibold text-dark-text2"><span data-cell-value>{formatMoney(node.spend, true, currency)}</span></td>}
      {vc.purchase_value && <td className="px-2 py-2 text-right tabular-nums text-dark-text2"><span data-cell-value>{formatMoney(node.purchase_value, true, currency)}</span></td>}
      {vc.ad_purchases && <td className="px-2 py-2 text-right tabular-nums text-dark-text2"><span data-cell-value>{node.purchases == null ? "—" : m.purchases.toLocaleString()}</span></td>}
      {vc.ad_roas && <td className={`px-2 py-2 text-right tabular-nums font-semibold ${roasTextClass(m.roas)}`}><span data-cell-value>{m.spend > 0 && node.purchase_value != null ? `${m.roas.toFixed(2)}x` : "—"}</span></td>}
      {vc.cpa && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{formatMoney(m.cpa, true, currency)}</span></td>}
      {vc.ctr && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{node.clicks != null && m.impressions > 0 ? `${m.ctr.toFixed(2)}%` : "—"}</span></td>}
      {vc.ad_creative && (
        <td data-align="description" className="px-2 py-2 min-w-[150px]">
          {isAd ? (
            <div className="flex items-center gap-1.5 min-w-0">
              {node.creative_format && node.creative_format !== "unknown" && <span className={`table-value-pill shrink-0 uppercase tracking-wide text-white ${node.creative_format === "video" ? "bg-blue-600 border-blue-600" : node.creative_format === "carousel" ? "bg-amber-700 border-amber-700" : "bg-emerald-600 border-emerald-600"}`}>{node.creative_format}</span>}
              <span className="truncate text-[9px] text-dark-text3" title={`C: ${campaignName || ""} | A: ${adSetName || ""}`}>C: {campaignName} | A: {adSetName}</span>
              {node.thumbnail_source === "catalog" && <span className="shrink-0 text-[9px] text-dark-text3" title="Sample product from this ad's own catalog set. Click the thumbnail for Meta's ad preview.">Catalog sample</span>}
            </div>
          ) : level === "campaign" && (node._adCount ?? 0) > 0 ? (
            <div className="flex items-center gap-1.5 min-w-0">
              {node._thumb ? <img src={node._thumb} alt="" title={node._thumbSource === "catalog" ? "Sample product from this campaign's ad catalog" : "Ad creative"} className="h-6 w-6 rounded object-cover border border-dark-border shrink-0" /> : <span className="inline-flex items-center justify-center h-6 w-6 rounded bg-dark-bg3 border border-dark-border shrink-0 text-[7px] text-dark-text3 uppercase">img</span>}
              <span className="text-[10px] text-dark-text3 whitespace-nowrap">{node._adCount} {node._adCount === 1 ? "ad" : "ads"}</span>
            </div>
          ) : dash}
        </td>
      )}
      {vc.landing_page && (
        <td data-align="description" className="px-2 py-2 min-w-[150px]">
          {node.landing_page_url ? <a data-cell-value href={node.landing_page_url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="truncate inline-block max-w-[150px] text-indigo-400 hover:text-indigo-300 text-[11px]" title={node.landing_page_url}>{urlLabel(node.landing_page_url)}</a> : dash}
        </td>
      )}
      {vc.channel && (
        <td data-align="description" className="px-2 py-2 min-w-[140px]">
          {hasPlacements ? <div className="flex items-center gap-1.5">{adChannels(node).slice(0, 2).map((ch) => <MiniChannelBadge key={ch} channel={ch} />)}<span className="truncate text-[10px] text-dark-text3" title={placementText}>{placementText}</span></div> : node._placementsLoading ? <span role="status" aria-label="Loading placements"><SkBlock width={100} height={10} /></span> : node._retryPlacements ? <button type="button" className="text-[10px] text-indigo-500 hover:underline" onClick={(event) => { event.stopPropagation(); node._retryPlacements(); }}>Retry placements</button> : <span className="text-[10px] text-dark-text3">Not reported</span>}
        </td>
      )}
      {vc.ad_views && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{level === "placement" ? "-" : views > 0 ? views.toLocaleString() : "0"}</span></td>}
      {vc.ad_likes && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{level === "placement" || node._engagementUnavailable ? "\u2014" : likes.toLocaleString()}</span></td>}
      {vc.ad_shares && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{level === "placement" || node._engagementUnavailable ? "\u2014" : shares.toLocaleString()}</span></td>}
      {vc.ad_clicks && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{node.clicks == null ? "\u2014" : m.clicks.toLocaleString()}</span></td>}
      {vc.cpc && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{formatMoney(node.spend != null && m.clicks > 0 ? cpc : null, true, currency)}</span></td>}
      {vc.impressions && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{node.impressions == null ? "\u2014" : m.impressions.toLocaleString()}</span></td>}
      {vc.budget && <td className="px-2 py-2 text-right tabular-nums text-dark-text3 text-[11px]">{node.daily_budget > 0 ? <span data-cell-value>{formatMoney(Number(node.daily_budget), false, currency)}<span className="text-dark-text3/60 ml-0.5">daily</span></span> : node.lifetime_budget > 0 ? <span data-cell-value>{formatMoney(Number(node.lifetime_budget), false, currency)}<span className="text-dark-text3/60 ml-0.5">life</span></span> : dash}</td>}
      {vc.frequency && <td className="px-2 py-2 text-right tabular-nums text-dark-text3"><span data-cell-value>{freq > 0 ? `${freq.toFixed(1)}x` : "-"}</span></td>}
      {vc.audience && (
        <td className="px-2 py-2 text-right">
          {(m.clicks > 0 || m.purchases > 0) ? (() => { const q = audienceBadge(node); return <div className="flex items-center justify-end gap-1.5" title={q?.label}><span className={"w-1.5 h-1.5 rounded-full shrink-0 " + (q?.dot ?? "bg-dark-text3")} /><span className="text-[10px] font-medium text-dark-text2">{q?.label}</span></div>; })() : dash}
        </td>
      )}
    </>
  );
}

export default function MetaOverviewTab({ level, start, end, visibleColumns, canUseFeature, canEditRecords = false }: { level: ReportingLevel; start?: string; end?: string; visibleColumns?: Record<string, boolean>; canUseFeature?: (name: string) => boolean; canEditRecords?: boolean }) {
  const featureAccessRef = useRef(canUseFeature);
  featureAccessRef.current = canUseFeature;
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const canNow = useCallback((name: string) => mountedRef.current && featureAccessRef.current?.("meta") !== false && featureAccessRef.current?.(name) !== false, []);
  const canMeta = canUseFeature?.("meta") !== false;
  const canColumns = canMeta && canUseFeature?.("columns") !== false;
  const canHierarchy = canMeta && canUseFeature?.("hierarchy") !== false;
  const canPreview = canHierarchy && canUseFeature?.("preview") !== false;
  const defaultVisibleColumns = useMemo(() => ({
    name: true,
    type: false,
    purchase_value: true,
    cpa: true,
    ctr: true,
    cpc: false,
    impressions: false,
    budget: false,
    delivery: true,
    frequency: false,
    audience: false,
    ad_creative: false,
    landing_page: false,
    channel: false,
    ad_spend: true,
    ad_views: false,
    ad_clicks: false,
    ad_purchases: true,
    ad_roas: true,
    ad_likes: false,
    ad_shares: false,
  }), []);

  const [views, setViews] = useState(() => {
    const initial = { search: "", status: "all" as "all" | "active" | "paused", sortBy: "spend", sortDesc: true, page: 1, pageSize: 50 };
    return {
      campaigns: { ...initial, columns: { ...defaultVisibleColumns, ...visibleColumns } as Record<string, boolean> },
      adsets: { ...initial, columns: { ...defaultVisibleColumns } as Record<string, boolean> },
      ads: { ...initial, columns: { ...defaultVisibleColumns } as Record<string, boolean> },
    };
  });
  const view = views[level];
  const { search: campaignSearch, status: statusFilter, sortBy, sortDesc, columns: activeVisibleColumns } = view;
  const updateView = (patch: Partial<typeof view>) => setViews(previous => ({ ...previous, [level]: { ...previous[level], ...patch } }));
  const levelLabel = LEVEL_LABELS[level];
  const entityLabel = level === "campaigns" ? "Campaign" : level === "adsets" ? "Ad set" : "Ad";
  const columnLabels: Record<string, string> = { name: entityLabel, type: "Type", delivery: "Status", ad_spend: "Spend", purchase_value: "Meta purchase value", ad_purchases: "Purchases", ad_roas: "ROAS", cpa: "CPA", ctr: "CTR", ad_creative: "Ad / Creative", landing_page: "Landing Page", channel: "Placement / Position", ad_views: "Views", ad_likes: "Likes", ad_shares: "Shares", ad_clicks: "Clicks", cpc: "CPC", impressions: "Impressions", budget: "Budget", frequency: "Freq", audience: "Audience" };
  const [savedHeaderNames, setSavedHeaderNames] = useState<{ level: ReportingLevel; names: Record<string, string> } | null>(null);
  const headerNames = savedHeaderNames?.level === level ? savedHeaderNames.names : {};
  const receiveHeaderNames = useCallback((names: Record<string, string>) => setSavedHeaderNames({ level, names }), [level]);
  const columnKeys = Object.keys(columnLabels);
  const [columnOrders, setColumnOrders] = useUserPreferenceState<Partial<Record<ReportingLevel, string[]>>>("ads.metaColumnOrders", {});
  const [deletedByLevel, setDeletedByLevel] = useUserPreferenceState<Partial<Record<ReportingLevel, string[]>>>("ads.metaDeletedColumns", () => ({
    campaigns: loadUserPreference<string[]>("deleted-columns:ads-meta", []),
    adsets: loadUserPreference<string[]>("deleted-columns:ads-meta-adsets", []),
    ads: loadUserPreference<string[]>("deleted-columns:ads-meta-ads", []),
  }));
  const deletedKeys = deletedByLevel[level] || [];
  const orderedKeys = normalizeColumnOrder(columnKeys, columnOrders[level] || []);
  const renderedKeys = columnKeys.filter(key => activeVisibleColumns[key] && !deletedKeys.includes(key));
  const visibleKeys = orderedKeys.filter(key => renderedKeys.includes(key));
  const visibleColCount = visibleKeys.length || 1;
  const effectiveVisibility = Object.fromEntries(renderedKeys.map(key => [key, true]));
  const pinOptions = canColumns ? visibleKeys.map(key => ({ key, label: columnLabels[key] })) : [];
  const pins = useTableColumnPins("ads.metaColumnPins", level, pinOptions);
  const rowProps = { ...pins.rowProps, columnKeys: renderedKeys, visibleKeys, order: visibleKeys };
  const keyForLabel = (label: string) => columnKeys.find(key => columnLabels[key] === label) ?? label;
  const toggleColumn = (key: string) => {
    if (canNow("columns")) updateView({ columns: toggleColumnVisibility(effectiveVisibility, columnKeys.filter(item => !deletedKeys.includes(item)), key, Object.fromEntries(columnKeys.map(item => [item, false]))) });
  };
  const setDeleted = (keys: string[]) => setDeletedByLevel(previous => ({ ...previous, [level]: keys }));
  const [selectedRecord, setSelectedRecord] = useState<MetaRecordSelection | null>(null);
  // Ads Department opens on the audit-style view (the Audit Template's health layout); the classic report stays one click away.
  const [auditView, setAuditView] = useState<"health" | "classic">("health");
  const selectedAdKey = selectedRecord?.level === "ad" ? selectedRecord.key : null;
  const [showIdlePlacements, setShowIdlePlacements] = useState(false);
  const detailsTriggerRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const [lightboxMedia, setLightboxMedia] = useState<{ url: string; type: "html" | "video" | "image"; title?: string; fallbackUrl?: string } | null>(null);
  const [previewLoadingAdId, setPreviewLoadingAdId] = useState<string | null>(null);
  const [fetchMetaAdPreview] = useLazyGetMetaAdPreviewQuery();
  const previewRequestRef = useRef<ReturnType<typeof fetchMetaAdPreview> | null>(null);
  const cancelPreview = useCallback(() => {
    previewRequestRef.current?.unsubscribe();
    previewRequestRef.current?.abort();
    previewRequestRef.current = null;
    setLightboxMedia(null);
    setPreviewLoadingAdId(null);
  }, []);
  const closeDetails = useCallback(() => {
    cancelPreview();
    setSelectedRecord(null);
    if (detailsTriggerRef.current?.isConnected) detailsTriggerRef.current.focus();
    else searchRef.current?.focus();
  }, [cancelPreview]);
  const selectRecord = (next: MetaRecordSelection) => {
    if (!canNow("hierarchy")) return;
    cancelPreview(); setSelectedRecord(next); setShowIdlePlacements(false);
  };
  const navigate = (row: HierarchyRow, trigger: HTMLElement) => {
    if (!canNow("hierarchy")) return;
    detailsTriggerRef.current = trigger;
    selectRecord({ level: level === "campaigns" ? "campaign" : level === "adsets" ? "adset" : "ad", key: row.key });
  };
  useEffect(() => {
    cancelPreview(); setSelectedRecord(null);
    setViews(previous => ({
      campaigns: { ...previous.campaigns, page: 1 },
      adsets: { ...previous.adsets, page: 1 },
      ads: { ...previous.ads, page: 1 },
    }));
  }, [start, end, cancelPreview]);
  useEffect(() => {
    if (!canHierarchy) setSelectedRecord(null);
    if (!canPreview) cancelPreview();
  }, [canHierarchy, canPreview, cancelPreview]);
  useEffect(() => () => {
    previewRequestRef.current?.unsubscribe(); previewRequestRef.current?.abort();
  }, []);
  const { currentData: summaryData, isFetching: summaryFetching, isError: summaryFailed, refetch: refetchSummary } = useGetMetaGalleryQuery({ start, end, summary: true }, { skip: !canMeta });
  const needsDetails = canHierarchy && (selectedAdKey !== null || activeVisibleColumns.ad_likes || activeVisibleColumns.ad_shares);
  const { currentData: detailedData, isFetching: detailsFetching, isError: detailsFailed, refetch: refetchDetails } = useGetMetaGalleryQuery({ start, end }, { skip: !canMeta || !needsDetails });
  const needsPlacements = canHierarchy && (selectedAdKey !== null || activeVisibleColumns.channel);
  const { currentData: placementData, isFetching: placementsFetching, isError: placementsFailed, refetch: refetchPlacements } = useGetMetaPlacementsQuery({ start, end }, { skip: !canMeta || !needsPlacements });
  const placementsLoading = placementsFetching && !placementData;
  const galleryFetching = summaryFetching || detailsFetching;
  const galleryFailed = !summaryData && summaryFailed;
  const refetchGallery = () => { refetchSummary(); if (needsDetails) refetchDetails(); };
  const galleryAds = useMemo(() => {
    const details = new Map<string, any>((detailedData?.ads ?? []).map((ad: any) => [String(ad.id), ad]));
    return (summaryData?.ads ?? []).map((ad: any) => {
      const detail = details.get(String(ad.id));
      // Totals come from the unsplit report; detail breakdowns can double-count reach.
      const merged = detail ? { ...ad, thumbnail_url: detail.thumbnail_url || ad.thumbnail_url, thumbnail_source: detail.thumbnail_source || ad.thumbnail_source,
        image_url: detail.image_url || ad.image_url, video_url: detail.video_url || ad.video_url, creative_format: detail.creative_format || ad.creative_format,
        landing_page_url: detail.landing_page_url || ad.landing_page_url, post_engagement: detail.post_engagement } : ad;
      return { ...attachPlacements(merged, placementData?.placements_by_ad, placementsLoading), _retryPlacements: placementsFailed ? refetchPlacements : undefined,
        _engagementUnavailable: !detail?.post_engagement || detail.post_engagement.permission_denied || detailsFailed };
    });
  }, [summaryData, detailedData, placementData, placementsLoading, placementsFailed, refetchPlacements, detailsFailed]);

  const openAdPreview = useCallback(async (ad: any) => {
    if (!ad?.id || !canNow("preview") || !canNow("hierarchy")) return;
    setPreviewLoadingAdId(ad.id);
    let request: ReturnType<typeof fetchMetaAdPreview> | null = null;
    try {
      previewRequestRef.current?.unsubscribe();
      request = fetchMetaAdPreview({ adId: ad.id });
      previewRequestRef.current = request;
      const result: any = await request.unwrap();
      if (previewRequestRef.current !== request || !canNow("preview") || !canNow("hierarchy")) return;
      if (result?.html) { setLightboxMedia({ url: result.html, type: "html", title: ad.name }); return; }
    } catch (e) { console.error(e); } finally { if (mountedRef.current && previewRequestRef.current === request) setPreviewLoadingAdId(null); }
    if (!request || previewRequestRef.current !== request || !canNow("preview") || !canNow("hierarchy")) return;
    const fb = ad.video_url || ad.image_url || ad.thumbnail_url || "";
    if (fb) setLightboxMedia({ url: fb, type: ad.video_url ? "video" : "image", title: ad.name, fallbackUrl: ad.thumbnail_url });
  }, [fetchMetaAdPreview, canNow]);

  const handleSort = (field: string) => updateView({ sortBy: field,
    sortDesc: sortBy === field ? !sortDesc : !["name", "type", "delivery", "audience"].includes(field), page: 1 });

  const renderHeader = (label: string, field: string, align: "left" | "right" = "left") => {
    const active = sortBy === field;
    return (
      <th
        data-column-label={label}
        aria-sort={active ? sortDesc ? "descending" : "ascending" : "none"}
        className={`${PRODUCT_TABLE_HEADER_CELL} cursor-pointer select-none group ${field === "name" ? "border-r border-dark-border" : ""}`}
      >
        <span className={`${PRODUCT_TABLE_HEADER_PILL} transition-colors ${active ? "border-indigo-400/50 bg-indigo-500/20" : ""}`}>
        <button type="button" aria-label={`Sort by ${headerNames[label] || label}`} onClick={event => { event.stopPropagation(); handleSort(field); }} className="inline-flex items-center gap-1 bg-transparent text-inherit">
          {headerNames[label] || label}
          {active ? (
            sortDesc ? <ArrowDown size={10} className="shrink-0" /> : <ArrowUp size={10} className="shrink-0" />
          ) : (
            <ArrowUpDown size={10} className="opacity-20 group-hover:opacity-60 transition-opacity shrink-0" />
          )}
        </button>
        </span>
      </th>
    );
  };

  const { currentData: ov, isFetching: overviewFetching, isError: e1, error: err1 } = useGetMetaOverviewQuery({ start, end }, { skip: !canMeta });
  const prevRange = start && end ? previousPeriod(start, end) : { start: "", end: "" };
  const { currentData: prevOv, isFetching: comparisonFetching, isError: comparisonFailed, refetch: retryComparison } = useGetMetaOverviewQuery(prevRange, { skip: !canMeta || !start || !end });
  const rangeDays = start && end ? Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1 : 0;
  const currency: string | null = ov?.account?.currency ?? null;
  const prevKpis = prevOv ? overviewKpis(prevOv) : null;
  const { currentData: tr, isFetching: trendFetching, isError: trendFailed, refetch: retryTrend } = useGetMetaTrendQuery({ start, end }, { skip: !canMeta });
  const { currentData: br, isFetching: breakdownFetching, isError: breakdownFailed, refetch: retryBreakdowns } = useGetMetaBreakdownsQuery({ start, end }, { skip: !canMeta });
  // Supplementary reports must not block available campaign totals.
  const loading = overviewFetching && !ov;
  const metaError = e1 && !ov ? err1 : null;
  const kpiValues = useMemo(() => overviewKpis(ov), [ov]);
  // Frequency warning from campaigns
  const fatigued = useMemo(() =>
    (ov?.campaigns ?? []).filter((c: any) => parseFloat(c.frequency) > 3.5),
  [ov]);

  const hierarchy = useMemo(() => buildMetaHierarchy(ov?.campaigns ?? [], galleryAds), [ov?.campaigns, galleryAds]);
  const selectedAd = canHierarchy ? hierarchy.ads.find(row => row.key === selectedAdKey) : undefined;
  const scopedRows = level === "campaigns" ? hierarchy.campaigns.filter(row => Number(row.spend) > 0) : level === "adsets" ? hierarchy.adSets : hierarchy.ads;
  const tableLoading = level !== "campaigns" && summaryFetching && !summaryData;
  const sortedRows = useMemo(() => {
    const query = campaignSearch.trim().toLowerCase();
    const rows = scopedRows.filter(row => {
      const status = String(row.effective_status || "UNKNOWN").toUpperCase();
      return String(row.name || "").toLowerCase().includes(query) && (statusFilter === "all" || (statusFilter === "active"
        ? ["ACTIVE", "IN_PROCESS"].includes(status) : ["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"].includes(status)));
    });
    const value = (row: HierarchyRow): string | number | null => {
      if (sortBy === "name") return row.name || "";
      if (sortBy === "type") return level === "campaigns" ? classifyCampaign(row.name).type : entityLabel;
      if (sortBy === "delivery") return row.effective_status || "UNKNOWN";
      if (sortBy === "budget") return Number(row.daily_budget || row.lifetime_budget || 0);
      if (sortBy === "audience") return audienceBadge(row)?.label || "";
      const field = ({ ad_views: "video_views", ad_likes: "likes", ad_shares: "shares" } as Record<string, string>)[sortBy] || sortBy;
      return row[field] == null ? null : Number(row[field]);
    };
    return rows.sort((a, b) => {
      const av = value(a), bv = value(b);
      if (av == null) return bv == null ? 0 : 1;
      if (bv == null) return -1;
      const order = typeof av === "string" && typeof bv === "string" ? av.localeCompare(bv) : Number(av) - Number(bv);
      return sortDesc ? -order : order;
    });
  }, [scopedRows, campaignSearch, statusFilter, sortBy, sortDesc, level, entityLabel]);
  const totalPages = Math.max(1, Math.ceil(sortedRows.length / view.pageSize));
  const page = Math.min(view.page, totalPages);
  const pageRows = sortedRows.slice((page - 1) * view.pageSize, page * view.pageSize);
  useEffect(() => {
    if (view.page > totalPages) setViews(previous => ({ ...previous, [level]: { ...previous[level], page: totalPages } }));
  }, [level, view.page, totalPages]);
  useEffect(() => { tableScrollRef.current?.scrollTo({ top: 0 }); }, [level, page, view.pageSize, campaignSearch, statusFilter, sortBy, sortDesc]);
  const popupNode = selectedRecord ? (selectedRecord.level === "campaign" ? hierarchy.campaigns : selectedRecord.level === "adset" ? hierarchy.adSets : hierarchy.ads).find(row => row.key === selectedRecord.key) : undefined;
  const modalSiblings = selectedRecord?.level === (level === "campaigns" ? "campaign" : level === "adsets" ? "adset" : "ad") ? sortedRows
    : selectedRecord?.level === "campaign" ? hierarchy.campaigns.filter(row => Number(row.spend) > 0)
    : selectedRecord?.level === "adset" ? hierarchy.adSets.filter(row => row.campaignKey === popupNode?.campaignKey)
    : hierarchy.ads.filter(row => row.adSetKey === popupNode?.adSetKey);
  useEffect(() => {
    if (!selectedRecord || summaryFetching || overviewFetching) return;
    const rows = selectedRecord.level === "campaign" ? hierarchy.campaigns : selectedRecord.level === "adset" ? hierarchy.adSets : hierarchy.ads;
    if ((selectedRecord.level === "campaign" || summaryData) && !rows.some(row => row.key === selectedRecord.key)) closeDetails();
  }, [summaryData, summaryFetching, overviewFetching, hierarchy, selectedRecord, closeDetails]);

  if (!canMeta) return <PageLoadingBoundary skeletonKey="ads" name="Ads" loading={canMeta && loading && !ov} error={!!metaError && !ov} scope="local" contentOnly tab="meta">
<div className="p-5 text-xs text-dark-text3">The Ads view is not enabled for your account.</div>
</PageLoadingBoundary>;

  if (loading) {
    return (
      <PageLoadingBoundary skeletonKey="ads" name="Ads" loading={canMeta && loading && !ov} error={!!metaError && !ov} scope="local" contentOnly tab="meta">
<BodySkeleton name="Meta Overview" kind="table" labels={["Campaign","Spend","Impressions","Clicks","Purchases","ROAS"]} rows={4} />
</PageLoadingBoundary>
    );
  }

  if (metaError) {
    return (
      <PageLoadingBoundary skeletonKey="ads" name="Ads" loading={canMeta && loading && !ov} error={!!metaError && !ov} scope="local" contentOnly tab="meta">
<div className="card border-red-500/30 bg-red-500/5 text-red-300 text-xs flex items-start gap-2">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
        <div>
          <div className="font-semibold">Meta Ads data unavailable</div>
          <div className="mt-1 text-red-200/80">
            {(metaError as any)?.data?.detail || "Failed to load Meta Ads API data"}
          </div>
        </div>
      </div>
</PageLoadingBoundary>
    );
  }

  return (
    <PageLoadingBoundary skeletonKey="ads" name="Ads" loading={canMeta && loading && !ov} error={!!metaError && !ov} scope="local" contentOnly tab="meta">
<div className="ads-overview space-y-4 mt-1">
      {auditView === "health" && (
        <MetaHealth level={level} rows={scopedRows} currency={currency} fetchedAt={null} refreshing={overviewFetching || summaryFetching}
          onRefresh={() => { void refetchSummary(); }}
          onOpen={row => navigate(row, document.body)}
          headerActions={null} />
      )}
      <div className="space-y-4" hidden={auditView === "health"}>
      {auditView === "classic" && <div className="flex justify-end">null</div>}
      {galleryFailed && <div role="alert" className="text-xs text-amber-600">Campaign totals are available, but ad details could not load. <button type="button" disabled={galleryFetching} onClick={() => refetchGallery()} className="underline disabled:opacity-50">{galleryFetching ? "Retrying…" : "Retry ad details"}</button></div>}
      {(detailedData?.warnings ?? summaryData?.warnings ?? []).map((warning: string) => <div key={warning} role="status" className="text-xs text-amber-600">{warning}</div>)}
      {summaryData && needsDetails && detailsFailed && <div role="alert" className="text-xs text-amber-600">Ad totals are available, but creative and engagement details could not load. <button type="button" onClick={() => refetchDetails()} className="underline">Retry creative details</button></div>}

      {/* -- Fatigue alert banner ------------------------------ */}
      {fatigued.length > 0 && (
        <div className="flex items-start gap-3 bg-amber-500/5 border border-amber-500/25 rounded-xl px-4 py-3">
          <AlertTriangle size={14} className="text-amber-400 mt-0.5 shrink-0" />
          <div>
            <div className="text-[11px] font-bold text-amber-300">
              {fatigued.length} Campaign{fatigued.length > 1 ? "s" : ""} with Ad Fatigue (Frequency &gt; 3.5x)
            </div>
            <div className="text-[10px] text-dark-text3 mt-0.5">
              {fatigued.map((c: any) => `${c.name} (${parseFloat(c.frequency).toFixed(1)}x)`).join(" - ")}
            </div>
          </div>
        </div>
      )}

      {/* -- KPI tiles ---------------------------------------- */}
      {(() => {
        const renderTile = (t: Tile, withDelta: boolean) => {
          const Icon = t.icon;
          const val = kpiValues[t.key];
          const pct = withDelta && prevKpis ? percentChange(val, prevKpis[t.key]) : null;
          return (
            <div key={t.key} data-kpi={t.key} role="group" aria-label={t.label} className="ads-summary-card flex min-w-0 items-center gap-3 rounded-xl border border-dark-border bg-dark-bg2 px-4 py-3.5 text-left shadow-sm">
              <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-lg ${kpiIconTone[t.accent]}`}><Icon size={22} aria-hidden="true" /></span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-dark-text" title={t.description ?? t.label}>{t.label}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1">
                  <span className="min-w-0 text-xl font-bold leading-tight tabular-nums tracking-tight text-dark-text">{val == null ? "—" : t.fmt(val, currency)}</span>
                  {withDelta && prevKpis && pct !== null && <DeltaBadge current={val} previous={prevKpis[t.key]} invert={t.invert} />}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-dark-text2" title={withDelta ? `${comparisonLabel(rangeDays)}: ${prevRange.start} to ${prevRange.end}` : undefined}>{withDelta ? comparisonLabel(rangeDays) : "This period"}</div>
              </div>
            </div>
          );
        };
        return (
          <div className="space-y-2">
            <div className="ads-summary-scroll" role="region" aria-label="Ads summary metrics">
              <div className="ads-summary-row grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">{[...primaryTiles, ...moreTiles].map((t, index) => renderTile(t, index < primaryTiles.length))}</div>
            </div>
            {comparisonFetching && !prevOv && <p role="status" className="text-[11px] text-dark-text3">Loading previous-period comparison…</p>}
            {comparisonFailed && <p role="alert" className="text-[11px] text-amber-700 dark:text-amber-300">Previous-period comparison could not refresh. <button type="button" onClick={() => retryComparison()} className="underline">Retry comparison</button></p>}
          </div>
        );
      })()}

      {ov?.campaigns && (
        <PC.Provider key={level} panelKey={level === "campaigns" ? "ads" : `ads.${level}`} allowCustom={canColumns}>
        <div className="ads-report-controls mb-3 flex flex-wrap items-center justify-start gap-2">
          <div className="ads-report-filters flex max-w-full flex-wrap items-center justify-start gap-2">
            <label className="ads-report-search relative block max-w-full">
              <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" aria-hidden="true" />
              <input ref={searchRef} type="search" aria-label={`Search ${levelLabel.toLowerCase()}`} value={campaignSearch} onChange={event => updateView({ search: event.target.value, page: 1 })} placeholder={`Search ${levelLabel.toLowerCase()}...`} className="input-field h-9 w-full pl-7 text-xs" />
            </label>
            <ProductSelect value={statusFilter} aria-label="Delivery filter" onChange={event => updateView({ status: event.target.value as "all" | "active" | "paused", page: 1 })} className="ads-status-filter input-field h-9 w-[140px] text-xs">
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
            </ProductSelect>
          </div>
        </div>
        <section className="ads-report ads-panel min-w-0 rounded-xl border border-dark-border bg-dark-bg2 p-4" aria-label="Campaign performance">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-xs font-semibold text-dark-text">Campaign Performance</h3>
            {canColumns && <AdsTableToolbar><div className="flex flex-wrap items-center gap-2">
              <PinnedColumnsDropdown key={level} {...pins.menuProps} />
              <PC.MasterToolbar native={{
                columns: orderedKeys.filter(key => !deletedKeys.includes(key)).map(key => columnLabels[key]),
                visibleColumns: visibleKeys.map(key => columnLabels[key]),
                lockedColumns: visibleKeys.length === 1 ? [columnLabels[visibleKeys[0]]] : [],
                onToggleColumn: label => toggleColumn(keyForLabel(label)),
                onShowAll: () => { if (canNow("columns")) updateView({ columns: Object.fromEntries(columnKeys.map(key => [key, true])) }); },
                onReset: () => {
                  if (!canNow("columns")) return;
                  updateView({ columns: { ...defaultVisibleColumns, ...(level === "campaigns" ? visibleColumns : {}) } });
                  setColumnOrders(previous => ({ ...previous, [level]: [] }));
                  setDeleted([]);
                  pins.menuProps.onClear();
                },
                onReorder: (source, target) => {
                  if (canNow("columns")) setColumnOrders(previous => ({ ...previous, [level]: moveColumnOrder(normalizeColumnOrder(columnKeys, previous[level] || []), keyForLabel(source), keyForLabel(target)) }));
                },
                canDeleteColumn: label => !(visibleKeys.length === 1 && visibleKeys[0] === keyForLabel(label)),
                onDeleteColumn: label => {
                  const key = keyForLabel(label);
                  if (canNow("columns") && !(visibleKeys.length === 1 && visibleKeys[0] === key)) setDeleted([...deletedKeys, key]);
                },
                deletedColumns: deletedKeys.filter(key => columnLabels[key]).map(key => columnLabels[key]),
                onRestoreColumn: label => {
                  const key = keyForLabel(label);
                  if (!canNow("columns")) return;
                  setDeleted(deletedKeys.filter(item => item !== key));
                  updateView({ columns: { ...activeVisibleColumns, [key]: true } });
                },
              }} />
            </div></AdsTableToolbar>}
          </div>
          <div id="meta-performance-panel">

            <div className="ads-report-layout min-w-0">
              <div className="min-w-0">
                <div className="ads-report-table flex min-h-0 max-h-[calc(100vh-230px)] flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
                <div ref={tableScrollRef} className="ads-report-scroll min-h-0 flex-1 overflow-auto">
                  <ColorableTable key={level} id={level === "campaigns" ? "MetaOverviewTab-1" : `MetaOverviewTab-${level}`} className="ads-performance-table" onHeaderNamesChange={receiveHeaderNames} retiredDefaultColors={META_LEGACY_TABLE_COLORS} canConfigure={canColumns} colorMarkedValues><table className="w-max min-w-full table-fixed border-separate border-spacing-0 text-xs" aria-label={`${levelLabel} performance`}>
                    <thead className="sticky top-0 z-20 bg-dark-bg2"><PinnedTableRow {...rowProps} className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                      {effectiveVisibility.name && renderHeader(entityLabel, "name", "left")}
                      {effectiveVisibility.type && renderHeader("Type", "type", "left")}
                      {effectiveVisibility.delivery && renderHeader("Status", "delivery", "left")}
                      {effectiveVisibility.ad_spend && renderHeader("Spend", "spend", "right")}
                      {effectiveVisibility.purchase_value && renderHeader("Meta purchase value", "purchase_value", "right")}
                      {effectiveVisibility.ad_purchases && renderHeader("Purchases", "purchases", "right")}
                      {effectiveVisibility.ad_roas && renderHeader("ROAS", "roas", "right")}
                      {effectiveVisibility.cpa && renderHeader("CPA", "cpa", "right")}
                      {effectiveVisibility.ctr && renderHeader("CTR", "ctr", "right")}
                      {effectiveVisibility.ad_creative && <th className="whitespace-nowrap px-2 py-2.5 text-left text-[10px]">Ad / Creative</th>}
                      {effectiveVisibility.landing_page && <th className="whitespace-nowrap px-2 py-2.5 text-left text-[10px]">Landing Page</th>}
                      {effectiveVisibility.channel && <th className="whitespace-nowrap px-2 py-2.5 text-left text-[10px]">Placement / Position</th>}
                      {effectiveVisibility.ad_views && renderHeader("Views", "ad_views", "right")}
                      {effectiveVisibility.ad_likes && renderHeader("Likes", "ad_likes", "right")}
                      {effectiveVisibility.ad_shares && renderHeader("Shares", "ad_shares", "right")}
                      {effectiveVisibility.ad_clicks && renderHeader("Clicks", "clicks", "right")}
                      {effectiveVisibility.cpc && renderHeader("CPC", "cpc", "right")}
                      {effectiveVisibility.impressions && renderHeader("Impressions", "impressions", "right")}
                      {effectiveVisibility.budget && renderHeader("Budget", "budget", "right")}
                      {effectiveVisibility.frequency && renderHeader("Freq", "frequency", "right")}
                      {effectiveVisibility.audience && renderHeader("Audience", "audience", "right")}
                      <PC.Headers />
                    </PinnedTableRow></thead>
                    <tbody>
                      {pageRows.map(row => {
                        const nodeLevel = level === "campaigns" ? "campaign" : level === "adsets" ? "adset" : "ad";
                        const selected = row.key === selectedRecord?.key && selectedRecord?.level === nodeLevel;
                        const adCountLabel = `${row.adCount} ${row.adCount === 1 ? "ad" : "ads"}`;
                        const context = level === "campaigns" ? summaryData ? `${row.adSetCount} ${row.adSetCount === 1 ? "ad set" : "ad sets"} · ${adCountLabel}` : "" : level === "adsets" ? `${row.campaign_name} · ${adCountLabel}` : `${row.campaign_name} · ${row.adset_name}`;
                        return <PinnedTableRow {...rowProps} key={row.key} data-report-level={level} aria-selected={selected} tabIndex={!effectiveVisibility.name && canHierarchy ? 0 : undefined} aria-label={!effectiveVisibility.name ? `${entityLabel} ${row.name}` : undefined} onClick={event => { if (!effectiveVisibility.name) navigate(row, event.currentTarget); }} onKeyDown={event => { if (!effectiveVisibility.name && event.target === event.currentTarget && ["Enter", " "].includes(event.key)) { event.preventDefault(); navigate(row, event.currentTarget); } }} className={`group h-[52px] border-b border-dark-border/50 transition-colors hover:bg-dark-bg3/50 [&>td]:align-middle [&>td]:text-center [&>td]:border-b [&>td]:border-b-dark-border/50 ${selected ? "bg-indigo-500/5" : ""}`}>
                          {effectiveVisibility.name && <td data-align="name" className="w-[240px] min-w-[200px] max-w-[280px] border-r border-dark-border bg-dark-bg2 px-3 py-1.5">
                            <div className={level === "ads" && canPreview ? "ads-ad-name grid w-full grid-cols-[36px_minmax(0,1fr)] items-center gap-2.5" : "flex w-full min-w-0 flex-col items-center justify-center gap-1"}>
                              {level === "ads" && canPreview && <span data-ad-thumbnail aria-hidden="true" className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-dark-border bg-dark-bg3 text-dark-text3">
                                <ImageIcon size={16} />
                                {row.thumbnail_url && <img key={row.thumbnail_url} src={row.thumbnail_url} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} className="absolute inset-0 h-full w-full bg-dark-bg2 object-cover" />}
                              </span>}
                              <div className="flex min-w-0 max-w-full flex-col items-center gap-1">
                                <div className="flex max-w-full items-center justify-center gap-1">
                                  <button type="button" aria-label={row.name} disabled={!canHierarchy} onClick={event => navigate(row, event.currentTarget)} title={`${row.name}${context ? ` - ${context}` : ""}`} className="min-w-0 max-w-full rounded-md text-center text-slate-800 transition-colors hover:text-indigo-600 disabled:cursor-default dark:text-dark-text dark:hover:text-indigo-300">
                                    <span data-cell-value className="block max-w-full text-center text-[13px] font-semibold leading-5 tracking-tight"><span className="block min-w-0 truncate">{row.name}</span></span>
                                  </button>
                                  {level === "campaigns" && row.account_id && <a href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${encodeURIComponent(row.account_id)}&selected_campaign_ids=${encodeURIComponent(row.id || "")}${start && end ? `&insights_date=${start}_${end}` : ""}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-indigo-400/80 hover:bg-indigo-500/10 hover:text-indigo-500" aria-label={`Open ${row.name} in Meta Ads Manager`}><ExternalLink size={12} /></a>}
                                </div>
                                <div className="flex max-w-full flex-nowrap items-center justify-center gap-1 text-[10px] leading-4 text-dark-text3">
                                  {level === "campaigns" && campaignSignals({ spend: row.spend, purchases: row.purchases, purchase_value: row.purchase_value, ctr: row.ctr, frequency: row.frequency }, currency).map(signal => <span key={signal.text} className={`table-value-pill shrink-0 uppercase tracking-wide ${SIGNAL_TONE_STYLE[signal.tone]}`} title={signal.tooltip}>{signal.text}</span>)}
                                  {level !== "campaigns" && context && <span className="max-w-[260px] truncate" title={context}>{context}</span>}
                                </div>
                              </div>
                            </div>
                          </td>}
                          {effectiveVisibility.type && <td data-align="description" className="px-2 py-2"><span data-cell-value className={`table-value-pill whitespace-nowrap uppercase tracking-wide ${level === "campaigns" ? classifyCampaign(row.name).color : "border-indigo-600 bg-indigo-600 text-white"}`}>{level === "campaigns" ? classifyCampaign(row.name).type : entityLabel}</span></td>}
                          {MetricCells({ currency, vc: effectiveVisibility, node: row, level: nodeLevel, campaignName: row.campaign_name, adSetName: row.adset_name })}
                          <PC.Cells rowId={row.id ? level === "campaigns" ? String(row.id) : row.key : null} />
                        </PinnedTableRow>;
                      })}
                      {!sortedRows.length && <tr><PC.Span><td colSpan={visibleColCount} className="px-4 py-8 text-center text-xs text-dark-text3">
                        {tableLoading ? <span role="status">Loading {levelLabel.toLowerCase()}...</span> : level !== "campaigns" && galleryFailed ? <span role="alert">Ad report could not load. <button type="button" onClick={() => refetchSummary()} className="text-indigo-500 underline">Retry ad report</button></span> : campaignSearch || statusFilter !== "all" ? `No ${levelLabel.toLowerCase()} match your search and status filters.` : `No ${levelLabel.toLowerCase()} found for this scope and date range.`}
                      </td></PC.Span></tr>}
                    </tbody>
                  </table></ColorableTable>
                </div>
                <div role="navigation" aria-label={`${levelLabel} pagination`} className="ads-report-pagination shrink-0 [&>div>div:last-child]:min-w-0 [&>div>div:last-child]:max-w-full [&>div>div:last-child]:flex-wrap">
                  <ProductTablePagination page={page} totalPages={totalPages} pageSize={view.pageSize} totalCount={sortedRows.length}
                    noun={levelLabel.toLowerCase()} onPageChange={next => updateView({ page: next })}
                    pageSizeControl={<ProductSelect value={view.pageSize} onChange={event => updateView({ pageSize: Number(event.target.value), page: 1 })} aria-label="Rows per page" className="input-field mr-1 h-8 py-0 text-[10px]">
                      {[50, 100, 250, 500, 1000].map(size => <option key={size} value={size}>{size}/page</option>)}
                    </ProductSelect>} />
                </div>
                </div>
                {level === "adsets" && scopedRows.some(row => row.effective_status === "UNKNOWN") && <p className="mt-1 text-[10px] text-dark-text3">Ad-set delivery status is not reported by this report. Active and Paused include reported statuses only.</p>}
              </div>

            </div>
          </div>
        </section>
        </PC.Provider>
      )}

      {/* -- Daily trend chart -------------------------------- */}
      {trendFetching && !tr && <p role="status" className="text-xs text-dark-text3">Loading daily performance…</p>}
      {trendFailed && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">Daily performance could not refresh. <button type="button" onClick={() => retryTrend()} className="underline">Retry daily performance</button></p>}
      {breakdownFetching && !br && <p role="status" className="text-xs text-dark-text3">Loading platform and audience reports…</p>}
      {breakdownFailed && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">Breakdown reports could not refresh. <button type="button" onClick={() => retryBreakdowns()} className="underline">Retry breakdown reports</button></p>}
      {tr?.series && (
        <div className="ads-panel bg-dark-bg2 border border-dark-border rounded-xl p-4">
          <h3 className="text-xs font-semibold text-dark-text mb-3">Daily Spend &amp; Purchases</h3>
          <ResponsiveContainer width="100%" height={200}>
            <ComposedChart data={tr.series}>
              <XAxis dataKey="date" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickFormatter={(v: string) => v.slice(5)} />
              <YAxis yAxisId="left" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} tickFormatter={(v: number) => formatMoney(v, false, currency)} />
              <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10, fill: "rgb(var(--chart-axis))" }} />
              <Tooltip
                contentStyle={chartTheme.tooltipContentStyle}
                labelStyle={chartTheme.tooltipLabelStyle}
              />
              <Bar yAxisId="left" dataKey="spend" fill="#6366f1" radius={[2, 2, 0, 0]} name={currency ? `Spend (${currency})` : "Spend"} opacity={0.85} />
              <Line yAxisId="right" dataKey="purchases" stroke="#34d399" strokeWidth={2} name="Purchases" dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* -- 2x2 Breakdown Grid with bar charts --------------- */}
      <div className="ads-breakdowns grid grid-cols-1 gap-4">

        {/* Platform breakdown */}
        {br?.platforms && br.platforms.length > 0 && (
          <div className="ads-panel bg-dark-bg2 border border-dark-border rounded-xl p-4">
            <h3 className="text-xs font-semibold text-dark-text mb-3">Platform Breakdown</h3>
            <div className="flex items-center justify-between text-[9px] text-dark-text3 uppercase font-bold border-b border-dark-border pb-1.5 mb-2 px-2">
              <span className="flex-1">Platform</span>
              <span className="w-16 text-right">Purchases</span>
              <span className="w-10 text-right">ROAS</span>
              <span className="w-16 text-right">Spend</span>
            </div>
            <div className="space-y-1">
              {(() => {
                const maxS = Math.max(...br.platforms.map((p: any) => p.spend), 1);
                return br.platforms.map((p: any) => (
                  <BreakdownBar currency={currency} key={p.platform} label={p.platform} spend={p.spend} purchases={p.purchases} roas={p.roas ?? 0} maxSpend={maxS} />
                ));
              })()}
            </div>
          </div>
        )}

        {/* Device breakdown */}
        {br?.devices && br.devices.length > 0 && (
          <div className="ads-panel bg-dark-bg2 border border-dark-border rounded-xl p-4">
            <h3 className="text-xs font-semibold text-dark-text mb-3">Device Breakdown</h3>
            <div className="flex items-center justify-between text-[9px] text-dark-text3 uppercase font-bold border-b border-dark-border pb-1.5 mb-2 px-2">
              <span className="flex-1">Device</span>
              <span className="w-16 text-right">Purchases</span>
              <span className="w-10 text-right">ROAS</span>
              <span className="w-16 text-right">Spend</span>
            </div>
            <div className="space-y-1">
              {(() => {
                const maxS = Math.max(...br.devices.map((d: any) => d.spend), 1);
                return br.devices.map((d: any) => (
                  <BreakdownBar currency={currency} key={d.device} label={d.device ?? "unknown"} spend={d.spend} purchases={d.purchases} roas={d.roas ?? 0} maxSpend={maxS} />
                ));
              })()}
            </div>
          </div>
        )}

        {/* Placement breakdown */}
        {br?.placements && br.placements.length > 0 && (
          <div className="ads-panel bg-dark-bg2 border border-dark-border rounded-xl p-4">
            <h3 className="text-xs font-semibold text-dark-text mb-3">Placement Breakdown</h3>
            <div className="flex items-center justify-between text-[9px] text-dark-text3 uppercase font-bold border-b border-dark-border pb-1.5 mb-2 px-2">
              <span className="flex-1">Placement</span>
              <span className="w-16 text-right">Purchases</span>
              <span className="w-10 text-right">ROAS</span>
              <span className="w-16 text-right">Spend</span>
            </div>
            <div className="space-y-1 max-h-[240px] overflow-y-auto pr-0.5">
              {(() => {
                const maxS = Math.max(...br.placements.map((p: any) => p.spend), 1);
                return br.placements.map((pl: any) => (
                  <BreakdownBar currency={currency} key={pl.placement} label={pl.placement ?? "unknown"} spend={pl.spend} purchases={pl.purchases} roas={pl.roas ?? 0} maxSpend={maxS} />
                ));
              })()}
            </div>
          </div>
        )}

        {/* Demographics breakdown */}
        {br?.demographics && br.demographics.length > 0 && (
          <div className="ads-panel bg-dark-bg2 border border-dark-border rounded-xl p-4">
            <h3 className="text-xs font-semibold text-dark-text mb-3">Demographics</h3>
            <div className="flex items-center justify-between text-[9px] text-dark-text3 uppercase font-bold border-b border-dark-border pb-1.5 mb-2 px-2">
              <span className="flex-1">Segment</span>
              <span className="w-16 text-right">Purchases</span>
              <span className="w-10 text-right">ROAS</span>
              <span className="w-16 text-right">Spend</span>
            </div>
            <div className="space-y-1 max-h-[240px] overflow-y-auto">
              {(() => {
                const maxS = Math.max(...br.demographics.map((d: any) => d.spend), 1);
                return br.demographics.map((d: any) => (
                  <BreakdownBar
                    currency={currency}
                    key={d.segment}
                    label={d.segment}
                    spend={d.spend}
                    purchases={d.purchases}
                    roas={d.roas ?? 0}
                    maxSpend={maxS}
                    extraLabel="CPA"
                    extraVal={formatMoney(d.purchases > 0 ? d.spend / d.purchases : null, false, currency)}
                    extraColor={currency === "USD" ? (d.cpa ?? 99) < 30 ? "text-emerald-400" : "text-amber-400" : "text-dark-text2"}
                  />
                ));
              })()}
            </div>
          </div>
        )}
      </div>
      </div>

      {selectedRecord && canHierarchy && <Suspense fallback={<p role="status" className="text-xs text-dark-text3">Loading record details...</p>}><MetaRecordModal selection={selectedRecord} hierarchy={hierarchy}
        siblings={modalSiblings} onSelect={selectRecord} onClose={closeDetails}
        canEdit={canEditRecords} canConfigure={canColumns} canPreview={canPreview} currency={currency} start={start} end={end}
        loading={summaryFetching && !summaryData} error={galleryFailed} onRetry={refetchSummary}
        renderCells={(node, recordLevel) => <MetricCells vc={META_RECORD_COLUMNS} node={node} level={recordLevel} currency={currency} campaignName={node.campaign_name} adSetName={node.adset_name} />}
        adDetails={selectedAd && <div aria-label="Ad details" className="ads-details-panel min-w-0 space-y-3 rounded-lg border border-dark-border p-4">
                <p className="mb-3 break-words text-[10px] text-dark-text3">{selectedAd.campaign_name} / {selectedAd.adset_name}</p>
                <StatusPill status={selectedAd.effective_status} />
                {canPreview && <div className="mt-3 space-y-2">
                  {selectedAd.thumbnail_url || selectedAd.image_url ? <img src={selectedAd.image_url || selectedAd.thumbnail_url} alt={`Creative for ${selectedAd.name}`} className="max-h-64 w-full rounded-lg border border-dark-border bg-dark-bg2 object-contain" /> : <p className="rounded-lg border border-dark-border bg-dark-bg2 p-6 text-center text-[11px] text-dark-text3">No creative image available.</p>}
                  <button type="button" disabled={previewLoadingAdId === selectedAd.id || !selectedAd.id} onClick={() => openAdPreview(selectedAd)} className="flex min-h-8 items-center gap-2 rounded-lg border border-indigo-400/40 bg-indigo-500/10 px-3 py-1.5 text-[11px] font-semibold text-indigo-500 disabled:opacity-50 dark:text-indigo-300"><Eye size={13} />{previewLoadingAdId === selectedAd.id ? "Loading preview..." : "Open creative preview"}</button>
                  {selectedAd.thumbnail_source === "catalog" && <p className="text-[10px] text-dark-text3">Catalog sample. Open the Meta preview to see the ad.</p>}
                </div>}
                <div className="mt-4"><h5 className="mb-1 text-[10px] font-semibold text-dark-text3">Landing page</h5>{selectedAd.landing_page_url ? <a href={selectedAd.landing_page_url} target="_blank" rel="noopener noreferrer" className="break-all text-[11px] text-indigo-500 hover:underline dark:text-indigo-300">{selectedAd.landing_page_url}</a> : <p className="text-[11px] text-dark-text3">Not reported</p>}</div>
                {detailsFetching && !detailedData && <p role="status" className="mt-3 text-[10px] text-dark-text3">Loading creative details...</p>}
                <div className="mt-4 border-t border-dark-border pt-3"><h5 className="mb-2 text-[11px] font-semibold text-dark-text">Placement breakdown</h5>
                  {placementsLoading ? <p role="status" className="text-[11px] text-dark-text3">Loading placements...</p> : placementsFailed ? <p role="alert" className="text-[11px] text-amber-600">Placement report could not load. <button type="button" onClick={() => refetchPlacements()} className="underline">Retry placements</button></p> : (() => {
                    const { active, idle } = splitPlacements(selectedAd.placements ?? []);
                    const rows = showIdlePlacements ? [...active, ...idle] : active;
                    return <>
                      {rows.length ? <div className="max-h-[calc(100vh-230px)] overflow-auto rounded-lg border border-dark-border">
                        <ColorableTable id="MetaRecordModal-placements" canConfigure={canColumns} colorMarkedValues>
                        <table className="w-full min-w-max border-separate border-spacing-0 text-xs" aria-label="Ad placements">
                          <thead><tr>{["Placement", "Spend", "Purchases", "ROAS"].map(label => <th key={label} className={PRODUCT_TABLE_HEADER_CELL}><span className={PRODUCT_TABLE_HEADER_PILL}>{label}</span></th>)}</tr></thead>
                          <tbody>{rows.map((placement: any, index: number) => {
                        const metrics = nodeMetrics(placement);
                        return <tr key={`${placement.channel}:${placement.position}:${index}`} className="h-[52px] [&>td]:border-b [&>td]:border-b-dark-border/50">
                          <td className="px-3 py-2 text-dark-text2">{placementLabel(placement.channel, placement.position)}</td>
                          <td className="px-3 py-2 font-semibold tabular-nums text-dark-text2">{formatMoney(placement.spend, true, currency)}</td>
                          <td className="px-3 py-2 tabular-nums text-dark-text2">{placement.purchases ?? "\u2014"}</td>
                          <td className={`px-3 py-2 font-semibold tabular-nums ${roasTextClass(metrics.roas)}`}>{metrics.spend > 0 && placement.purchase_value != null ? `${metrics.roas.toFixed(2)}x` : "\u2014"}</td>
                        </tr>;
                      })}</tbody></table></ColorableTable></div> : <p className="text-[11px] text-dark-text3">No placements with spend in this range.</p>}
                      {idle.length > 0 && <button type="button" onClick={() => setShowIdlePlacements(value => !value)} className="mt-2 text-[10px] text-indigo-500 hover:underline dark:text-indigo-300">{showIdlePlacements ? "Hide placements with no spend" : `Show ${idle.length} placements with no spend`}</button>}
                    </>;
                  })()}
                </div>

          {lightboxMedia && canPreview && <div aria-label="Creative preview" className="mt-4 border-t border-dark-border pt-3">
            <button type="button" onClick={cancelPreview} className="text-xs text-indigo-500 underline">Close creative preview</button>
          <div className="p-3">
            <div className={`flex h-[min(72vh,720px)] items-center justify-center overflow-hidden rounded-lg ${lightboxMedia.type === "html" ? "bg-white" : "bg-dark-bg3"}`}>
              {lightboxMedia.type === "html" ? (
                <iframe srcDoc={buildMetaPreviewSrcDoc(lightboxMedia.url)} title={lightboxMedia.title || "Ad Preview"} sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" className="h-full w-full border-0 bg-white" />
              ) : lightboxMedia.type === "video" ? (
                <video src={lightboxMedia.url} controls autoPlay playsInline poster={lightboxMedia.fallbackUrl} onError={() => { if (canNow("preview") && canNow("hierarchy") && lightboxMedia.fallbackUrl) setLightboxMedia({ ...lightboxMedia, url: lightboxMedia.fallbackUrl, type: "image" }); }} className="h-full max-w-full object-contain" />
              ) : <img src={lightboxMedia.url} alt={lightboxMedia.title || "Ad creative"} className="h-full max-w-full object-contain" />}
            </div>
          </div>
          </div>}
        </div>} /></Suspense>}


    </div>
</PageLoadingBoundary>
  );
}
