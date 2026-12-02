import ColorableTable from "../../table/ColorableTable";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useMemo, useState } from "react";
import { AlertTriangle, AlertCircle, CheckCircle2, Users, ArrowRight, ExternalLink, Info, TrendingUp, MonitorPlay } from "lucide-react";
import { useGetMetaJourneyQuery } from "../../../store/metaAdsApi";
import AdsCampaignMetaHierarchy from "../AdsCampaignMetaHierarchy";

// ─── Constants ────────────────────────────────────────────────────────────────

const AGE_GROUPS = ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"] as const;
type AgeGroup = typeof AGE_GROUPS[number];

const AGE_COLORS: Record<AgeGroup, string> = {
  "18-24": "#8b5cf6", // violet
  "25-34": "#6366f1", // indigo
  "35-44": "#06b6d4", // cyan
  "45-54": "#f59e0b", // amber
  "55-64": "#f97316", // orange
  "65+":   "#ef4444", // red
};

// ─── Intent detection ─────────────────────────────────────────────────────────

function detectIntent(name: string): { label: string; ages: AgeGroup[] } | null {
  const n = name.toLowerCase();
  if (/prom|grad|teen|youth|junior|sweet/.test(n)) {
    return { label: "18–34", ages: ["18-24", "25-34"] };
  }
  if (/mob|mother|bride|wedding|mature|grandmother|grand|senior/.test(n)) {
    return { label: "45+", ages: ["45-54", "55-64", "65+"] };
  }
  return null;
}

function cellOpacity(spend: number, maxSpend: number): number {
  if (maxSpend === 0 || spend === 0) return 0;
  return Math.max(0.06, (spend / maxSpend) * 0.85);
}

// ─── Stacked bar (age) ─────────────────────────────────────────────────────────

function AgeBar({ ageSpends, totalSpend }: { ageSpends: Record<string, number>; totalSpend: number }) {
  if (totalSpend === 0) return <div className="h-2.5 bg-dark-bg3 rounded-full" />;
  return (
    <div className="flex h-2.5 w-full rounded-full overflow-hidden">
      {AGE_GROUPS.map((ag) => {
        const pct = ((ageSpends[ag] ?? 0) / totalSpend) * 100;
        if (pct < 0.5) return null;
        return (
          <div
            key={ag}
            style={{ width: `${pct}%`, backgroundColor: AGE_COLORS[ag] }}
            title={`${ag}: ${pct.toFixed(1)}%`}
          />
        );
      })}
    </div>
  );
}

// ─── Gender bar ────────────────────────────────────────────────────────────────

function GenderBar({ female, male, other }: { female: number; male: number; other: number }) {
  const total = female + male + other;
  if (total === 0) return null;
  return (
    <div className="flex h-1.5 w-full rounded-full overflow-hidden mt-1">
      {female > 0 && (
        <div style={{ width: `${(female / total) * 100}%`, backgroundColor: "#ec4899" }} title={`Female: ${((female/total)*100).toFixed(0)}%`} />
      )}
      {male > 0 && (
        <div style={{ width: `${(male / total) * 100}%`, backgroundColor: "#3b82f6" }} title={`Male: ${((male/total)*100).toFixed(0)}%`} />
      )}
      {other > 0 && (
        <div style={{ width: `${(other / total) * 100}%`, backgroundColor: "rgb(var(--chart-axis))" }} title={`Other: ${((other/total)*100).toFixed(0)}%`} />
      )}
    </div>
  );
}

// ─── Funnel Helpers ───────────────────────────────────────────────────────────

function fmtRate(num: number, denom: number): string {
  if (!denom || denom === 0) return "—";
  return ((num / denom) * 100).toFixed(2) + "%";
}

function rateColor(num: number, denom: number): string {
  if (!denom || denom === 0) return "text-dark-text3";
  const pct = (num / denom) * 100;
  if (pct > 2) return "text-emerald-400";
  if (pct > 0.5) return "text-amber-400";
  return "text-red-400";
}

