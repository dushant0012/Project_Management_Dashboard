import ColorableTable from "../../table/ColorableTable";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useMemo } from "react";
import { AlertTriangle, ArrowRight, ExternalLink, Info, TrendingUp } from "lucide-react";
import { useGetMetaJourneyQuery } from "../../../store/metaAdsApi";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Ga4Channel {
  name: string;
  sessions: number;
  revenue: number;
  transactions: number;
}

interface LandingPage {
  landing_page: string;
  sessions: number;
  revenue: number;
  transactions: number;
}

interface Journey {
  campaign: string;
  spend: number;
  reach: number;
  roas: number;
  purchase_value: number;
  funnel: {
    impressions: number;
    clicks: number;
    view_content: number;
    add_to_cart: number;
    purchases: number;
  };
  ga4_channels: Ga4Channel[];
  top_landing_pages: LandingPage[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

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

function roasBadgeClass(roas: number): string {
  if (roas >= 3) return "bg-emerald-500/15 text-emerald-300 border-emerald-500/25";
  if (roas >= 1.5) return "bg-amber-500/15 text-amber-300 border-amber-500/25";
  return "bg-red-500/15 text-red-300 border-red-500/25";
}

// ─── Funnel step ──────────────────────────────────────────────────────────────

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
        <span className="text-sm font-bold text-dark-text tabular-nums">
          {count >= 1000 ? `${(count / 1000).toFixed(1)}k` : count.toLocaleString()}
        </span>
      </div>
    </div>
  );
}

// ─── Campaign journey card ────────────────────────────────────────────────────

