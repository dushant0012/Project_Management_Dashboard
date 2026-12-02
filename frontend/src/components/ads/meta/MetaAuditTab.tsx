import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useState } from "react";
import { AlertTriangle, AlertCircle, Info, Clipboard, CheckCircle2, ExternalLink } from "lucide-react";
import { useGetMetaAuditQuery } from "../../../store/metaAdsApi";
import AdsWorkOrderModal, { type AdsTaskContext } from "../../workorders/AdsWorkOrderModal";

interface Props {
  start?: string;
  end?: string;
}

type SeverityConfig = {
  icon: typeof AlertCircle;
  bg: string;
  border: string;
  text: string;
  label: string;
};

const SEVERITY_CONFIG: Record<string, SeverityConfig> = {
  critical: { icon: AlertCircle,   bg: "bg-red-500/5",    border: "border-red-500/25",    text: "text-red-300",    label: "CRITICAL" },
  warning:  { icon: AlertTriangle, bg: "bg-amber-500/5",  border: "border-amber-500/25",  text: "text-amber-300",  label: "WARNING" },
  info:     { icon: Info,          bg: "bg-blue-500/5",   border: "border-blue-500/25",   text: "text-blue-300",   label: "INFO" },
};

const ISSUE_DESCRIPTIONS: Record<string, string> = {
  wasted_spend:       "Campaign has significant spend but no purchases. This is direct budget leakage until tracking, targeting, or landing page quality is fixed.",
  low_roas:           "Return on ad spend is below the 1.5x backend threshold for campaigns with purchases.",
  low_ctr:            "Click-through rate is below 0.5%. Your audience is seeing the ad but not clicking, so creative or targeting may need a refresh.",
  ad_fatigue:         "Frequency is high or CTR has dropped sharply versus the previous period. People may be seeing the same ad too often.",
  placement_waste:    "One or more placements are spending budget with weak ROAS compared with the account average.",
  broken_landing_page:"The landing page linked in this campaign is returning a high bounce rate or may be down (404). Traffic is wasted.",
  low_stock_campaign: "A product in this campaign has critically low inventory (< 5 units). Continued spend may drive traffic to out-of-stock items.",
  audience_mismatch:  "The campaign is generating clicks but little or no purchase activity, which suggests low-intent traffic or a message mismatch.",
  audience_overlap:   "Multiple active ad sets target identical or highly similar audiences, causing auction self-competition (bidding against yourself) and inflating CPC/CPM.",
  checkout_flow_issue: "High Add to Carts but disproportionately low completed transactions, pointing to friction, payment issues, or hidden costs at checkout.",
  high_cpm_saturation:"CPM is above the backend saturation threshold. Targeting may be too narrow or the auction may be highly competitive.",
  high_cpc:           "Average click cost is above the backend threshold, which can point to weak creative relevance or expensive audience targeting.",
};

const ISSUE_ACTIONS: Record<string, string> = {
  wasted_spend:       "Pause campaign or reduce daily budget until tracking and targeting are fixed.",
  low_roas:           "Review bidding strategy, reduce budget, refresh creative, or tighten audience targeting.",
  low_ctr:            "Refresh the ad creative. Test a new image/video and update copy with a stronger call-to-action.",
  ad_fatigue:         "Create new ad variations or expand the target audience to reset frequency levels.",
  placement_waste:    "Review ad set placements and redirect budget toward the placements with stronger ROAS.",
  broken_landing_page:"Check that the destination URL is live and loading correctly. Fix any 404 errors or redirect loops.",
  low_stock_campaign: "Restock the SKU or pause the campaign until inventory is replenished.",
  audience_mismatch:  "Review targeting and make sure the ad promise matches the landing page offer.",
  audience_overlap:   "Consolidate the overlapping ad sets into a single ad set, or apply strict exclusions (e.g., exclude custom list A from ad set B) to separate the audiences.",
  checkout_flow_issue: "Test the checkout flow on mobile/desktop, verify payment gateway connection, or check if shipping rates are causing cart abandonment.",
  high_cpm_saturation:"Expand the audience, test broader placements, or refresh creative to reduce auction pressure.",
  high_cpc:           "Test new hooks, creatives, or landing page relevance to improve click quality and cost.",
};