function FunnelStep({
  label, count, prevCount, isFirst,
}: {
  label: string; count: number; prevCount?: number; isFirst?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5 shrink-0">
      {!isFirst && (
        <div className="flex flex-col items-center gap-0.5">
          <ArrowRight size={14} className="text-dark-text3/40" />
          {prevCount !== undefined && (
            <span className={`text-[9px] font-bold tabular-nums ${rateColor(count, prevCount)}`}>
              {fmtRate(count, prevCount)}
            </span>
          )}
        </div>
      )}
      <div className="bg-dark-bg3 border border-dark-border rounded-lg px-3 py-2 flex flex-col items-center gap-0.5 min-w-[80px]">
        <span className="text-[9px] text-dark-text3 uppercase tracking-wider font-semibold">{label}</span>
        <span className="text-xs font-bold text-dark-text tabular-nums">
          {count >= 1000 ? `${(count / 1000).toFixed(1)}k` : count.toLocaleString()}
        </span>
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

interface Props {
  campaign: any;
  start: string;
  end: string;
  initialTab?: "delivery" | "journey" | "demographics";
  tabs?: Array<"delivery" | "journey" | "demographics">;
  embedded?: boolean;
}

export default function MetaCampaignDrilldown({ campaign, start, end, initialTab = "delivery", tabs, embedded = false }: Props) {
  const availableTabs = tabs ?? ["delivery", "journey", "demographics"];
  const [activeTab, setActiveTab] = useState<"delivery" | "journey" | "demographics">(
    availableTabs.includes(initialTab) ? initialTab : availableTabs[0]
  );

  // Fetch GA4 Customer Journey details
  const { data: journeyData, isLoading: journeyLoading } = useGetMetaJourneyQuery({ start, end });

  // Match current campaign in the GA4 journeys array
  const journey = useMemo(() => {
    if (!journeyData?.journeys) return null;
    return journeyData.journeys.find(
      (j: any) => j.campaign.toLowerCase() === campaign.name.toLowerCase()
    );
  }, [journeyData, campaign.name]);

  // Fallback funnel using Meta local metrics
  const displayFunnel = useMemo(() => {
    if (journey) return journey;
    return {
      campaign: campaign.name,
      spend: campaign.spend,
      roas: campaign.spend > 0 ? campaign.purchase_value / campaign.spend : 0.0,
      funnel: {
        impressions: campaign.impressions || 0,
        clicks: campaign.clicks || 0,
        view_content: campaign.view_content || 0,
        add_to_cart: campaign.add_to_cart || 0,
        purchases: campaign.purchases || 0,
      },
      ga4_channels: [],
      top_landing_pages: [],
    };
  }, [journey, campaign]);

  // Heatmap calculations for this specific campaign
  const heatmap = useMemo(() => {
    const grid: Record<AgeGroup, { female: number; male: number; other: number }> = {
      "18-24": { female: 0, male: 0, other: 0 },
      "25-34": { female: 0, male: 0, other: 0 },
      "35-44": { female: 0, male: 0, other: 0 },
      "45-54": { female: 0, male: 0, other: 0 },
      "55-64": { female: 0, male: 0, other: 0 },
      "65+":   { female: 0, male: 0, other: 0 },
    };

    const demo = campaign.demographics;
    if (!demo || !demo.age_groups) return { grid, maxFemale: 1, maxMale: 1, maxOther: 1 };

    const ag = demo.age_groups as Record<AgeGroup, { spend: number; purchases: number }>;
    const gf = demo.female?.spend ?? 0;
    const gm = demo.male?.spend ?? 0;
    const go = demo.other?.spend ?? 0;
    const gt = gf + gm + go;

    for (const age of AGE_GROUPS) {
      const ageSpend = ag[age]?.spend ?? 0;
      const frac = gt > 0 ? ageSpend / gt : 0;
      grid[age].female = gf * frac;
      grid[age].male   = gm * frac;
      grid[age].other  = go * frac;
    }

    const maxFemale = Math.max(...AGE_GROUPS.map((a) => grid[a].female), 1);
    const maxMale   = Math.max(...AGE_GROUPS.map((a) => grid[a].male),   1);
    const maxOther  = Math.max(...AGE_GROUPS.map((a) => grid[a].other),  1);

    return { grid, maxFemale, maxMale, maxOther };
  }, [campaign]);

  // Gender column totals for this campaign
  const genderTotals = useMemo(() => {
    return {
      female: AGE_GROUPS.reduce((s, a) => s + heatmap.grid[a].female, 0),
      male:   AGE_GROUPS.reduce((s, a) => s + heatmap.grid[a].male,   0),
      other:  AGE_GROUPS.reduce((s, a) => s + heatmap.grid[a].other,  0),
    };
  }, [heatmap]);

  // Target mismatch check
  const mismatch = useMemo(() => {
    const demo = campaign.demographics;
    if (!demo || !demo.age_groups) return null;

    const intent = detectIntent(campaign.name ?? "");
    if (!intent) return null;

    const ag = demo.age_groups as Record<AgeGroup, { spend: number; purchases: number }>;
    const totalSpend = AGE_GROUPS.reduce((s, a) => s + (ag[a]?.spend ?? 0), 0);
    if (totalSpend === 0) return null;

    const intendedSpend = intent.ages.reduce((s, a) => s + (ag[a]?.spend ?? 0), 0);
    const nonIntendedSpend = totalSpend - intendedSpend;
    const mismatchPct = (nonIntendedSpend / totalSpend) * 100;

    // Find actual top spending age group
    const topAge = AGE_GROUPS.reduce(
      (best, a) => ((ag[a]?.spend ?? 0) > (ag[best]?.spend ?? 0) ? a : best),
      AGE_GROUPS[0]
    );

    return {
      intent: intent.label,
      topAge,
      mismatchPct,
      isAlert: mismatchPct > 40,
    };
  }, [campaign]);

  // Single campaign age data for bars
  const campaignAgeDetails = useMemo(() => {
    const demo = campaign.demographics;
    if (!demo || !demo.age_groups) return null;

    const ag = demo.age_groups as Record<AgeGroup, { spend: number; purchases: number }>;
    const totalAgeSpend = AGE_GROUPS.reduce((s, a) => s + (ag[a]?.spend ?? 0), 0);
    const ageSpends: Record<string, number> = {};
    for (const a of AGE_GROUPS) ageSpends[a] = ag[a]?.spend ?? 0;

    const topAgeByPurchases = AGE_GROUPS.reduce(
      (best, a) => ((ag[a]?.purchases ?? 0) > (ag[best]?.purchases ?? 0) ? a : best),
      AGE_GROUPS[0]
    );

    return {
      ageSpends,
      totalAgeSpend,
      topAgeByPurchases,
      female: demo.female?.spend ?? 0,
      male:   demo.male?.spend   ?? 0,
      other:  demo.other?.spend  ?? 0,
    };
  }, [campaign]);

  const topColor = campaignAgeDetails
    ? (AGE_COLORS[campaignAgeDetails.topAgeByPurchases as AgeGroup] ?? "#6366f1")
    : "#6366f1";

  return (
    <div className={`${embedded ? "" : "bg-dark-bg border border-dark-border/40 rounded-xl p-3 mt-1 shadow-inner"} space-y-4`}>
      {/* ─── Tabs Navigation ───────────────────────────────────────────────── */}
      <div className="flex items-center gap-1 bg-dark-bg2 border border-dark-border/40 rounded-lg p-1 w-max">
        {([
          ["delivery", "delivery", MonitorPlay],
          ["journey", "Customer Journey", TrendingUp],
          ["demographics", "Demographics", Users],
        ] as const).filter(([key]) => availableTabs.includes(key)).map(([key, label, Icon]) => (
          <button
            key={key}
            onClick={() => setActiveTab(key)}
            className={`px-3 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all ${
              activeTab === key
                ? "bg-indigo-500/10 text-indigo-300 border border-indigo-500/20"
                : "text-dark-text3 hover:text-dark-text hover:bg-dark-bg3/30 border border-transparent"
            }`}
          >
            <Icon size={11} />
            {label}
          </button>
        ))}
      </div>

      {/* ─── Tab 1: Delivery Hierarchy (Existing Ads Breakdown) ────────────── */}
      {activeTab === "delivery" && (
        <AdsCampaignMetaHierarchy 
          campaign={campaign.name} 
          start={start} 
          end={end} 
          campaignId={campaign.id}
          accountId={campaign.account_id}
        />
      )}

      {/* ─── Tab 2: Customer Journey Funnel ────────────────────────────────── */}
      {activeTab === "journey" && (
        <div className="space-y-4">
          {<PageLoadingBoundary compact loading={!!(journeyLoading)} skeleton={<BodySkeleton name="Meta Campaign Drilldown" kind="table" labels={["Channel","Sessions","Revenue","Orders"]} rows={4} />}>{journeyLoading ? null : (
            <div className="bg-dark-bg2 border border-dark-border/50 rounded-xl p-4 space-y-4">
              
              {/* Funnel title */}
              <div className="text-[10px] font-bold text-dark-text3 uppercase tracking-wider flex items-center gap-1.5 border-b border-dark-border/30 pb-2">
                <TrendingUp size={12} className="text-indigo-400" />
                Funnel Conversion Analysis
              </div>

              {/* Pixel & Tracking Discrepancy Alerts */}
              {displayFunnel.funnel.view_content > displayFunnel.funnel.clicks && (
                <div className="flex items-start gap-2 bg-amber-500/10 border border-amber-500/20 rounded-lg p-2.5 text-amber-300">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <div className="text-[10.5px] leading-snug">
                    <span className="font-bold">Pixel & Tracking Discrepancy:</span> View Content ({displayFunnel.funnel.view_content.toLocaleString()}) exceeds Clicks ({displayFunnel.funnel.clicks.toLocaleString()}). This suggests potential double-firing of events, cookie consent blockages, or page-load latency click loss.
                  </div>
                </div>
              )}

              {/* Horizontal funnel steps flow */}
              <div className="flex items-center gap-1 overflow-x-auto pb-2 border-b border-dark-border/10">
                <FunnelStep label="Impressions" count={displayFunnel.funnel.impressions} isFirst />
                <FunnelStep label="Clicks" count={displayFunnel.funnel.clicks} prevCount={displayFunnel.funnel.impressions} />
                <FunnelStep label="View Content" count={displayFunnel.funnel.view_content} prevCount={displayFunnel.funnel.clicks} />
                <FunnelStep label="Add to Cart" count={displayFunnel.funnel.add_to_cart} prevCount={displayFunnel.funnel.view_content} />
                <FunnelStep label="Purchases" count={displayFunnel.funnel.purchases} prevCount={displayFunnel.funnel.add_to_cart} />
              </div>

              {/* Attribution Gap Diagnostics */}
              {displayFunnel.attribution_comparison && (
                <div className="bg-dark-bg3/30 border border-dark-border/40 rounded-xl p-3 space-y-2">
                  <div className="text-[9px] font-bold text-dark-text3 uppercase tracking-wider flex items-center gap-1.5">
                    <AlertCircle size={11} className="text-indigo-400" />
                    Attribution Gap Diagnostics
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[8.5px] font-semibold text-dark-text3 uppercase tracking-wide">Meta Purchases</span>
                      <span className="text-base font-extrabold text-indigo-400 tabular-nums">
                        {displayFunnel.attribution_comparison.meta_purchases.toLocaleString()}
                      </span>
                      <span className="text-[8px] text-dark-text3/70">Reported via Meta Pixel/CAPI</span>
                    </div>
                    <div className="flex flex-col gap-0.5 border-l border-dark-border/20 md:pl-3">
                      <span className="text-[8.5px] font-semibold text-dark-text3 uppercase tracking-wide">GA4 Checkout Orders</span>
                      <span className="text-base font-extrabold text-cyan-400 tabular-nums">
                        {displayFunnel.attribution_comparison.ga4_purchases.toLocaleString()}
                      </span>
                      <span className="text-[8px] text-dark-text3/70">Reported via Google Analytics 4</span>
                    </div>
                    <div className="flex flex-col gap-0.5 border-l border-dark-border/20 md:pl-3 justify-center">
                      <span className="text-[8.5px] font-semibold text-dark-text3 uppercase tracking-wide">Gap Diagnosis</span>
                      {(() => {
                        const meta = displayFunnel.attribution_comparison.meta_purchases;
                        const ga4 = displayFunnel.attribution_comparison.ga4_purchases;
                        const diff = meta - ga4;
                        if (meta === 0 && ga4 === 0) {
                          return <span className="text-[10px] text-dark-text3 italic">No conversions tracked</span>;
                        }
                        const pct = meta > 0 ? (diff / meta) * 100 : 0;
                        return (
                          <div className="flex flex-col">
                            <span className={`text-[10.5px] font-bold tabular-nums ${diff > 0 ? "text-amber-400" : "text-emerald-400"}`}>
                              {diff > 0 ? `+${diff}` : diff} ({pct.toFixed(0)}% difference)
                            </span>
                            <span className="text-[8.5px] text-dark-text3/80 leading-tight">
                              {diff > 0 
                                ? "Meta attribution window is claiming non-direct conversions."
                                : "GA4 recorded more direct session conversions."
                              }
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              )}

              {/* Traffic Quality Metrics */}
              {displayFunnel.traffic_quality && (
                <div className="space-y-2 pt-1">
                  <div className="text-[9px] font-bold text-dark-text3 uppercase tracking-wider flex items-center gap-1.5">
                    <CheckCircle2 size={11} className="text-emerald-400" />
                    GA4 Campaign Traffic Quality
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="bg-dark-bg3/30 border border-dark-border/40 rounded-xl p-3 flex flex-col gap-0.5">
                      <span className="text-[8.5px] font-semibold text-dark-text3 uppercase tracking-wide">Engagement Rate</span>
                      <span className="text-base font-extrabold text-emerald-400 tabular-nums">
                        {displayFunnel.traffic_quality.engagement_rate}%
                      </span>
                      <span className="text-[8px] text-dark-text3/70">Engaged visits ratio</span>
                    </div>
                    <div className="bg-dark-bg3/30 border border-dark-border/40 rounded-xl p-3 flex flex-col gap-0.5">
                      <span className="text-[8.5px] font-semibold text-dark-text3 uppercase tracking-wide">Bounce Rate</span>
                      <span className="text-base font-extrabold text-amber-400 tabular-nums">
                        {displayFunnel.traffic_quality.bounce_rate}%
                      </span>
                      <span className="text-[8px] text-dark-text3/70">Single-page leaves ratio</span>
                    </div>
                    <div className="bg-dark-bg3/30 border border-dark-border/40 rounded-xl p-3 flex flex-col gap-0.5">
                      <span className="text-[8.5px] font-semibold text-dark-text3 uppercase tracking-wide">Avg Session Duration</span>
                      <span className="text-base font-extrabold text-cyan-400 tabular-nums">
                        {(() => {
                          const d = displayFunnel.traffic_quality.average_session_duration;
                          if (d >= 60) {
                            return `${Math.floor(d / 60)}m ${Math.round(d % 60)}s`;
                          }
                          return `${Math.round(d)}s`;
                        })()}
                      </span>
                      <span className="text-[8px] text-dark-text3/70">Average duration</span>
                    </div>
                  </div>
                </div>
              )}

              {/* GA4 Attribution Channels */}
              {displayFunnel.ga4_channels && displayFunnel.ga4_channels.length > 0 ? (
                <div className="space-y-2 pt-1">
                  <div className="text-[9px] font-bold text-dark-text3 uppercase tracking-wider flex items-center gap-1.5">
                    <Info size={11} className="text-cyan-400" />
                    GA4 Attribution Channel Revenue
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-dark-border/40">
                    <ColorableTable id="MetaCampaignDrilldown-1"><table className="w-full text-xs">
                      <thead>
                        <tr className="text-dark-text3 text-[10px] uppercase tracking-wide border-b-2 border-dark-border bg-dark-bg2">
                          <th className="text-left px-2 py-2.5">Channel</th>
                          <th className="text-right px-2 py-2.5">Sessions</th>
                          <th className="text-right px-2 py-2.5">Revenue</th>
                          <th className="text-right px-2 py-2.5">Orders</th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayFunnel.ga4_channels.map((ch: any) => (
                          <tr key={ch.name} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors h-10">
                            <td className="px-2 py-2 text-dark-text font-medium">{ch.name}</td>
                            <td className="px-2 py-2 text-dark-text3 tabular-nums text-right">{ch.sessions.toLocaleString()}</td>
                            <td className="px-2 py-2 text-emerald-400 tabular-nums text-right font-medium">${ch.revenue.toLocaleString()}</td>
                            <td className="px-2 py-2 text-dark-text3 tabular-nums text-right">{ch.transactions}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                </div>
              ) : (
                <div className="text-[10px] text-dark-text3/50 italic flex items-center gap-1 px-1 pt-1.5">
                  <Info size={10} />
                  GA4 attribution metrics only fetched for top 10 campaign channels.
                </div>
              )}

              {/* Top Landing Pages */}
              {displayFunnel.top_landing_pages && displayFunnel.top_landing_pages.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="text-[9px] font-bold text-dark-text3 uppercase tracking-wider flex items-center gap-1.5">
                    <ExternalLink size={11} className="text-amber-400" />
                    Top Landing Pages & Live Shopify Inventory
                  </div>
                  <div className="space-y-1.5">
                    {displayFunnel.top_landing_pages.map((lp: any) => (
                      <div
                        key={lp.landing_page}
                        className="flex items-center justify-between gap-3 bg-dark-bg3/20 border border-dark-border/30 rounded-lg px-3 py-1.5 hover:border-dark-border/60 transition-colors"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <a
                            href={`https://thedressoutlet.com${lp.landing_page}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-indigo-400 hover:text-indigo-300 shrink-0"
                          >
                            <ExternalLink size={10} />
                          </a>
                          <span className="text-[10px] text-dark-text truncate mr-2" title={lp.landing_page}>
                            {lp.landing_page}
                          </span>
                          {lp.inventory !== undefined && lp.inventory !== null && (
                            <span className={`px-1.5 py-0.5 rounded text-[8.5px] font-bold shrink-0 ${
                              lp.inventory <= 0 
                                ? "bg-red-500/10 text-red-400 border border-red-500/20"
                                : lp.inventory <= 10
                                ? "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                                : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                            }`}>
                              {lp.inventory <= 0 ? "Out of Stock" : `Stock: ${lp.inventory}`}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 shrink-0 text-[10px] tabular-nums">
                          <span className="text-dark-text3">{lp.sessions} <span className="text-dark-text3/50 text-[8.5px]">sess</span></span>
                          <span className="text-emerald-400 font-medium">${lp.revenue.toFixed(0)}</span>
                          <span className="text-dark-text3">{lp.transactions} <span className="text-dark-text3/50 text-[8.5px]">orders</span></span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}</PageLoadingBoundary>}
        </div>
      )}

      {/* ─── Tab 3: Demographics & Age Analysis ─────────────────────────────── */}
      {activeTab === "demographics" && (
        <div className="space-y-4">
          {!campaign.demographics || !campaign.demographics.age_groups ? (
            <div className="rounded-xl border border-dark-border/50 bg-dark-bg2 px-4 py-4 text-xs text-dark-text3 italic">
              Demographic breakdown data not available for this campaign.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              
              {/* Left Column: Stacked Bar & Mismatch Check */}
              <div className="bg-dark-bg2 border border-dark-border/50 rounded-xl p-4 space-y-4">
                <div>
                  <div className="text-[9px] font-bold text-dark-text3 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <Users size={11} className="text-cyan-400" />
                    Age Group & Gender Split
                  </div>
                  
                  {campaignAgeDetails && (
                    <div className="space-y-3">
                      {/* Stacked bar */}
                      <AgeBar ageSpends={campaignAgeDetails.ageSpends} totalSpend={campaignAgeDetails.totalAgeSpend} />
                      
                      {/* Legend */}
                      <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 mt-1.5">
                        {AGE_GROUPS.map((ag) => {
                          const sp = campaignAgeDetails.ageSpends[ag] ?? 0;
                          if (sp === 0) return null;
                          const pct = campaignAgeDetails.totalAgeSpend > 0 ? ((sp / campaignAgeDetails.totalAgeSpend) * 100).toFixed(0) : "0";
                          return (
                            <span key={ag} className="flex items-center gap-1 text-[9px] text-dark-text3">
                              <span className="w-1.5 h-1.5 rounded-sm shrink-0" style={{ backgroundColor: AGE_COLORS[ag] }} />
                              {ag}: {pct}%
                            </span>
                          );
                        })}
                      </div>

                      {/* Gender split */}
                      <div className="pt-2 border-t border-dark-border/20">
                        <GenderBar female={campaignAgeDetails.female} male={campaignAgeDetails.male} other={campaignAgeDetails.other} />
                        <div className="flex gap-3 mt-1.5">
                          <span className="text-[9px] text-pink-400/80 font-bold">
                            👩 Female {((campaignAgeDetails.female / (campaignAgeDetails.female + campaignAgeDetails.male + campaignAgeDetails.other)) * 100).toFixed(0)}%
                          </span>
                          <span className="text-[9px] text-blue-400/80 font-bold">
                            👨 Male {((campaignAgeDetails.male / (campaignAgeDetails.female + campaignAgeDetails.male + campaignAgeDetails.other)) * 100).toFixed(0)}%
                          </span>
                        </div>
                      </div>

                      {/* Top performer tag */}
                      <div className="text-[10px] text-dark-text3 mt-1.5">
                        Top performing age bracket by purchase count is{" "}
                        <span className="font-bold uppercase" style={{ color: topColor }}>
                          {campaignAgeDetails.topAgeByPurchases}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Mismatch warnings */}
                {mismatch && (
                  <div className="pt-2 border-t border-dark-border/20">
                    {mismatch.isAlert ? (
                      <div className="border border-amber-500/25 bg-amber-500/5 rounded-lg px-3 py-2 flex items-start gap-2">
                        <AlertTriangle size={13} className="text-amber-400 mt-0.5 shrink-0" />
                        <div>
                          <p className="text-[10px] font-bold text-amber-300">Audience Mismatch Detected</p>
                          <p className="text-[9px] text-dark-text3 mt-0.5 leading-relaxed">
                            Campaign keyword intent: <span className="font-semibold text-dark-text2">{mismatch.intent}</span>. 
                            Actual top spending group: <span className="font-semibold text-dark-text2">{mismatch.topAge}</span> ({mismatch.mismatchPct.toFixed(0)}% mismatch).
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div className="border border-emerald-500/25 bg-emerald-500/5 rounded-lg px-3 py-2 flex items-start gap-2">
                        <CheckCircle2 size={13} className="text-emerald-400 mt-0.5 shrink-0" />
                        <div>
                          <p className="text-[10px] font-bold text-emerald-400">Audience Match Healthy</p>
                          <p className="text-[9px] text-dark-text3 mt-0.5">
                            Targeting age aligns well with keyword intent (mismatch is under 40%).
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Right Column: Demographic Heatmap Table */}
              <div className="bg-dark-bg2 border border-dark-border/50 rounded-xl p-4">
                <div className="text-[9px] font-bold text-dark-text3 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                  <Users size={11} className="text-indigo-400" />
                  Demographic Heatmap
                </div>

                <div className="overflow-x-auto">
                  <ColorableTable id="MetaCampaignDrilldown-2"><table className="w-full text-xs">
                    <thead>
                      <tr className="text-dark-text3 text-[10px] uppercase tracking-wide border-b-2 border-dark-border">
                        <th className="text-left px-2 py-2.5">Age</th>
                        <th className="px-2 py-2.5 text-center text-pink-400">Female</th>
                        <th className="px-2 py-2.5 text-center text-blue-400">Male</th>
                        <th className="px-2 py-2.5 text-center text-gray-400">Other</th>
                      </tr>
                    </thead>
                    <tbody>
                      {AGE_GROUPS.map((age) => {
                        const row = heatmap.grid[age];
                        return (
                          <tr key={age} className="border-b border-dark-border/50 h-10">
                            <td className="px-2 py-2 font-semibold text-dark-text2">{age}</td>
                            {/* Female cell */}
                            <td className="px-2 py-2 text-center">
                              <div
                                className="inline-flex px-2 py-0.5 rounded text-pink-300 tabular-nums text-[10px] font-bold"
                                style={{ backgroundColor: `rgba(236, 72, 153, ${cellOpacity(row.female, heatmap.maxFemale)})` }}
                              >
                                ${row.female.toFixed(0)}
                              </div>
                            </td>
                            {/* Male cell */}
                            <td className="px-2 py-2 text-center">
                              <div
                                className="inline-flex px-2 py-0.5 rounded text-blue-300 tabular-nums text-[10px] font-bold"
                                style={{ backgroundColor: `rgba(59, 130, 246, ${cellOpacity(row.male, heatmap.maxMale)})` }}
                              >
                                ${row.male.toFixed(0)}
                              </div>
                            </td>
                            {/* Other cell */}
                            <td className="px-2 py-2 text-center">
                              <div
                                className="inline-flex px-2 py-0.5 rounded text-gray-300 tabular-nums text-[10px] font-bold"
                                style={{ backgroundColor: `rgba(107, 114, 128, ${cellOpacity(row.other, heatmap.maxOther)})` }}
                              >
                                ${row.other.toFixed(0)}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-dark-border/50 bg-dark-bg3/10 font-bold text-[10px] h-10">
                        <td className="px-2 py-1 text-dark-text3">Total</td>
                        <td className="px-2 py-1 text-center text-pink-300 tabular-nums">${genderTotals.female.toFixed(0)}</td>
                        <td className="px-2 py-1 text-center text-blue-300 tabular-nums">${genderTotals.male.toFixed(0)}</td>
                        <td className="px-2 py-1 text-center text-gray-300 tabular-nums">${genderTotals.other.toFixed(0)}</td>
                      </tr>
                    </tfoot>
                  </table></ColorableTable>
                </div>
              </div>

            </div>
          )}
        </div>
      )}
    </div>
  );
}