function JourneyCard({ journey }: { journey: Journey }) {
  const { campaign, spend, roas, funnel, ga4_channels, top_landing_pages } = journey;
  const hasGa4 = ga4_channels && ga4_channels.length > 0;
  const hasLanding = top_landing_pages && top_landing_pages.length > 0;

  const funnelSteps = useMemo(
    () => [
      { label: "Impressions",  count: funnel.impressions,   prevCount: undefined },
      { label: "Clicks",       count: funnel.clicks,        prevCount: funnel.impressions },
      { label: "View Content", count: funnel.view_content,  prevCount: funnel.clicks },
      { label: "Add to Cart",  count: funnel.add_to_cart,   prevCount: funnel.view_content },
      { label: "Purchases",    count: funnel.purchases,     prevCount: funnel.add_to_cart },
    ],
    [funnel]
  );

  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl overflow-hidden">
      {/* ── Campaign header ──────────────────────────────────── */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-dark-border/50 flex-wrap">
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-dark-text truncate" title={campaign}>{campaign}</h4>
          <p className="text-[10px] text-dark-text3 mt-0.5 tabular-nums">
            Spend: <span className="text-dark-text2 font-semibold">${spend.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          </p>
        </div>
        <span className={`text-[11px] font-bold px-2.5 py-1 rounded border ${roasBadgeClass(roas)}`}>
          ROAS {roas.toFixed(2)}x
        </span>
      </div>

      <div className="p-4 space-y-5">
        {/* ── Meta Funnel ──────────────────────────────────────── */}
        <div>
          <div className="text-[10px] font-bold text-dark-text3 uppercase tracking-wider mb-3 flex items-center gap-1.5">
            <TrendingUp size={11} className="text-indigo-400" />
            Meta Funnel
          </div>
          <div className="flex items-center gap-1 overflow-x-auto pb-1">
            {funnelSteps.map((step, i) => (
              <FunnelStep
                key={step.label}
                label={step.label}
                count={step.count}
                prevCount={step.prevCount}
                isFirst={i === 0}
              />
            ))}
          </div>
        </div>

        {/* ── GA4 Channel Attribution ───────────────────────────── */}
        <div>
          <div className="text-[10px] font-bold text-dark-text3 uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <Info size={11} className="text-cyan-400" />
            GA4 Channel Attribution
          </div>
          {hasGa4 ? (
            <div className="overflow-x-auto rounded-lg border border-dark-border/50">
              <ColorableTable id="MetaJourneyTab-1"><table className="w-full text-xs">
                <thead>
                  <tr className="text-dark-text3 text-[10px] uppercase tracking-wide border-b-2 border-dark-border">
                    <th className="text-left px-2 py-2.5">Channel</th>
                    <th className="text-right px-2 py-2.5">Sessions</th>
                    <th className="text-right px-2 py-2.5">Revenue</th>
                    <th className="text-right px-2 py-2.5">Orders</th>
                  </tr>
                </thead>
                <tbody>
                  {ga4_channels.map((ch) => (
                    <tr key={ch.name} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors h-10">
                      <td className="px-2 py-2 text-dark-text font-medium">{ch.name}</td>
                      <td className="px-2 py-2 text-dark-text3 tabular-nums text-right">{ch.sessions.toLocaleString()}</td>
                      <td className="px-2 py-2 text-emerald-400 tabular-nums text-right font-medium">${ch.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td className="px-2 py-2 text-dark-text3 tabular-nums text-right">{ch.transactions}</td>
                    </tr>
                  ))}
                </tbody>
              </table></ColorableTable>
            </div>
          ) : (
            <div className="text-[11px] text-dark-text3/60 italic flex items-center gap-1.5 px-1 py-2">
              <Info size={11} />
              GA4 channel data not available for this campaign
            </div>
          )}
        </div>

        {/* ── Top Landing Pages ─────────────────────────────────── */}
        {hasLanding && (
          <div>
            <div className="text-[10px] font-bold text-dark-text3 uppercase tracking-wider mb-2 flex items-center gap-1.5">
              <ExternalLink size={11} className="text-amber-400" />
              Top Landing Pages
            </div>
            <div className="space-y-1.5">
              {top_landing_pages.map((lp) => (
                <div
                  key={lp.landing_page}
                  className="flex items-center justify-between gap-3 bg-dark-bg3/30 border border-dark-border/30 rounded-lg px-3 py-2 hover:border-dark-border transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <a
                      href={`https://thedressoutlet.com${lp.landing_page}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-indigo-400 hover:text-indigo-300 shrink-0 transition-colors"
                      title={`https://thedressoutlet.com${lp.landing_page}`}
                    >
                      <ExternalLink size={11} />
                    </a>
                    <span className="text-[11px] text-dark-text truncate" title={lp.landing_page}>
                      {lp.landing_page}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 shrink-0 text-[11px] tabular-nums">
                    <span className="text-dark-text3">{lp.sessions.toLocaleString()} <span className="text-dark-text3/50 text-[9px]">sess</span></span>
                    <span className="text-emerald-400 font-medium">${lp.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    <span className="text-dark-text3">{lp.transactions} <span className="text-dark-text3/50 text-[9px]">orders</span></span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Main Component ────────────────────────────────────────────────────────────

export default function MetaJourneyTab({ start, end }: { start?: string; end?: string }) {
  const { data, isLoading, isError, error } = useGetMetaJourneyQuery({ start, end });

  if (isLoading) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Journey" kind="table" labels={["Channel","Sessions","Revenue","Orders"]} rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  if (isError) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Journey" kind="table" labels={["Channel","Sessions","Revenue","Orders"]} rows={4} />
    )}>{(
      <div className="card border-red-500/30 bg-red-500/5 text-red-300 text-xs flex items-start gap-2">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
        <div>
          <div className="font-semibold">Customer journey data unavailable</div>
          <div className="mt-1 text-red-200/80">
            {(error as any)?.data?.detail ?? "Failed to load Meta journey data"}
          </div>
        </div>
      </div>
    )}</PageLoadingBoundary>;
  }

  const journeys: Journey[] = data?.journeys ?? [];

  return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Journey" kind="table" labels={["Channel","Sessions","Revenue","Orders"]} rows={4} />
    )}>{(
    <div className="space-y-4 mt-1">

      {/* ── Header ────────────────────────────────────────────── */}
      <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 flex items-start gap-3">
        <TrendingUp size={16} className="text-indigo-400 mt-0.5 shrink-0" />
        <div>
          <h4 className="text-xs font-semibold text-indigo-400 tracking-wide">Customer Journey Analysis</h4>
          <p className="text-[11px] text-dark-text3 mt-1 leading-relaxed">
            Per-campaign Meta funnel (Impressions → Purchases) with step-by-step conversion rates,
            combined with GA4 channel attribution and top landing page performance.
          </p>
        </div>
      </div>

      {/* ── Journey cards ─────────────────────────────────────── */}
      {journeys.length === 0 ? (
        <div className="flex flex-col items-center justify-center min-h-[200px] gap-3 text-dark-text3">
          <TrendingUp size={36} className="opacity-20" />
          <span className="text-sm">No journey data available for this date range.</span>
        </div>
      ) : (
        <div className="space-y-4">
          {journeys.map((j) => (
            <JourneyCard key={j.campaign} journey={j} />
          ))}
        </div>
      )}
    </div>
  )}</PageLoadingBoundary>;
}
