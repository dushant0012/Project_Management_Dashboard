import ColorableTable from "../../table/ColorableTable";
import BodySkeleton from "../../loading/BodySkeleton";
import { useEffect, useState, useMemo, Fragment } from "react";
import {
   AlertTriangle, AlertCircle, ArrowRight,
  ShieldAlert, Globe, ChevronDown, CheckCircle2, ExternalLink,
  TrendingUp, Zap, Search, Download, BarChart3,
  Check, Activity, Target, Users, ArrowUpDown, ArrowDown, 
  MonitorPlay, Heart, DollarSign, MousePointer2, Layers,
  ChevronRight, X, ListTodo, TrendingDown, Flame
} from "lucide-react";
import { api } from "../../../lib/api";
import { useGetAdsAuditQuery, useGetAdsCampaignMetaHierarchyQuery } from "../../../store/adsApi";
import AdsWorkOrderModal, { type AdsTaskContext } from "../../workorders/AdsWorkOrderModal";
import AdsAssignmentControl from "../../workorders/AdsAssignmentControl";
import type { WorkOrderOut } from "../../../types/workOrders";
import { PageLoadError } from "../../ui/PageLoader";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";

interface Props {
  start: string;
  end: string;
}

interface Issue {
  type: string;
  severity: "critical" | "warning" | "info";
  source?: "ga4" | "shopify" | "ga4_shopify";
  description: string;
  recommendation: string;
  url?: string;
}

interface CountryBreakdown {
  country: string;
  sessions: number;
}

interface ShopifyAttribution {
  revenue: number;
  orders: number;
  items: number;
  sources?: Record<string, number>;
  mediums?: Record<string, number>;
  stores?: string[];
}

interface ProductRisk {
  name?: string;
  sku?: string;
  revenue?: number;
  units?: number;
  reason: string;
  store?: string;
  product_url?: string;
  image_url?: string;
}

interface AuditedCampaign {
  name: string;
  id?: string;
  account_id?: string;
  sessions: number;
  revenue: number;
  transactions: number;
  conversion_rate: number;
  issues: Issue[];
  landing_pages: string[];
  international_breakdown: CountryBreakdown[];
  shopify_attribution?: ShopifyAttribution;
  utm_content_tagged?: boolean;
  product_risks?: ProductRisk[];
  
  // Meta metrics
  meta_spend?: number;
  meta_clicks?: number;
  meta_impressions?: number;
  meta_purchases?: number;
  meta_purchase_value?: number;
  meta_roas?: number;
  meta_frequency?: number;
  meta_ctr?: number;
  meta_cpc?: number;
  demographics?: Record<string, { spend: number; purchases: number }>;
  
  // Customer acquisition
  new_customers?: number;
  new_customer_revenue?: number;
  returning_customers?: number;
  returning_customer_revenue?: number;
  cac?: number;
  nc_roas?: number;
  new_customer_rate?: number;
}

interface AuditSummary {
  total_campaigns: number;
  underperforming_count: number;
  ga4_tracking_gap_count: number;
  missing_tracking_count: number;
  shopify_attribution_gap_count: number;
  utm_content_gap_count: number;
  product_availability_risk_count: number;
  international_campaigns_count: number;
  paid_orders_missing_campaign_count: number;
  
  // Meta summaries
  meta_connected?: boolean;
  total_meta_spend?: number;
  click_loss_count?: number;
  attribution_gap_count?: number;
  missing_ga4_tracking_count?: number;
  ad_fatigue_count?: number;
  
  // Customer acquisition
  rising_cac_count?: number;
  declining_new_customer_rate_count?: number;
  low_nc_roas_count?: number;

  // New checks
  zero_purchases_count?: number;
  low_roas_count?: number;
  high_cpc_count?: number;
  low_ctr_count?: number;
  single_adset_risk_count?: number;
  health_score: number;
}

interface AuditResult {
  data_sources?: {
    ga4?: { connected: boolean; verified: boolean; error?: boolean; error_type?: "quota" | "unavailable" | null };
    shopify?: { connected: boolean; verified: boolean; error?: boolean };
    meta?: { connected: boolean; verified: boolean };
    excluded?: string[];
  };
  summary: AuditSummary;
  campaigns: AuditedCampaign[];
  shopify_paid_without_campaign?: { revenue: number; orders: number; items: number };
  customer_acquisition?: {
    summary: {
      total_spend: number;
      total_new_customers: number;
      total_new_customer_revenue: number;
      total_returning_customers: number;
      total_returning_customer_revenue: number;
      cac: number;
      nc_roas: number;
      new_customer_rate: number;
    };
    trend: Array<{
      date: string;
      meta_spend: number;
      new_customers: number;
      new_customer_revenue: number;
      returning_customers: number;
      returning_customer_revenue: number;
      cac: number;
      nc_roas: number;
      new_customer_rate: number;
    }>;
  };
  generated_at?: string;
}

// ── helpers ────────────────────────────────────────────────────
function issueIcon(type: string) {
  if (type === "underperforming")      return Zap;
  if (type === "ga4_tracking_gap" || type === "missing_tracking" || type === "missing_ga4_tracking") return ShieldAlert;
  if (type === "shopify_attribution_gap" || type === "attribution_gap") return AlertCircle;
  if (type === "utm_content_gap") return Target;
  if (type === "product_availability_risk") return AlertTriangle;
  if (type === "click_loss") return Globe;
  if (type === "ad_fatigue") return Zap;
  if (type === "rising_cac") return ArrowUpDown;
  if (type === "declining_new_customer_rate") return Users;
  if (type === "low_nc_roas") return TrendingUp;
  if (type === "zero_purchases") return TrendingDown;
  if (type === "low_roas") return TrendingDown;
  if (type === "high_cpc") return DollarSign;
  if (type === "low_ctr") return MousePointer2;
  if (type === "single_adset_risk") return Layers;
  return AlertTriangle;
}

function issueColors(severity: string) {
  if (severity === "critical") return { accent: "#f43f5e", iconBg: "bg-red-500/10 text-rose-400",   badge: "badge-err",  rowBg: "bg-red-500/[0.02]" };
  if (severity === "warning")  return { accent: "#f59e0b", iconBg: "bg-amber-500/10 text-amber-400", badge: "badge-warn", rowBg: "bg-amber-500/[0.02]" };
  return                              { accent: "#3b82f6", iconBg: "bg-blue-500/10 text-blue-400",   badge: "badge-ok",   rowBg: "bg-blue-500/[0.02]" };
}

function buildAdAuditIssues(ad: any) {
  const issues: any[] = [];
  const totalSessions = ad.ga4_landing_pages?.reduce((sum: number, lp: any) => sum + (lp.sessions || 0), 0) ?? 0;
  if (ad.clicks > 15) {
    const lossRate = 1 - (totalSessions / ad.clicks);
    if (lossRate > 0.6) {
      issues.push({
        type: "ad_click_loss",
        severity: lossRate > 0.85 ? "critical" : "warning",
        description: `High click-to-session loss rate (${(lossRate * 100).toFixed(1)}%). Meta recorded ${ad.clicks} clicks, but GA4 only verified ${totalSessions} sessions for this ad creative.`,
        recommendation: "Check URL tag syntax, redirect loops, or page load speed for this ad creative.",
      });
    }
  }
  if (ad.spend > 40 && (ad.roas < 1.1 || ad.purchases === 0)) {
    issues.push({
      type: "underperforming_ad",
      severity: ad.roas < 0.6 ? "critical" : "warning",
      description: `Underperforming ad creative with high spend ($${Number(ad.spend || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}) and low ROAS (${ad.roas}x) or no purchases.`,
      recommendation: "Review the ad creative, target audience, or copy. Consider pausing or replacing this creative.",
    });
  }
  const outOfStockPages = ad.ga4_landing_pages?.filter((lp: any) => lp.inventory !== undefined && lp.inventory !== null && lp.inventory <= 0) ?? [];
  if (outOfStockPages.length > 0) {
    issues.push({
      type: "out_of_stock_ad",
      severity: "critical",
      description: `Ad is driving traffic to ${outOfStockPages.length} out-of-stock landing page(s).`,
      recommendation: "Update product inventory or pause this ad creative immediately.",
      url: outOfStockPages[0].landing_page,
    });
  }
  if (ad.frequency > 3.0 && ad.spend > 50) {
    issues.push({
      type: "ad_fatigue",
      severity: "info",
      description: `High frequency (${ad.frequency}x) detected for this ad, indicating potential creative fatigue.`,
      recommendation: "Introduce fresh creative variations or expand targeting.",
    });
  }
  if (ad.ctr < 1.0 && ad.impressions > 1000) {
    issues.push({
      type: "low_ctr_ad",
      severity: "warning",
      description: `Low click-through rate (${ad.ctr}%) for this creative.`,
      recommendation: "Test different hook copy, headlines, or thumbnail images.",
    });
  }
  return issues;
}

function severityOrder(severity: string) {
  if (severity === "critical") return 0;
  if (severity === "warning") return 1;
  return 2;
}