const SUMMARY_TILES = [
  { key: "wasted_spend",        label: "Wasted Spend",      desc: "Spend, no purchases", color: "red" },
  { key: "low_roas",            label: "Low ROAS",          desc: "< 1.5x return",       color: "amber" },
  { key: "ad_fatigue",          label: "Ad Fatigue",        desc: "High freq/CTR drop",  color: "orange" },
  { key: "low_ctr",             label: "Low CTR",           desc: "< 0.5% CTR",          color: "amber" },
  { key: "placement_waste",     label: "Placement Waste",   desc: "Weak platform ROAS",  color: "blue" },
  { key: "broken_landing_page", label: "Broken Page",       desc: "High bounce/404",     color: "red" },
  { key: "low_stock_campaign",  label: "Low Stock Ads",     desc: "< 5 units stock",     color: "amber" },
  { key: "audience_mismatch",   label: "Audience Mismatch", desc: "Clicks, no/low buys", color: "amber" },
  { key: "audience_overlap",    label: "Audience Overlap",  desc: "Self-competing ads",  color: "amber" },
  { key: "checkout_flow_issue", label: "Checkout Issues",  desc: "High checkout drops", color: "red" },
  { key: "high_cpm_saturation", label: "High CPM",          desc: "> $45 CPM",           color: "blue" },
  { key: "high_cpc",            label: "High CPC",          desc: "> $2.50 CPC",         color: "amber" },
  { key: "total_issues",        label: "Total Issues",      desc: "All findings",        color: "dark" },
] as const;

function issueTitle(type: string) {
  return type.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

export default function MetaAuditTab({ start, end }: Props) {
  const { data, isLoading, isError, error, refetch } = useGetMetaAuditQuery({ start, end });
  const [assignTask, setAssignTask] = useState<AdsTaskContext | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (isLoading) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Audit" kind="list" rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  if (isError) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Audit" kind="list" rows={4} />
    )}>{(
      <div className="card border-red-500/30 bg-red-500/5 text-red-300 text-xs">
        {(error as any)?.data?.detail || "Failed to load Meta Ads audit"}
      </div>
    )}</PageLoadingBoundary>;
  }

  const summary = data?.summary || {};
  const issues = data?.issues || [];
  const totalIssues = summary.total_issues || 0;

  function openWorkOrder(issue: any) {
    const title = issueTitle(issue.type ?? "");
    setAssignTask({
      sourceId: `meta_audit:${issue.campaign}:${issue.type}`,
      sourceLabel: `Meta Audit Finding: ${issue.campaign}`,
      title: `${title} - ${issue.campaign}`,
      summary: ISSUE_DESCRIPTIONS[issue.type] ?? issue.recommendation ?? "",
      recommendation: ISSUE_ACTIONS[issue.type] ?? issue.recommendation ?? "",
      evidence: [
        `Campaign: ${issue.campaign}`,
        `Severity: ${issue.severity}`,
        `Metric: ${issue.metric} = ${issue.value}`,
      ],
      dateRange: { start: start ?? "", end: end ?? "" },
      suggestedPriority: issue.severity === "critical" ? "urgent" : issue.severity === "warning" ? "high" : "medium",
    });
  }

  function copyToClipboard(text: string, id: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    });
  }

  return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Audit" kind="list" rows={4} />
    )}>{(
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-bold text-dark-text uppercase tracking-widest">Meta Audit Diagnostics</h3>
          <p className="text-[10px] text-dark-text3 mt-0.5">Automated checks across active Meta campaigns</p>
        </div>
        <button onClick={() => refetch()} className="text-xs text-indigo-400 hover:text-indigo-300 border border-indigo-500/20 bg-indigo-500/5 px-3 py-1.5 rounded-lg transition-all">
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3">
        {SUMMARY_TILES.map(t => {
          const colorMap: Record<string, { tile: string; text: string; border: string }> = {
            red:    { tile: "bg-red-500/8",    text: "text-red-400",    border: "border-red-500/25" },
            amber:  { tile: "bg-amber-500/8",  text: "text-amber-400",  border: "border-amber-500/25" },
            orange: { tile: "bg-orange-500/8", text: "text-orange-400", border: "border-orange-500/25" },
            blue:   { tile: "bg-blue-500/8",   text: "text-blue-400",   border: "border-blue-500/25" },
            dark:   { tile: "bg-dark-bg3/40",  text: "text-dark-text2", border: "border-dark-border" },
          };
          const cm = colorMap[t.color] || colorMap.dark;
          const count = summary[t.key] ?? 0;
          const hasIssue = count > 0;
          return (
            <div key={t.key} className={`${cm.tile} border ${cm.border} rounded-xl p-3 flex flex-col gap-1 transition-all ${hasIssue ? "shadow-sm" : "opacity-60"}`}>
              <div className="flex items-center justify-between gap-2">
                <span className={`text-[10px] font-bold uppercase tracking-wide ${cm.text}`}>{t.label}</span>
                <span className={`text-xl font-extrabold tabular-nums ${cm.text}`}>{count}</span>
              </div>
              <span className="text-[9px] text-dark-text3">{t.desc}</span>
            </div>
          );
        })}
      </div>

      {totalIssues === 0 ? (
        <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-5">
          <div className="flex items-center gap-2 text-emerald-400">
            <CheckCircle2 size={16} />
            <span className="text-xs font-semibold">All Meta Campaigns Healthy</span>
          </div>
          <p className="text-[11px] text-dark-text3 mt-1 ml-6">
            All campaigns are performing within expected thresholds for ROAS, CTR, frequency, spend efficiency, and campaign traffic quality.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="text-[10px] text-dark-text3 uppercase tracking-wider font-bold px-1">
            {issues.length} Issue{issues.length !== 1 ? "s" : ""} Found
          </div>
          {issues.map((issue: any, i: number) => {
            const cfg = SEVERITY_CONFIG[issue.severity] || SEVERITY_CONFIG.info;
            const Icon = cfg.icon;
            const desc = ISSUE_DESCRIPTIONS[issue.type] ?? issue.recommendation;
            const action = ISSUE_ACTIONS[issue.type] ?? issue.recommendation;
            const copyId = `${issue.campaign}-${i}`;
            return (
              <div key={i} className={`${cfg.bg} ${cfg.border} border rounded-xl p-4 transition-all hover:shadow-sm`}>
                <div className="flex items-start gap-3">
                  <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    issue.severity === "critical" ? "bg-red-500/15" : issue.severity === "warning" ? "bg-amber-500/15" : "bg-blue-500/15"
                  }`}>
                    <Icon size={13} className={cfg.text} />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className={`text-[10px] font-extrabold uppercase tracking-widest px-2 py-0.5 rounded-md border ${
                        issue.severity === "critical" ? "bg-red-500/10 text-red-300 border-red-500/20" :
                        issue.severity === "warning" ? "bg-amber-500/10 text-amber-300 border-amber-500/20" :
                        "bg-blue-500/10 text-blue-300 border-blue-500/20"
                      }`}>{cfg.label}</span>
                      <span className={`text-[12px] font-bold ${cfg.text}`}>
                        {issueTitle(issue.type ?? "")}
                      </span>
                    </div>

                    <p className="text-[11px] font-semibold text-dark-text2 mb-0.5">
                      {issue.campaign}
                      <span className="mx-1 text-dark-text3">|</span>
                      <span className="text-dark-text3">{issue.metric}: </span>
                      <span className={cfg.text}>{issue.value}</span>
                    </p>

                    {desc && <p className="text-[11px] text-dark-text3 mt-1 leading-relaxed">{desc}</p>}
                    {action && (
                      <p className="text-[11px] text-indigo-400 mt-1 leading-relaxed">
                        <span className="font-semibold">Fix: </span>{action}
                      </p>
                    )}
                    {(issue.url || issue.shopify_url) && (
                      <div className="flex items-center gap-2 mt-2 flex-wrap">
                        {issue.url && (
                          <a
                            href={issue.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[9.5px] text-indigo-400 hover:text-indigo-300 font-mono bg-dark-bg3 border border-dark-border/60 rounded px-1.5 py-0.5 transition-colors min-w-0"
                          >
                            <span className="truncate max-w-[200px]">Product Link</span>
                            <ExternalLink size={8} className="shrink-0" />
                          </a>
                        )}
                        {issue.shopify_url && (
                          <a
                            href={issue.shopify_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[9.5px] text-indigo-400 hover:text-indigo-300 font-mono bg-dark-bg3 border border-dark-border/60 rounded px-1.5 py-0.5 transition-colors min-w-0"
                          >
                            <span className="truncate max-w-[200px]">Shopify Admin</span>
                            <ExternalLink size={8} className="shrink-0" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col gap-1.5 shrink-0">
                    <button
                      onClick={() => openWorkOrder(issue)}
                      className="text-[10px] font-bold px-2.5 py-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-indigo-400 hover:bg-indigo-500/20 transition-all whitespace-nowrap"
                    >
                      + Work Order
                    </button>
                    <button
                      onClick={() => copyToClipboard(`Campaign: ${issue.campaign} | Issue: ${issue.type} | ${issue.metric}: ${issue.value}`, copyId)}
                      className="text-[10px] font-bold px-2.5 py-1.5 rounded-lg border border-dark-border bg-dark-bg3/50 text-dark-text3 hover:text-dark-text2 transition-all whitespace-nowrap flex items-center gap-1"
                    >
                      {copiedId === copyId ? <CheckCircle2 size={10} className="text-emerald-400" /> : <Clipboard size={10} />}
                      {copiedId === copyId ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {assignTask && (
        <AdsWorkOrderModal
          task={assignTask}
          onClose={() => setAssignTask(null)}
          onSuccess={() => setAssignTask(null)}
        />
      )}
    </div>
  )}</PageLoadingBoundary>;
}