// ── component ──────────────────────────────────────────────────
export default function AdsAuditTab({ start, end }: Props) {
  const [expandedCampaign, setExpanded]   = useState<string | null>(null);
  const [activeFilter, setActiveFilter]   = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery]     = useState<string>("");
  const [statusFilter, setStatusFilter]   = useState<"all" | "critical" | "warning">("all");
  const [sortBy, setSortBy]               = useState<"severity" | "sessions" | "revenue" | "conv_rate" | "spend" | "roas">("severity");
  const [assignTask, setAssignTask]       = useState<AdsTaskContext | null>(null);
  const [assignments, setAssignments]     = useState<Record<string, WorkOrderOut>>({});
  const [exporting, setExporting]         = useState(false);

  // ── RTK Query ─────────────────────────────────────────────────────────
  const {
    currentData: rawCurrentData,
    isFetching,
    isError,
    error:       queryError,
    refetch,
  } = useGetAdsAuditQuery({ start, end });
  const data    = rawCurrentData as AuditResult | undefined;
  const loading = !data && isFetching;

  const errorDetail = (queryError as any)?.data?.detail;
  const error = isError
    ? (typeof errorDetail === "string" ? errorDetail : "Failed to load ads audit data")
    : null;

  // Auto-expand first campaign when data loads
  useEffect(() => {
    const firstIssueCampaign = data?.campaigns.find(c => c.issues.length > 0);
    if (firstIssueCampaign) setExpanded(firstIssueCampaign.name);
  }, [data]);

  useEffect(() => { loadAssignments(); }, []); // eslint-disable-line

  async function loadAssignments() {
    try {
      const workOrders = await api.workOrders.list();
      const linked: Record<string, WorkOrderOut> = {};
      workOrders.forEach(workOrder => {
        if (workOrder.imported_from?.startsWith("ads_") && !linked[workOrder.imported_from]) {
          linked[workOrder.imported_from] = workOrder;
        }
      });
      setAssignments(linked);
    } catch {
      // Audit data remains usable when assignments fail to load
    }
  }

  function rememberAssignment(workOrder: WorkOrderOut) {
    if (!workOrder.imported_from) return;
    setAssignments(current => ({ ...current, [workOrder.imported_from!]: workOrder }));
  }

  const toggleExpand = (name: string) =>
    setExpanded(prev => prev === name ? null : name);

  function assignAdIssue(campaignName: string, ad: any, issue: any, index: number) {
    const issueTitle = issue.type.replace(/_/g, " ").replace(/\b\w/g, (letter: string) => letter.toUpperCase());
    setAssignTask({
      sourceId: `ads_audit:${campaignName}:ad:${ad.name}:${issue.type}:${index + 1}`,
      sourceLabel: `Ads Audit Ad Finding: ${campaignName} › ${ad.name}`,
      title: `${issueTitle} - Ad: ${ad.name}`,
      summary: issue.description,
      recommendation: issue.recommendation,
      evidence: [
        `Campaign: ${campaignName}`,
        `Ad Name: ${ad.name}`,
        `Severity: ${issue.severity}`,
        `Ad Spend: $${ad.spend.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
        `Ad Purchases: ${ad.purchases}`,
        `Ad ROAS: ${ad.roas}x`,
        ...(issue.url ? [`URL: ${issue.url}`] : []),
      ],
      dateRange: { start, end },
      suggestedPriority: issue.severity === "critical" ? "urgent" : issue.severity === "warning" ? "high" : "medium",
    });
  }

  const filteredCampaigns = useMemo(() => {
    if (!data) return [];

    const filtered = data.campaigns.filter(c => {
      if (c.issues.length === 0) return false;
      if (searchQuery && !c.name.toLowerCase().includes(searchQuery.toLowerCase())) return false;
      const hasCritical = c.issues.some(i => i.severity === "critical");
      const hasWarning  = c.issues.some(i => i.severity === "warning");
      if (statusFilter === "critical" && !hasCritical) return false;
      if (statusFilter === "warning"  && !hasWarning)  return false;
      // category filter
      if (categoryFilter !== "all") {
        if (categoryFilter === "critical") { if (!hasCritical) return false; }
        else if (categoryFilter === "warning") { if (!hasWarning) return false; }
        else {
          const hasCategory = c.issues.some((i: any) => i.category === categoryFilter);
          if (!hasCategory) return false;
        }
      }
      if (!activeFilter) return true;
      if (activeFilter === "international") return c.international_breakdown?.length > 0;
      return c.issues.some(i => i.type === activeFilter);
    });

    if (sortBy === "sessions")   return [...filtered].sort((a, b) => b.sessions - a.sessions);
    if (sortBy === "revenue")    return [...filtered].sort((a, b) => (b.meta_purchase_value ?? 0) - (a.meta_purchase_value ?? 0));
    if (sortBy === "conv_rate")  return [...filtered].sort((a, b) => b.conversion_rate - a.conversion_rate);
    if (sortBy === "spend")      return [...filtered].sort((a, b) => (b.meta_spend ?? 0) - (a.meta_spend ?? 0));
    if (sortBy === "roas")       return [...filtered].sort((a, b) => (b.meta_roas ?? 0) - (a.meta_roas ?? 0));
    return filtered;
  }, [data, activeFilter, categoryFilter, searchQuery, statusFilter, sortBy]);

  function downloadUrl(path: string, filename: string) {
    setExporting(true);
    const token = localStorage.getItem("tdo_token");
    fetch(path, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((res) => {
        if (!res.ok) throw new Error("Export failed");
        return res.blob();
      })
      .then((blob) => {
        const href = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = href;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(href);
      })
      .catch((err) => {
        console.error(err);
        alert("Export failed: " + (err instanceof Error ? err.message : String(err)));
      })
      .finally(() => {
        setExporting(false);
      });
  }



  const initialLoading = loading;
  const renderContent = () => {
    if (loading) return null;
    if (error || !data) return <PageLoadError name="Ads Audit" message={error || "The audit response was unavailable. Please try again."} onRetry={() => void refetch()} retrying={isFetching} />;
  
    const s = data.summary;
  
    const totalCritical = data.campaigns.reduce((n, c) => n + c.issues.filter(i => i.severity === "critical").length, 0);
    const totalWarning  = data.campaigns.reduce((n, c) => n + c.issues.filter(i => i.severity === "warning").length, 0);
  
    const metricCards = [
      { key: "",                         label: "Total Campaigns", value: s.total_campaigns,                    icon: TrendingUp,  color: "indigo" },
      { key: "click_loss",               label: "Click Loss Gaps", value: s.click_loss_count ?? 0,              icon: Globe,       color: "amber"  },
      { key: "missing_ga4_tracking",     label: "Zero GA4 Gaps",   value: s.missing_ga4_tracking_count ?? 0,    icon: ShieldAlert, color: "red"    },
      { key: "attribution_gap",          label: "Attribution Gaps",value: s.attribution_gap_count ?? 0,         icon: ArrowUpDown, color: "blue"   },
      { key: "shopify_attribution_gap",  label: "Shopify UTM Gaps",value: s.shopify_attribution_gap_count ?? 0,        icon: AlertCircle, color: "blue"   },
      { key: "product_availability_risk",label: "Product Risks",  value: s.product_availability_risk_count ?? 0,      icon: AlertTriangle, color: "red"  },
      { key: "ad_fatigue",               label: "Ad Fatigue",      value: s.ad_fatigue_count ?? 0,              icon: Zap,         color: "amber"  },
    ] as const;
  
    const colorMap: Record<string, { active: string; icon: string; hoverBg: string }> = {
      indigo: { active: "border-indigo-500 bg-indigo-500/10 shadow-[0_4px_20px_rgba(99,102,241,0.15)]",  icon: "bg-indigo-500/10 text-indigo-400",  hoverBg: "hover:border-indigo-500/30 hover:bg-indigo-500/5" },
      red:    { active: "border-rose-500 bg-rose-500/10 shadow-[0_4px_20px_rgba(244,63,94,0.15)]",          icon: "bg-rose-500/10 text-rose-400",      hoverBg: "hover:border-rose-500/30 hover:bg-rose-500/5" },
      amber:  { active: "border-amber-500 bg-amber-500/10 shadow-[0_4px_20px_rgba(245,158,11,0.15)]",    icon: "bg-amber-500/10 text-amber-400",    hoverBg: "hover:border-amber-500/30 hover:bg-amber-500/5" },
      blue:   { active: "border-blue-500 bg-blue-500/10 shadow-[0_4px_20px_rgba(59,130,246,0.15)]",      icon: "bg-blue-500/10 text-blue-400",      hoverBg: "hover:border-blue-500/30 hover:bg-blue-500/5" },
    };
  
    return (
      <div className="space-y-5">
  
        {/* ── Page Header with Health Score ──────────────────────── */}
        <div className="rounded-2xl border border-dark-border/50 bg-gradient-to-br from-dark-bg2/95 via-dark-bg2/80 to-indigo-500/[0.04] p-5 shadow-xl">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-5">
              {/* Health Score Ring */}
              <div className="relative shrink-0">
                <svg width="72" height="72" viewBox="0 0 72 72" className="-rotate-90">
                  <circle cx="36" cy="36" r="30" fill="none" stroke="rgba(99,102,241,0.1)" strokeWidth="6" />
                  <circle
                    cx="36" cy="36" r="30" fill="none"
                    stroke={s.health_score >= 75 ? "#10b981" : s.health_score >= 50 ? "#f59e0b" : "#f43f5e"}
                    strokeWidth="6"
                    strokeDasharray={`${(s.health_score / 100) * 188.5} 188.5`}
                    strokeLinecap="round"
                    style={{ transition: "stroke-dasharray 1s ease" }}
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className={`text-lg font-extrabold leading-none ${
                    s.health_score >= 75 ? "text-emerald-400" : s.health_score >= 50 ? "text-amber-400" : "text-rose-400"
                  }`}>{s.health_score}</span>
                  <span className="text-[7px] text-dark-text3 uppercase font-bold">Health</span>
                </div>
              </div>
              <div>
                <div className="text-[10px] text-indigo-400 font-extrabold uppercase tracking-widest">Diagnostics &amp; Auditing</div>
                <h2 className="text-xl font-extrabold text-dark-text tracking-tight mt-0.5">Ads Audit Report</h2>
                <p className="text-xs text-dark-text3 mt-0.5">Real-time performance checks across all active paid campaigns.</p>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <span className="flex items-center gap-1 text-[10px] font-bold bg-rose-500/10 text-rose-400 border border-rose-500/20 px-2 py-0.5 rounded-lg">
                    <AlertTriangle size={9} /> {totalCritical} Critical
                  </span>
                  <span className="flex items-center gap-1 text-[10px] font-bold bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-0.5 rounded-lg">
                    <AlertCircle size={9} /> {totalWarning} Warnings
                  </span>
                  <span className="flex items-center gap-1 text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded-lg">
                    <CheckCircle2 size={9} /> {data.campaigns.filter(c => c.issues.length === 0).length} Clear
                  </span>
                </div>
              </div>
            </div>
            {/* Data source status pills */}
            <div className="flex items-center gap-2 flex-wrap">
              {data.data_sources?.ga4?.connected && (
                data.data_sources.ga4.error ? (
                  <span className="px-3 py-1 rounded-full border bg-rose-500/10 text-rose-400 border-rose-500/20 flex items-center gap-1.5 text-xs font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-400" /> GA4 API Error
                  </span>
                ) : (
                  <span className="px-3 py-1 rounded-full border bg-emerald-500/10 text-emerald-400 border-emerald-500/20 flex items-center gap-1.5 text-xs font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" /> GA4 Verified
                  </span>
                )
              )}
              {data.data_sources?.shopify?.connected && (
                data.data_sources.shopify.error ? (
                  <span className="px-3 py-1 rounded-full border bg-rose-500/10 text-rose-400 border-rose-500/20 flex items-center gap-1.5 text-xs font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-400" /> Shopify Error
                  </span>
                ) : (
                  <span className="px-3 py-1 rounded-full border bg-blue-500/10 text-blue-400 border-blue-500/20 flex items-center gap-1.5 text-xs font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse" /> Shopify Verified
                  </span>
                )
              )}
              {data.data_sources?.meta?.connected && (
                <span className="px-3 py-1 rounded-full border bg-indigo-500/10 text-indigo-400 border-indigo-500/20 flex items-center gap-1.5 text-xs font-semibold">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" /> Meta Connected
                </span>
              )}
            </div>
          </div>
        </div>
  
        {/* ── GA4 API error banner ── */}
        {data.data_sources?.ga4?.error && (
          <div className={`flex items-start gap-3 rounded-2xl border p-4 text-xs ${
            data.data_sources.ga4.error_type === "quota"
              ? "bg-amber-500/5 border-amber-500/20 text-amber-300"
              : "bg-rose-500/5 border-rose-500/20 text-rose-300"
          }`}>
            <AlertTriangle size={15} className={`shrink-0 mt-0.5 ${data.data_sources.ga4.error_type === "quota" ? "text-amber-400" : "text-rose-400"}`} />
            <div className="space-y-0.5">
              {data.data_sources.ga4.error_type === "quota" ? (
                <><p className="font-bold text-amber-300">GA4 API Quota Limit Reached</p><p className="text-amber-400/80">Google Analytics API hit its hourly request limit. Campaign session data could not be fetched. Meta Ads data is unaffected.</p></>
              ) : (
                <><p className="font-bold text-rose-300">GA4 API Unavailable</p><p className="text-rose-400/80">Could not reach Google Analytics API. Campaign session tracking data may be incomplete. Meta Ads data is unaffected.</p></>
              )}
            </div>
          </div>
        )}
  
        {/* ── Active Alerts summary mini cards ── */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {metricCards.map(card => {
            const isActive = activeFilter === card.key;
            const cm = colorMap[card.color] || colorMap.indigo;
            const Icon = card.icon;
            return (
              <button
                key={card.key}
                onClick={() => setActiveFilter(isActive ? "" : card.key)}
                className={`card flex flex-col p-4 text-left transition-all duration-300 cursor-pointer select-none group border rounded-2xl ${
                  isActive
                    ? `${cm.active} -translate-y-1`
                    : `border-dark-border/60 hover:border-dark-border2 hover:bg-dark-bg3/30 hover:-translate-y-0.5 ${cm.hoverBg}`
                }`}
              >
                <div className="flex items-center justify-between mb-3">
                  <div className={`w-8 h-8 rounded-xl flex items-center justify-center transition-all ${cm.icon}`}>
                    <Icon size={14} />
                  </div>
                  <span className="text-xl font-extrabold text-dark-text tabular-nums tracking-tight">{card.value}</span>
                </div>
                <span className="text-[9px] font-extrabold text-dark-text3 uppercase tracking-wider group-hover:text-dark-text2 transition-colors leading-tight">
                  {card.label}
                </span>
              </button>
            );
          })}
        </div>
  
        {/* ── Visualizations Row ──────────────────────────────── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
  
          {/* Active Alerts summary */}
          <div className="card bg-gradient-to-br from-dark-bg2/80 to-dark-bg2/40 backdrop-blur-md border border-dark-border/50 rounded-2xl p-5 shadow-2xl">
            <div className="flex items-center gap-2 mb-4">
              <ShieldAlert size={14} className="text-rose-400" />
              <h3 className="text-xs font-bold text-dark-text uppercase tracking-wider">Active Alerts</h3>
            </div>
            <div className="space-y-2 max-h-[170px] overflow-y-auto pr-0.5">
              {s.missing_ga4_tracking_count !== undefined && s.missing_ga4_tracking_count > 0 && (
                <div className="flex items-start gap-2.5 bg-rose-500/5 border border-rose-500/20 rounded-xl p-2.5">
                  <ShieldAlert size={13} className="text-rose-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-rose-300 leading-tight">{s.missing_ga4_tracking_count} Zero GA4 Gap{s.missing_ga4_tracking_count > 1 ? "s" : ""}</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">Active spend but zero GA4 sessions tracked.</div>
                  </div>
                </div>
              )}
              {s.click_loss_count !== undefined && s.click_loss_count > 0 && (
                <div className="flex items-start gap-2.5 bg-amber-500/5 border border-amber-500/20 rounded-xl p-2.5">
                  <Globe size={13} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-amber-300 leading-tight">{s.click_loss_count} Click Loss Gap{s.click_loss_count > 1 ? "s" : ""}</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">Clicks are significantly higher than sessions.</div>
                  </div>
                </div>
              )}
              {s.attribution_gap_count !== undefined && s.attribution_gap_count > 0 && (
                <div className="flex items-start gap-2.5 bg-blue-500/5 border border-blue-500/20 rounded-xl p-2.5">
                  <ArrowUpDown size={13} className="text-blue-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-blue-300 leading-tight">{s.attribution_gap_count} Attribution Discrepancy</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">Meta-reported ROAS is much higher than GA4-verified ROAS.</div>
                  </div>
                </div>
              )}
              {s.missing_tracking_count > 0 && (
                <div className="flex items-start gap-2.5 bg-rose-500/5 border border-rose-500/20 rounded-xl p-2.5">
                  <AlertCircle size={13} className="text-rose-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-rose-300 leading-tight">{s.missing_tracking_count} GA4 Pixel Gap{s.missing_tracking_count > 1 ? "s" : ""}</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">High sessions, but zero purchase events.</div>
                  </div>
                </div>
              )}
              {s.underperforming_count > 0 && (
                <div className="flex items-start gap-2.5 bg-amber-500/5 border border-amber-500/20 rounded-xl p-2.5">
                  <Zap size={13} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-amber-300 leading-tight">{s.underperforming_count} Underperforming</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">Conversion rates sitting below 0.5%.</div>
                  </div>
                </div>
              )}
              {s.shopify_attribution_gap_count > 0 && (
                <div className="flex items-start gap-2.5 bg-blue-500/5 border border-blue-500/20 rounded-xl p-2.5">
                  <AlertCircle size={13} className="text-blue-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-blue-300 leading-tight">{s.shopify_attribution_gap_count} Shopify UTM Gap{s.shopify_attribution_gap_count > 1 ? "s" : ""}</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">GA4 order logs mismatch with Shopify checkout.</div>
                  </div>
                </div>
              )}
              {s.rising_cac_count !== undefined && s.rising_cac_count > 0 && (
                <div className="flex items-start gap-2.5 bg-amber-500/5 border border-amber-500/20 rounded-xl p-2.5">
                  <ArrowUpDown size={13} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-amber-300 leading-tight">{s.rising_cac_count} Rising CAC Alert{s.rising_cac_count > 1 ? "s" : ""}</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">Acquisition cost exceeds target threshold.</div>
                  </div>
                </div>
              )}
              {s.declining_new_customer_rate_count !== undefined && s.declining_new_customer_rate_count > 0 && (
                <div className="flex items-start gap-2.5 bg-amber-500/5 border border-amber-500/20 rounded-xl p-2.5">
                  <Users size={13} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-amber-300 leading-tight">{s.declining_new_customer_rate_count} Returning Customer Dependency</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">Ad spend has a high dependency on past purchasers.</div>
                  </div>
                </div>
              )}
              {s.low_nc_roas_count !== undefined && s.low_nc_roas_count > 0 && (
                <div className="flex items-start gap-2.5 bg-rose-500/5 border border-rose-500/20 rounded-xl p-2.5">
                  <TrendingUp size={13} className="text-rose-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-rose-300 leading-tight">{s.low_nc_roas_count} Low NC-ROAS Alert{s.low_nc_roas_count > 1 ? "s" : ""}</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">New customer purchase revenue is below spend.</div>
                  </div>
                </div>
              )}
              {s.product_availability_risk_count > 0 && (
                <div className="flex items-start gap-2.5 bg-amber-500/5 border border-amber-500/20 rounded-xl p-2.5">
                  <AlertTriangle size={13} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-amber-300 leading-tight">{s.product_availability_risk_count} Product Availability Risk{s.product_availability_risk_count > 1 ? "s" : ""}</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">Ad traffic driving to deactivated/out-of-stock items.</div>
                  </div>
                </div>
              )}
              {data.data_sources?.ga4?.error && (
                <div className="flex items-start gap-2.5 bg-rose-500/5 border border-rose-500/20 rounded-xl p-2.5">
                  <ShieldAlert size={13} className="text-rose-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-rose-300 leading-tight">GA4 API Unavailable</div>
                    <div className="text-[9px] text-dark-text3 mt-0.5 leading-tight">Google Analytics API is currently rate-limited or unavailable. Verification checks are incomplete.</div>
                  </div>
                </div>
              )}
              {totalCritical === 0 && totalWarning === 0 && !data.data_sources?.ga4?.error && (
                <div className="flex flex-col items-center justify-center py-6 gap-2 bg-emerald-500/5 border border-emerald-500/15 rounded-xl">
                  <CheckCircle2 size={24} className="text-emerald-400" />
                  <span className="text-[10px] text-emerald-300 font-extrabold uppercase tracking-wider">All Campaigns Healthy</span>
                </div>
              )}
              {totalCritical === 0 && totalWarning === 0 && data.data_sources?.ga4?.error && (
                <div className="flex flex-col items-center justify-center py-6 gap-2 bg-amber-500/5 border border-amber-500/15 rounded-xl">
                  <AlertTriangle size={24} className="text-amber-400" />
                  <span className="text-[10px] text-amber-300 font-extrabold uppercase tracking-wider">Verification Suspended due to API Error</span>
                </div>
              )}
            </div>
          </div>
  
          {/* Customer Acquisition Efficiency Daily Trend */}
          {data.customer_acquisition && (
            <div className="card bg-gradient-to-br from-dark-bg2/80 to-dark-bg2/40 backdrop-blur-md border border-dark-border/50 rounded-2xl p-5 shadow-2xl flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <Target size={14} className="text-emerald-400" />
                    <h3 className="text-xs font-bold text-dark-text uppercase tracking-wider">Customer Acquisition Efficiency</h3>
                  </div>
                </div>
                
                <div className="grid grid-cols-3 gap-2.5 mb-4 text-center">
                  <div className="bg-dark-bg3/30 border border-dark-border/40 rounded-xl p-2">
                    <div className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">Overall CAC</div>
                    <div className="text-sm font-extrabold text-dark-text mt-0.5">${data.customer_acquisition.summary.cac.toFixed(2)}</div>
                  </div>
                  <div className="bg-dark-bg3/30 border border-dark-border/40 rounded-xl p-2">
                    <div className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">NC-ROAS</div>
                    <div className="text-sm font-extrabold text-emerald-400 mt-0.5">{data.customer_acquisition.summary.nc_roas.toFixed(2)}x</div>
                  </div>
                  <div className="bg-dark-bg3/30 border border-dark-border/40 rounded-xl p-2">
                    <div className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">New buyer %</div>
                    <div className="text-sm font-extrabold text-dark-text mt-0.5">{data.customer_acquisition.summary.new_customer_rate.toFixed(1)}%</div>
                  </div>
                </div>
  
                <div className="space-y-2">
                  <div className="text-[9px] font-extrabold text-dark-text3 uppercase tracking-wider">Daily Trend (CAC / NC-ROAS)</div>
                  <div className="max-h-[120px] overflow-y-auto space-y-1.5 pr-0.5 border border-dark-border/20 rounded-xl p-2 bg-dark-bg3/10">
                    <ColorableTable id="AdsAuditTab-1"><table className="w-full text-xs text-left">
                      <thead>
                        <tr className="text-dark-text3 border-b-2 border-dark-border font-semibold uppercase text-[10px]">
                          <th className="pb-1">Date</th>
                          <th className="pb-1 text-right">Spend</th>
                          <th className="pb-1 text-center">New</th>
                          <th className="pb-1 text-right">CAC</th>
                          <th className="pb-1 text-right">NC-ROAS</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-dark-border/50 font-medium text-dark-text2">
                        {data.customer_acquisition.trend.slice().reverse().map((day, i) => (
                          <tr key={i} className="hover:bg-dark-bg3/50 h-10">
                            <td className="py-1 font-mono">{day.date.slice(5)}</td>
                            <td className="py-1 text-right">${day.meta_spend.toLocaleString("en-US", { maximumFractionDigits: 0 })}</td>
                            <td className="py-1 text-center">{day.new_customers}</td>
                            <td className={`py-1 text-right font-semibold ${day.cac > 80 ? "text-amber-400" : ""}`}>
                              {day.new_customers > 0 ? `$${day.cac.toFixed(0)}` : "—"}
                            </td>
                            <td className={`py-1 text-right font-semibold ${day.nc_roas < 1.0 && day.meta_spend > 0 ? "text-rose-400" : day.nc_roas >= 1.5 ? "text-emerald-400" : ""}`}>
                              {day.meta_spend > 0 ? `${day.nc_roas.toFixed(2)}x` : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
  
        {/* ── Category Filter Bar + Controls Row ──────────────── */}
        <div className="flex flex-col gap-3">
          {/* Category filter pills */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {([
              { key: "all",         label: "All Issues",  color: "indigo" },
              { key: "critical",    label: `🔴 Critical ${totalCritical}`,   color: "red" },
              { key: "warning",     label: `⚠️ Warning ${totalWarning}`,     color: "amber" },
              { key: "tracking",    label: "📡 Tracking",  color: "blue" },
              { key: "budget",      label: "💰 Budget",    color: "amber" },
              { key: "creative",    label: "🎨 Creative",  color: "purple" },
              { key: "performance", label: "📈 Performance", color: "green" },
              { key: "structure",   label: "🏗️ Structure",  color: "gray" },
            ] as const).map(({ key, label }) => (
              <button
                key={key}
                onClick={() => setCategoryFilter(key)}
                className={`text-[10px] px-3 py-1.5 rounded-lg font-bold border transition-all ${
                  categoryFilter === key
                    ? "bg-indigo-500/20 border-indigo-500/40 text-indigo-300 shadow-sm"
                    : "bg-dark-bg3/20 border-dark-border/30 text-dark-text3 hover:text-dark-text2 hover:border-dark-border/50"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
  
          <div className="flex items-center justify-between gap-3 flex-wrap bg-dark-bg2/20 border border-dark-border/30 rounded-2xl p-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              {/* Search container */}
              <div className="flex items-center gap-2 bg-dark-bg3/50 border border-dark-border/60 focus-within:border-indigo-500 focus-within:shadow-[0_0_12px_rgba(99,102,241,0.15)] rounded-xl px-3 py-2 text-xs transition-all duration-300 w-full md:w-[260px]">
                <Search size={13} className="text-dark-text3 shrink-0" />
                <input
                  type="text"
                  placeholder="Search campaign names..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="bg-transparent text-dark-text outline-none w-full"
                />
              </div>
              
              {/* Status filter segment selector */}
              <div className="flex items-center gap-0.5 bg-dark-bg3/80 border border-dark-border/50 rounded-xl p-1 shadow-inner">
                {(["all", "critical", "warning"] as const).map(st => (
                  <button
                    key={st}
                    onClick={() => setStatusFilter(st)}
                    className={`text-[10px] px-3.5 py-1.5 rounded-lg font-bold transition-all uppercase tracking-wider ${
                      statusFilter === st
                        ? "bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 shadow-md shadow-indigo-500/5"
                        : "text-dark-text3 hover:text-dark-text2"
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
              {activeFilter && (
                <button
                  onClick={() => setActiveFilter("")}
                  className="text-[10px] font-bold text-indigo-400 hover:text-indigo-300 border border-indigo-500/25 bg-indigo-500/5 rounded-xl px-3 py-1.5 transition-all duration-200"
                >
                  ✕ Clear Filter
                </button>
              )}
            </div>
            <button
              onClick={() => downloadUrl(`/api/ads/audit.xlsx?start=${start}&end=${end}`, `Ads_Audit_Report_${end}.xlsx`)}
              disabled={exporting}
              className="bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-300 hover:text-indigo-200 font-semibold px-4 py-2 rounded-xl transition-all duration-300 flex items-center gap-2 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
             aria-busy={exporting}>
              {<Download size={12} />}
              {exporting ? "Downloading..." : "XLSX"}
            {exporting && <span className="sr-only">Working…</span>}</button>
          </div>
        </div>
  
        {/* ── Campaign Table ──────────────────────────────────── */}
  
        <div className="card p-0 overflow-hidden bg-gradient-to-br from-dark-bg2/90 to-dark-bg2/40 border border-dark-border/50 rounded-2xl shadow-xl">
          {/* table header bar */}
          <div className="px-5 py-4 border-b border-dark-border/50 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-extrabold text-dark-text flex items-center gap-2 uppercase tracking-widest">
                <BarChart3 size={14} className="text-indigo-400" />
                Campaign Drilldown
              </h3>
              <p className="text-[10px] text-dark-text3 mt-0.5">
                Expand campaigns for Meta, GA4, Shopify context · displaying {filteredCampaigns.length}
                {activeFilter ? ` · filtered by: ${activeFilter.replace(/_/g, " ")}` : ""}
              </p>
            </div>
            <div className="flex items-center gap-2 text-[10px] text-dark-text3 font-medium bg-dark-bg3 px-3 py-1 rounded-lg">
              <Users size={12} className="text-indigo-400" />
              <span>{data.campaigns.reduce((n, c) => n + c.sessions, 0).toLocaleString()} Total Sessions</span>
            </div>
          </div>
  
          {filteredCampaigns.length === 0 ? (
            <div className="py-16 text-center border-t border-dark-border/30 bg-dark-bg3/10">
              <CheckCircle2 className="text-emerald-400 mx-auto mb-2.5" size={28} />
              <div className="text-xs font-semibold text-dark-text3">No issue campaigns match your filters or search criteria.</div>
            </div>
          ) : (
            <div className="max-h-[620px] overflow-auto px-4 py-2">
              <ColorableTable id="AdsAuditTab-2"><table className="w-full text-xs text-left border-separate" style={{ borderSpacing: "0 6px" }}>
                <thead>
                  <tr className="text-dark-text3 border-b-2 border-dark-border">
                    <th className="w-1 py-2.5 pl-0" />
                    <th
                      className="text-left py-2.5 px-2 text-[10px] uppercase tracking-wider font-semibold w-auto cursor-pointer select-none group"
                      onClick={() => setSortBy("severity")}
                    >
                      <span className={`flex items-center gap-1.5 transition-colors ${sortBy === "severity" ? "text-indigo-400" : "hover:text-dark-text2"}`}>
                        Campaign Name
                        {sortBy === "severity" ? <ArrowDown size={10} /> : <ArrowUpDown size={10} className="opacity-30" />}
                      </span>
                    </th>
                    <th
                      className="text-right py-2.5 px-2 text-[10px] uppercase tracking-wider font-semibold w-[100px] cursor-pointer select-none"
                      onClick={() => setSortBy("spend")}
                    >
                      <span className={`flex items-center justify-end gap-1.5 transition-colors ${sortBy === "spend" ? "text-indigo-400" : "hover:text-dark-text2"}`}>
                        Meta Spend
                        {sortBy === "spend" ? <ArrowDown size={10} /> : <ArrowUpDown size={10} className="opacity-30" />}
                      </span>
                    </th>
                    <th
                      className="text-right py-2.5 px-2 text-[10px] uppercase tracking-wider font-semibold w-[120px] cursor-pointer select-none"
                      onClick={() => setSortBy("sessions")}
                    >
                      <span className={`flex items-center justify-end gap-1.5 transition-colors ${sortBy === "sessions" ? "text-indigo-400" : "hover:text-dark-text2"}`}>
                        Clicks / Sessions
                        {sortBy === "sessions" ? <ArrowDown size={10} /> : <ArrowUpDown size={10} className="opacity-30" />}
                      </span>
                    </th>
                    <th
                      className="text-right py-2.5 px-2 text-[10px] uppercase tracking-wider font-semibold w-[110px] cursor-pointer select-none"
                      onClick={() => setSortBy("revenue")}
                    >
                      <span className={`flex items-center justify-end gap-1.5 transition-colors ${sortBy === "revenue" ? "text-indigo-400" : "hover:text-dark-text2"}`}>
                        Meta Purchase Amt
                        {sortBy === "revenue" ? <ArrowDown size={10} /> : <ArrowUpDown size={10} className="opacity-30" />}
                      </span>
                    </th>
                    <th
                      className="text-right py-2.5 px-2 text-[10px] uppercase tracking-wider font-semibold w-[90px] cursor-pointer select-none"
                      onClick={() => setSortBy("roas")}
                    >
                      <span className={`flex items-center justify-end gap-1.5 transition-colors ${sortBy === "roas" ? "text-indigo-400" : "hover:text-dark-text2"}`}>
                        Meta ROAS
                        {sortBy === "roas" ? <ArrowDown size={10} /> : <ArrowUpDown size={10} className="opacity-30" />}
                      </span>
                    </th>
                    <th className="text-right py-2.5 px-2 text-[10px] uppercase tracking-wider font-semibold w-[90px]">Click Loss</th>
                    <th className="text-center font-semibold py-2.5 px-2 text-[10px] uppercase tracking-wider w-[100px]">Issue Logs</th>
                    <th className="w-12 py-2.5 px-2" />
                  </tr>
                </thead>
                <tbody>
                  {filteredCampaigns.map(c => {
                    const isExpanded    = expandedCampaign === c.name;
                    const criticalCount = c.issues.filter(i => i.severity === "critical").length;
                    const warningCount  = c.issues.filter(i => i.severity === "warning").length;
                    const accentColor   = criticalCount > 0 ? "#f43f5e" : warningCount > 0 ? "#f59e0b" : "#10b981";
  
                    return (
                      <Fragment key={c.name}>
                        {/* ── Main Row ───────────────────────────── */}
                        <tr
                          className={`transition-all cursor-pointer group ${
                            isExpanded ? "bg-indigo-500/[0.04]" : "bg-dark-bg2/45 hover:bg-dark-bg3/50"
                          } h-10`}
                          onClick={() => toggleExpand(c.name)}
                        >
                          {/* accent indicator bar */}
                          <td className="w-1 p-0 rounded-l-xl overflow-hidden">
                            <div className="w-1.5 h-full min-h-[44px] transition-all group-hover:w-2" style={{ backgroundColor: accentColor, opacity: 0.8 }} />
                          </td>
  
                          {/* Campaign status indicator badge + name + inline issue pills */}
                          <td className="py-2 px-2 align-middle">
                            <div className="flex items-start gap-2 flex-col">
                              <div className="flex items-center gap-2">
                                {criticalCount > 0 ? (
                                  <span className="badge-err shrink-0 px-2 py-0.5 rounded-md text-[9px] uppercase font-bold tracking-wide">critical</span>
                                ) : warningCount > 0 ? (
                                  <span className="badge-warn shrink-0 px-2 py-0.5 rounded-md text-[9px] uppercase font-bold tracking-wide">warning</span>
                                ) : (
                                  <span className="badge-ok shrink-0 flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[9px] uppercase font-bold tracking-wide">
                                    <Check size={8} />clear
                                  </span>
                                )}
                                <span className="font-bold text-dark-text group-hover:text-indigo-400 transition-colors truncate max-w-[200px]" title={c.name}>
                                  {c.name}
                                </span>
                                {!(c.meta_spend !== undefined && c.meta_spend > 0) && (
                                  <span className="text-[8px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-300" title="This campaign exists in GA4/UTM data but did not match a Meta campaign with spend for this date range.">
                                    GA4 only
                                  </span>
                                )}
                                {c.account_id && (
                                  <a
                                    href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${c.account_id}&business_id=2781673898822047${c.id ? `&selected_campaign_ids=${c.id}` : ""}&selected_campaign_nav_source=ads_reporting&selected_nav_source=reporting&breakdown_regrouping=true&nav_source=reporting&campaign_reporting_pivot=true&insights_date_preset=last_30d${start && end ? `&insights_date=${start}_${end}` : ""}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="text-dark-text3 hover:text-indigo-400 ml-1 shrink-0"
                                    title="Open Campaign in Meta Ads Manager"
                                  >
                                    <ExternalLink size={10} />
                                  </a>
                                )}
                              </div>
                              {/* Inline issue category pills */}
                              {c.issues.length > 0 && (
                                <div className="flex flex-wrap gap-1 pl-0">
                                  {Array.from(new Set(c.issues.map((i: any) => i.category).filter(Boolean))).slice(0, 4).map((cat: any) => (
                                    <span key={cat} className="text-[8px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-dark-bg3/60 border border-dark-border/40 text-dark-text3">
                                      {cat}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>
  
  
                          {/* Meta Spend */}
                          <td className="py-2 px-2 text-right align-middle text-dark-text2 font-bold tabular-nums">
                            {c.meta_spend !== undefined && c.meta_spend > 0 ? (
                              `$${c.meta_spend.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
                            ) : (
                              <span className="text-[9px] text-amber-300/80 font-semibold">No Meta</span>
                            )}
                          </td>
  
                          {/* Clicks / Sessions */}
                          <td className="py-2 px-2 text-right align-middle text-dark-text2 font-bold tabular-nums">
                            <div className="flex flex-col items-end">
                              <span>
                                {data.data_sources?.ga4?.error ? (
                                  <span className="text-rose-400 font-semibold" title="GA4 API Error">Error</span>
                                ) : (
                                  c.sessions.toLocaleString()
                                )}
                              </span>
                              {c.meta_clicks !== undefined && c.meta_clicks > 0 && (
                                <span className="text-[10px] text-dark-text3 font-medium">from {c.meta_clicks.toLocaleString()} clicks</span>
                              )}
                            </div>
                          </td>
  
                          {/* Meta Purchase Amt */}
                          <td className="py-2 px-2 text-right align-middle text-dark-text2 font-bold tabular-nums">
                            {c.meta_purchase_value !== undefined && c.meta_purchase_value > 0 ? (
                              `$${c.meta_purchase_value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
                            ) : (
                              <span className="text-dark-text3">—</span>
                            )}
                          </td>
  
                          {/* Meta ROAS */}
                          <td className="py-2 px-2 text-right align-middle font-bold tabular-nums">
                            {c.meta_roas !== undefined && c.meta_spend !== undefined && c.meta_spend > 0 ? (
                              <span className={c.meta_roas >= 2 ? "text-emerald-400/80" : c.meta_roas >= 1 ? "text-amber-400/80" : "text-rose-400/80"}>
                                {c.meta_roas.toFixed(2)}x
                              </span>
                            ) : (
                              <span className="text-dark-text3">—</span>
                            )}
                          </td>
  
                          {/* Click Loss % */}
                          <td className="py-2 px-2 text-right align-middle font-bold tabular-nums">
                            {data.data_sources?.ga4?.error ? (
                              <span className="text-dark-text3">—</span>
                            ) : c.meta_clicks && c.meta_clicks > c.sessions ? (
                              (() => {
                                const loss = ((1 - c.sessions / c.meta_clicks) * 100);
                                return (
                                  <span className={loss > 70 ? "text-rose-400" : loss > 40 ? "text-amber-400" : "text-dark-text2"}>
                                    {loss.toFixed(1)}%
                                  </span>
                                );
                              })()
                            ) : c.meta_clicks !== undefined && c.meta_clicks > 0 ? (
                              <span className="text-emerald-400">0%</span>
                            ) : (
                              <span className="text-dark-text3">—</span>
                            )}
                          </td>
  
                          {/* Issue count bubbles */}
                          <td className="py-2 px-2 text-center align-middle">
                            {c.issues.length > 0 ? (
                              <div className="flex items-center justify-center gap-1">
                                {criticalCount > 0 && (
                                  <span className="text-[9px] font-extrabold bg-rose-500/15 text-rose-400 border border-rose-500/25 px-2 py-0.5 rounded-lg shadow-sm">
                                    {criticalCount}×
                                  </span>
                                )}
                                {warningCount > 0 && (
                                  <span className="text-[9px] font-extrabold bg-amber-500/15 text-amber-400 border border-amber-500/25 px-2 py-0.5 rounded-lg shadow-sm">
                                    {warningCount}×
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-[10px] text-dark-text3 font-medium">—</span>
                            )}
                          </td>
  
                          <td className="py-2 px-2 text-right align-middle rounded-r-xl">
                            <ChevronDown
                              size={14}
                              className={`transition-transform duration-300 text-dark-text3 group-hover:text-dark-text2 ${isExpanded ? "rotate-180 text-indigo-400" : ""}`}
                            />
                          </td>
                        </tr>
  
                        {/* ── Expanded Row Dashboard Detail ───────────────── */}
                        {isExpanded && (
                          <tr>
                            <td colSpan={9} className="p-0 bg-transparent">
                              <div className="bg-dark-bg2/80 backdrop-blur-md px-6 py-6 border border-dark-border/50 rounded-2xl my-2 space-y-6 shadow-inner">
                                
                                {/* Header inside row */}
                                <div className="flex items-center justify-between pb-3 border-b border-dark-border/40">
                                  <div className="flex items-center gap-3">
                                    <span className={`px-2.5 py-1 rounded-lg text-xs font-bold uppercase tracking-wider border ${
                                      criticalCount > 0 ? "bg-rose-500/10 text-rose-400 border-rose-500/25 shadow-[0_0_10px_rgba(244,63,94,0.05)]" :
                                      warningCount > 0 ? "bg-amber-500/10 text-amber-400 border-amber-500/25 shadow-[0_0_10px_rgba(245,158,11,0.05)]" :
                                      "bg-emerald-500/10 text-emerald-400 border-emerald-500/25 shadow-[0_0_10px_rgba(16,185,129,0.05)]"
                                    }`}>
                                      {criticalCount > 0 ? "Critical Findings" : warningCount > 0 ? "Warning Alerts" : "Campaign Healthy"}
                                    </span>
                                    <h4 className="text-sm font-extrabold text-dark-text tracking-tight">{c.name}</h4>
                                  </div>
                                  <div className="text-[9px] text-dark-text3 font-mono bg-dark-bg3 px-2 py-1 rounded border border-dark-border/40">Ad Diagnostics</div>
                                </div>
  
                                <AdsCampaignAdAudit
                                  campaignName={c.name}
                                  start={start}
                                  end={end}
                                  assignAdIssue={assignAdIssue}
                                  assignments={assignments}
                                />
  
                                {/* Two-column responsive layout */}
                                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2">
                                  
                                  {/* ── Left Side: Stats, Products & Landing Pages (7 cols) ── */}
                                  <div className="lg:col-span-12 space-y-5">
                                    <div className="space-y-4 rounded-2xl border border-dark-border/45 bg-dark-bg3/10 p-4">
                                      <div className="flex items-center justify-between gap-3">
                                        <h4 className="text-[10px] font-extrabold uppercase tracking-wider text-dark-text3 flex items-center gap-1.5">
                                          Destination Landing Pages ({c.landing_pages.length})
                                        </h4>
                                        <span className="text-[9px] text-dark-text3 bg-dark-bg2 border border-dark-border/50 rounded-lg px-2 py-1">
                                          Evidence + URLs
                                        </span>
                                      </div>
  
                                    {/* Stats Grid - Side by Side Comparison */}
                                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(360px,1.6fr)] gap-4">
                                      {/* Customer Acquisition Efficiency */}
                                      <div className="bg-dark-bg3/25 border border-dark-border/50 rounded-2xl p-4 space-y-3">
                                        <h5 className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-400 flex items-center gap-1">
                                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" /> Customer Acquisition
                                        </h5>
                                        <div className="grid grid-cols-2 gap-2 text-xs">
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">NC-ROAS</span>
                                            <div className="font-extrabold text-emerald-400 mt-1">
                                              {c.nc_roas !== undefined ? `${c.nc_roas.toFixed(2)}x` : "—"}
                                            </div>
                                          </div>
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">CAC</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {c.cac !== undefined ? `$${c.cac.toFixed(2)}` : "—"}
                                            </div>
                                          </div>
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">New Buyer %</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {c.new_customer_rate !== undefined ? `${c.new_customer_rate.toFixed(1)}%` : "—"}
                                            </div>
                                          </div>
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">New Buyers / Rev</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {c.new_customers !== undefined ? `${c.new_customers} / $${c.new_customer_revenue?.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—"}
                                            </div>
                                          </div>
                                        </div>
                                      </div>
  
                                      {/* GA4 Verified Metrics */}
                                      <div className={`border rounded-2xl p-4 space-y-3 ${
                                        data.data_sources?.ga4?.error 
                                          ? "bg-rose-500/[0.02] border-rose-500/20" 
                                          : "bg-dark-bg3/25 border-dark-border/50"
                                      }`}>
                                        <h5 className={`text-[10px] font-extrabold uppercase tracking-widest flex items-center gap-1 ${
                                          data.data_sources?.ga4?.error ? "text-rose-400" : "text-emerald-400"
                                        }`}>
                                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                            data.data_sources?.ga4?.error ? "bg-rose-400" : "bg-emerald-400"
                                          }`} /> 
                                          {data.data_sources?.ga4?.error ? "GA4 API Error" : "GA4 Verified"}
                                        </h5>
                                        <div className="grid grid-cols-2 gap-2 text-xs">
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5 col-span-2">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">GA4 Revenue</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {data.data_sources?.ga4?.error ? (
                                                <span className="text-dark-text3">—</span>
                                              ) : (
                                                `$${c.revenue.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
                                              )}
                                            </div>
                                          </div>
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">Sessions</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {data.data_sources?.ga4?.error ? (
                                                <span className="text-dark-text3">—</span>
                                              ) : (
                                                c.sessions.toLocaleString()
                                              )}
                                            </div>
                                          </div>
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">Conv Rate %</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {data.data_sources?.ga4?.error ? (
                                                <span className="text-dark-text3">—</span>
                                              ) : (
                                                `${c.conversion_rate.toFixed(2)}%`
                                              )}
                                            </div>
                                          </div>
                                        </div>
                                      </div>
  
                                      {/* Meta Ads API Metrics */}
                                      <div className="bg-dark-bg3/25 border border-dark-border/50 rounded-2xl p-4 space-y-3">
                                        <h5 className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-400 flex items-center gap-1">
                                          <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0" /> Meta API Reports
                                        </h5>
                                        <div className="grid grid-cols-2 gap-2 text-xs">
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">Meta Spend</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {c.meta_spend !== undefined && c.meta_spend > 0 ? `$${c.meta_spend.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—"}
                                            </div>
                                          </div>
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">Meta ROAS</span>
                                            <div className="font-extrabold text-indigo-400 mt-1">
                                              {c.meta_roas !== undefined && c.meta_roas > 0 ? `${c.meta_roas.toFixed(2)}x` : "—"}
                                            </div>
                                          </div>
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">Ad Clicks</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {c.meta_clicks !== undefined ? c.meta_clicks.toLocaleString() : "—"}
                                            </div>
                                          </div>
                                          <div className="bg-dark-bg3/40 border border-dark-border/40 rounded-xl p-2.5">
                                            <span className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">Ad CTR / Freq</span>
                                            <div className="font-extrabold text-dark-text mt-1">
                                              {c.meta_ctr !== undefined && c.meta_frequency !== undefined ? `${c.meta_ctr}% / ${c.meta_frequency}x` : "—"}
                                            </div>
                                          </div>
                                        </div>
                                      </div>
  
                                      {/* Landing Page URLs */}
                                      <div className="bg-dark-bg3/25 border border-dark-border/50 rounded-2xl p-4 space-y-3">
                                        <h5 className="text-[10px] font-extrabold uppercase tracking-widest text-sky-400 flex items-center gap-1">
                                          <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" /> Landing URLs
                                        </h5>
                                        {c.landing_pages.length > 0 ? (
                                          <div className="grid grid-cols-1 gap-1.5 max-h-[136px] overflow-y-auto pr-1">
                                            {c.landing_pages.map((lp, i) => (
                                              <div key={i} className="flex items-center justify-between gap-2 bg-dark-bg3/40 border border-dark-border/40 hover:border-dark-border2 rounded-xl px-2.5 py-2 transition-all">
                                                <span className="min-w-0 truncate text-[9.5px] font-mono text-dark-text2" title={lp}>{lp}</span>
                                                <a
                                                  href={lp.startsWith("http") ? lp : `https://thedressoutlet.com${lp}`}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  onClick={e => e.stopPropagation()}
                                                  className="text-indigo-400 hover:text-indigo-300 shrink-0 transition-colors flex items-center gap-1 text-[9px] font-semibold"
                                                >
                                                  Visit <ExternalLink size={9} />
                                                </a>
                                              </div>
                                            ))}
                                          </div>
                                        ) : (
                                          <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-[10px] text-amber-300">
                                            No landing pages returned for this campaign.
                                          </div>
                                        )}
                                      </div>
                                    </div>
  
                                    {/* Traffic Delivery Funnel */}
                                    {c.meta_clicks !== undefined && c.meta_clicks > 0 && (
                                      <div className="space-y-2">
                                        <h4 className="text-[9px] font-extrabold uppercase tracking-wider text-dark-text3">
                                          Traffic Delivery Funnel
                                        </h4>
                                        <div className="bg-dark-bg3/10 border border-dark-border/30 rounded-xl p-3 flex items-center justify-between gap-2 text-center text-xs">
                                          <div className="flex-1">
                                            <div className="text-[10px] text-dark-text3 uppercase font-extrabold">Meta Clicks</div>
                                            <div className="text-sm font-extrabold text-dark-text mt-1">{c.meta_clicks.toLocaleString()}</div>
                                          </div>
                                          <ArrowRight size={12} className="text-dark-text3" />
                                          <div className="flex-1">
                                            <div className="text-[10px] text-dark-text3 uppercase font-extrabold">GA4 Sessions</div>
                                            <div className="text-sm font-extrabold text-dark-text mt-1">
                                              {data.data_sources?.ga4?.error ? (
                                                <span className="text-rose-400 font-semibold" title="GA4 API Error">Error</span>
                                              ) : (
                                                c.sessions.toLocaleString()
                                              )}
                                            </div>
                                            {!data.data_sources?.ga4?.error && c.meta_clicks > c.sessions && (
                                              <div className="text-[9px] text-rose-400 font-semibold mt-0.5">
                                                - {((1 - c.sessions / c.meta_clicks) * 100).toFixed(0)}% loss
                                              </div>
                                            )}
                                          </div>
                                          <ArrowRight size={12} className="text-dark-text3" />
                                          <div className="flex-1">
                                            <div className="text-[10px] text-dark-text3 uppercase font-extrabold">Shopify Orders</div>
                                            <div className="text-sm font-extrabold text-dark-text mt-1">{c.transactions.toLocaleString()}</div>
                                            {!data.data_sources?.ga4?.error && c.sessions > 0 && (
                                              <div className="text-[9px] text-emerald-400 font-semibold mt-0.5">
                                                {c.conversion_rate.toFixed(1)}% conv
                                              </div>
                                            )}
                                          </div>
                                        </div>
                                      </div>
                                    )}
  
                                    </div>
  
                                    {/* International traffic breakdown */}
                                    {c.international_breakdown?.length > 0 && (
                                      <div className="space-y-2">
                                        <h4 className="text-[9px] font-extrabold uppercase tracking-wider text-dark-text3 flex items-center gap-1.5">
                                          <Globe size={10} className="text-blue-400" /> International Traffic breakdown
                                        </h4>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-dark-bg3/10 border border-dark-border/30 rounded-xl p-3">
                                          {(() => {
                                            const max = Math.max(...c.international_breakdown.map(r => r.sessions), 1);
                                            return c.international_breakdown.map((row, i) => (
                                              <div key={i} className="flex items-center gap-3">
                                                <span className="w-20 text-[10px] text-dark-text2 truncate shrink-0">{row.country}</span>
                                                <div className="flex-1 h-2 bg-dark-bg3 rounded-full overflow-hidden p-[1px] border border-dark-border/40">
                                                  <div className="h-full rounded-full bg-gradient-to-r from-blue-600 to-indigo-500" style={{ width: `${(row.sessions / max) * 100}%` }} />
                                                </div>
                                                <span className="w-12 text-right text-[10px] text-dark-text3 font-mono tabular-nums shrink-0">
                                                  {row.sessions.toLocaleString()}
                                                </span>
                                              </div>
                                            ));
                                          })()}
                                        </div>
                                      </div>
                                    )}
                                  </div>
  
                                  {/* ── Right Side: Shopify Attribution receipt, Product risks, Audit findings (5 cols) ── */}
                                  <div className="lg:col-span-12 space-y-5">
                                    
                                    {/* Shopify Attribution Receipt */}
                                    {c.shopify_attribution && c.shopify_attribution.orders > 0 && (
                                      <div className="bg-dark-bg3/45 border border-dark-border/60 border-dashed rounded-2xl p-4 shadow-xl relative overflow-hidden font-sans">
                                        <div className="absolute top-0 right-0 w-16 h-16 bg-blue-500/5 rounded-bl-full pointer-events-none" />
                                        <div className="flex items-center gap-2 mb-3 border-b border-dark-border/40 pb-2">
                                          <Download size={12} className="text-blue-400 rotate-180" />
                                          <span className="text-[9px] font-extrabold uppercase tracking-widest text-blue-400">Shopify UTM Order Receipt</span>
                                        </div>
                                        <div className="space-y-1.5 text-xs text-dark-text2">
                                          <div className="flex justify-between font-mono">
                                            <span>Attributed Revenue:</span>
                                            <span className="font-extrabold text-emerald-400">${c.shopify_attribution.revenue.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                          </div>
                                          <div className="flex justify-between font-mono">
                                            <span>Attributed Orders:</span>
                                            <span className="font-bold text-dark-text">{c.shopify_attribution.orders} checkouts</span>
                                          </div>
                                          <div className="flex justify-between font-mono">
                                            <span>Items Purchased:</span>
                                            <span className="text-dark-text3">{c.shopify_attribution.items} units</span>
                                          </div>
                                          {c.shopify_attribution.stores && c.shopify_attribution.stores.length > 0 && (
                                            <div className="flex justify-between text-[10px] pt-1.5 border-t border-dark-border/20">
                                              <span className="text-dark-text3">Target Shopify Stores:</span>
                                              <span className="font-mono text-dark-text2 uppercase">{c.shopify_attribution.stores.join(", ")}</span>
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    )}
  
                                    {/* Product Risks Panel */}
                                    {c.product_risks && c.product_risks.length > 0 && (
                                      <div className="space-y-2">
                                        <h4 className="text-[9px] font-extrabold uppercase tracking-wider text-rose-400 flex items-center gap-1.5">
                                          <AlertTriangle size={11} /> Shopify Product Risks ({c.product_risks.length})
                                        </h4>
                                        <div className="space-y-2">
                                          {c.product_risks.map((pr, idx) => (
                                            <div key={idx} className="flex gap-3 bg-red-500/[0.03] border border-red-500/20 hover:border-red-500/40 transition-colors rounded-xl p-3 items-center">
                                              {pr.image_url ? (
                                                <img src={pr.image_url} alt={pr.name} className="w-12 h-12 object-cover rounded-lg border border-dark-border/60 shrink-0 bg-dark-bg" />
                                              ) : (
                                                <div className="w-12 h-12 rounded-lg border border-dark-border/60 shrink-0 bg-dark-bg3 flex items-center justify-center text-dark-text3">
                                                  No Img
                                                </div>
                                              )}
                                              <div className="min-w-0 flex-1">
                                                <div className="text-[11px] font-bold text-dark-text truncate" title={pr.name}>{pr.name || "Unknown Product"}</div>
                                                <div className="text-[9px] font-mono text-dark-text3 mt-0.5">SKU: {pr.sku || "N/A"} · Store: <span className="uppercase">{pr.store || "N/A"}</span></div>
                                                <div className="text-[10px] text-rose-400 font-semibold mt-1 flex items-center gap-1">
                                                  <span className="w-1.5 h-1.5 rounded-full bg-rose-400 inline-block animate-pulse" /> {pr.reason}
                                                </div>
                                              </div>
                                              {pr.product_url && (
                                                <a
                                                  href={pr.product_url}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="p-1.5 hover:bg-dark-bg3 border border-dark-border hover:border-red-500/30 text-dark-text3 hover:text-rose-400 rounded-lg transition-all shrink-0"
                                                  title="Open in Shopify Store"
                                                >
                                                  <ExternalLink size={11} />
                                                </a>
                                              )}
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    )}
  
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table></ColorableTable>
            </div>
          )}
        </div>
  
        {assignTask && (
          <AdsWorkOrderModal
            task={assignTask}
            onClose={() => setAssignTask(null)}
            onSuccess={workOrder => {
              rememberAssignment(workOrder);
              setAssignTask(null);
            }}
          />
        )}
      </div>
    );
  };

  return (
    <PageLoadingBoundary className="!h-auto !flex-none" name="Ads Audit" skeletonKey="ads:audit" contentOnly loading={initialLoading} error={!loading && Boolean(error || !data)}>
      {renderContent()}
    </PageLoadingBoundary>
  );
}

interface AdsCampaignAdAuditProps {
  campaignName: string;
  start: string;
  end: string;
  assignAdIssue: (campaignName: string, ad: any, issue: any, index: number) => void;
  assignments: Record<string, any>;
}

function AdsCampaignAdAudit({ campaignName, start, end, assignAdIssue, assignments }: AdsCampaignAdAuditProps) {
  const { currentData: data, isFetching, isError } = useGetAdsCampaignMetaHierarchyQuery(
    { name: campaignName, start, end },
    { skip: !campaignName || !start || !end }
  );

  const accountId = data?.account_id;

  const money = (v: number) => `$${(v || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const compactMoney = (v: number) => `$${(v || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

  const ads = useMemo(() => {
    if (!data?.ad_sets) return [];
    const allAds: any[] = [];
    for (const adset of data.ad_sets) {
      for (const ad of adset.ads ?? []) allAds.push({ ...ad, adset_name: adset.name });
    }
    return allAds;
  }, [data]);

  const auditedAds = useMemo(() => {
    return ads
      .map((ad) => ({ ...ad, issues: buildAdAuditIssues(ad) }))
      .sort((a, b) => {
        const sevA = Math.min(...(a.issues.length ? a.issues.map((i: any) => severityOrder(i.severity)) : [9]));
        const sevB = Math.min(...(b.issues.length ? b.issues.map((i: any) => severityOrder(i.severity)) : [9]));
        if (sevA !== sevB) return sevA - sevB;
        return (b.spend ?? 0) - (a.spend ?? 0);
      });
  }, [ads]);

  const flaggedAdCount = auditedAds.filter(ad => ad.issues.length > 0).length;
  const totalAdIssueCount = auditedAds.reduce((n, ad) => n + ad.issues.length, 0);

  if (isFetching) {
    return <PageLoadingBoundary compact loading={!!(isFetching)} skeleton={(
      <BodySkeleton name="Ads Audit" kind="table" labels={["Ad","Status","Issues"]} rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  if (isError) {
    return <PageLoadingBoundary compact loading={!!(isFetching)} skeleton={(
      <BodySkeleton name="Ads Audit" kind="table" labels={["Ad","Status","Issues"]} rows={4} />
    )}>{<div className="text-xs text-rose-400 py-2 border-t border-dark-border/40 pt-5 mt-5">Failed to load ad-level audit details.</div>}</PageLoadingBoundary>;
  }

  return <PageLoadingBoundary compact loading={!!(isFetching)} skeleton={(
      <BodySkeleton name="Ads Audit" kind="table" labels={["Ad","Status","Issues"]} rows={4} />
    )}>{(
    <div className="space-y-4 border-t border-dark-border/40 pt-5 mt-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-400 flex items-center gap-1.5">
            <MonitorPlay size={12} /> Ad-Level Audit & Issues
            <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-indigo-500/10 border border-indigo-500/20 text-indigo-300">
              {flaggedAdCount} flagged · {totalAdIssueCount} issues · {auditedAds.length} ads
            </span>
          </h4>
          <p className="text-[10px] text-dark-text3 mt-1">
            Matched Meta ads for this campaign. Flagged ads are shown first; healthy ads remain visible for context.
          </p>
        </div>
        <span className="text-[9px] text-dark-text3 bg-dark-bg3 px-2 py-1 rounded-lg border border-dark-border/40 font-semibold uppercase tracking-wider whitespace-nowrap">
          Meta Creative Level
        </span>
      </div>

      {auditedAds.length === 0 ? (
        <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-xs text-amber-300">
          <div className="font-extrabold uppercase tracking-wider text-[10px] mb-1">No Meta ads matched this campaign</div>
          <div className="text-amber-300/80 leading-relaxed">
            This looks like a GA4/UTM campaign name that does not match the Meta campaign name. Meta ad cards require exact campaign-name matching. Next fix is adding a campaign-name mapping table.
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          {auditedAds.map((ad: any) => (
            <div key={ad.id} className={`bg-dark-bg3/10 border rounded-2xl p-3.5 space-y-3 transition-colors ${ad.issues.length ? "border-red-500/20 hover:border-red-500/35" : "border-dark-border/45 hover:border-emerald-500/25"}`}>
              <div className="flex items-start gap-3 pb-3 border-b border-dark-border/25">
                {ad.thumbnail_url ? (
                  <img src={ad.thumbnail_url} alt="" className="w-14 h-14 rounded-xl object-cover border border-dark-border/60 shrink-0 bg-dark-bg" />
                ) : (
                  <div className="w-14 h-14 rounded-xl border border-dark-border/60 shrink-0 bg-dark-bg3 flex items-center justify-center text-dark-text3">
                    <MonitorPlay size={14} />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 font-sans">
                      <div className="flex items-center gap-1.5">
                        <div className="text-xs font-extrabold text-dark-text truncate max-w-[150px]" title={ad.name}>{ad.name}</div>
                        {accountId && ad.id && (
                          <a
                            href={`https://adsmanager.facebook.com/adsmanager/manage/ads?act=${accountId}&business_id=2781673898822047&selected_ad_ids=${ad.id}&selected_campaign_nav_source=ads_reporting&selected_nav_source=reporting&breakdown_regrouping=true&nav_source=reporting&campaign_reporting_pivot=true&insights_date_preset=last_30d${start && end ? `&insights_date=${start}_${end}` : ""}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-dark-text3 hover:text-indigo-400 shrink-0 ml-1"
                            title="Open Ad in Meta Ads Manager"
                          >
                            <ExternalLink size={10} />
                          </a>
                        )}
                      </div>
                      {ad.adset_name && <div className="text-[9px] text-dark-text3 mt-0.5 truncate">Ad set: {ad.adset_name}</div>}
                    </div>
                    <span className={ad.roas >= 2.0 ? "text-[10px] font-extrabold text-emerald-400" : ad.roas >= 1.0 ? "text-[10px] font-extrabold text-amber-400" : "text-[10px] font-extrabold text-rose-400"}>
                      {ad.roas.toFixed(2)}x
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 mt-2">
                    <div className="rounded-lg border border-dark-border/35 bg-dark-bg2/60 px-2 py-1">
                      <div className="text-[8px] uppercase text-dark-text3 font-bold">Spend</div>
                      <div className="text-[10px] text-dark-text2 font-bold tabular-nums">{compactMoney(ad.spend)}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border/35 bg-dark-bg2/60 px-2 py-1">
                      <div className="text-[8px] uppercase text-dark-text3 font-bold">Clicks</div>
                      <div className="text-[10px] text-dark-text2 font-bold tabular-nums">{(ad.clicks || 0).toLocaleString()}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border/35 bg-dark-bg2/60 px-2 py-1">
                      <div className="text-[8px] uppercase text-dark-text3 font-bold">Purch</div>
                      <div className="text-[10px] text-dark-text2 font-bold tabular-nums">{ad.purchases || 0}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border/35 bg-dark-bg2/60 px-2 py-1">
                      <div className="text-[8px] uppercase text-dark-text3 font-bold">Freq</div>
                      <div className="text-[10px] text-dark-text2 font-bold tabular-nums">{(ad.frequency || 0).toFixed(1)}x</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 mt-1.5">
                    <div className="rounded-lg border border-dark-border/35 bg-dark-bg2/40 px-2 py-1">
                      <div className="text-[8px] uppercase text-dark-text3 font-bold">Impr</div>
                      <div className="text-[10px] text-dark-text2 font-bold tabular-nums">{(ad.impressions || 0).toLocaleString()}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border/35 bg-dark-bg2/40 px-2 py-1">
                      <div className="text-[8px] uppercase text-dark-text3 font-bold">CTR</div>
                      <div className="text-[10px] text-dark-text2 font-bold tabular-nums">{(ad.ctr || 0).toFixed(2)}%</div>
                    </div>
                    <div className="rounded-lg border border-dark-border/35 bg-dark-bg2/40 px-2 py-1">
                      <div className="text-[8px] uppercase text-dark-text3 font-bold">CPC</div>
                      <div className="text-[10px] text-dark-text2 font-bold tabular-nums">${(ad.cpc || 0).toFixed(2)}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border/35 bg-dark-bg2/40 px-2 py-1">
                      <div className="text-[8px] uppercase text-dark-text3 font-bold">Video</div>
                      <div className="text-[10px] text-dark-text2 font-bold tabular-nums">{(ad.video_views || 0).toLocaleString()}</div>
                    </div>
                  </div>
                  <div className="mt-2 flex items-center gap-2 text-[9px] text-dark-text3">
                    <span className="font-bold uppercase tracking-wide">Landing:</span>
                    {ad.landing_page_url ? (
                      <a href={ad.landing_page_url} target="_blank" rel="noopener noreferrer" className="text-indigo-300 hover:text-indigo-200 truncate max-w-[300px] flex items-center gap-1">
                        {ad.landing_page_url.replace(/^https?:\/\//, "").slice(0, 44)} <ExternalLink size={8} />
                      </a>
                    ) : (
                      <span className="text-amber-300/80">Not returned by Meta creative API</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                {ad.issues.length === 0 && (
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-[10px] text-emerald-300">
                    <CheckCircle2 size={12} className="shrink-0" />
                    No individual ad issues detected for this creative.
                  </div>
                )}
                {ad.issues.map((issue: any, idx: number) => {
                  const ic = issueColors(issue.severity);
                  const IIcon = issueIcon(issue.type);
                  const sourceId = `ads_audit:${campaignName}:ad:${ad.name}:${issue.type}:${idx + 1}`;
                  return (
                    <div key={idx} className={`rounded-xl p-3 border border-dark-border/30 ${ic.rowBg}`} style={{ borderLeftColor: ic.accent, borderLeftWidth: 3 }}>
                      <div className="flex items-start gap-2">
                        <div className={`shrink-0 w-6 h-6 rounded-md flex items-center justify-center ${ic.iconBg}`}>
                          <IIcon size={11} />
                        </div>
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-[10px] font-extrabold text-dark-text">{issue.type.replace(/_/g, " ").replace(/\b\w/g, (l: string) => l.toUpperCase())}</span>
                            <span className={`${ic.badge} text-[8px] px-1 py-0.2 rounded`}>{issue.severity}</span>
                          </div>
                          <p className="text-[10.5px] text-dark-text2 leading-relaxed">{issue.description}</p>
                          <div className="text-[9.5px] text-dark-text3 bg-dark-bg3/45 rounded-lg px-2 py-1.5 border border-dark-border/20">
                            <span className="font-semibold text-dark-text2">Fix: </span>{issue.recommendation}
                          </div>
                          <div className="flex justify-end pt-1">
                            <AdsAssignmentControl
                              assignment={assignments[sourceId]}
                              onAssign={() => assignAdIssue(campaignName, ad, issue, idx)}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )}</PageLoadingBoundary>;
}

