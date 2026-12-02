import ColorableTable from "../../table/ColorableTable";
import "../../ui/PageSkeleton.css";
import { useState, Fragment } from "react";
import { useGetMetaCampaignIssuesQuery } from "../../../store/metaAdsApi";
import {
  AlertTriangle,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Flame,
  Award,
  Sparkles,
  TrendingDown
} from "lucide-react";

interface Props {
  start?: string;
  end?: string;
}

export default function MetaCampaignIssuesPanel({ start, end }: Props) {
  const { data, isLoading, isError } = useGetMetaCampaignIssuesQuery({ start, end });
  const [expandedCampaigns, setExpandedCampaigns] = useState<Record<string, boolean>>({});

  const toggleCampaign = (id: string) => {
    setExpandedCampaigns((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  if (isLoading) {
    return (
      <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4 tdo-skeleton-surface space-y-3" role="status" aria-live="polite" aria-busy="true" aria-label="Loading content" >
        <div className="flex justify-between items-center">
          <div className="h-4 w-48 bg-dark-bg3 rounded"></div>
          <div className="h-4 w-24 bg-dark-bg3 rounded"></div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div className="h-12 bg-dark-bg3 rounded"></div>
          <div className="h-12 bg-dark-bg3 rounded"></div>
          <div className="h-12 bg-dark-bg3 rounded"></div>
        </div>
        <div className="h-24 bg-dark-bg3 rounded"></div>
      </div>
    );
  }

  if (isError || !data) {
    return null;
  }

  const { summary, campaigns } = data;

  // Filter campaigns and nested ads to show only those with issues
  const campaignsWithIssues = (campaigns || [])
    .filter((c: any) => c.issue_score > 0 || c.issues.length > 0)
    .map((c: any) => ({
      ...c,
      ads: (c.ads || []).filter((ad: any) => ad.issue_score > 0 || ad.issues.length > 0),
    }));

  if (!campaigns || campaigns.length === 0) {
    return null;
  }

  if (campaignsWithIssues.length === 0) {
    return (
      <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4 space-y-4">
        {/* ─── Header & Top Metrics Summary ─────────────────────────────────── */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-2 border-b border-dark-border/40">
          <div>
            <h2 className="text-xs font-bold text-dark-text flex items-center gap-2">
              <AlertTriangle size={14} className="text-amber-400" />
              Campaign Health &amp; Ads Performance
            </h2>
            <p className="text-[10px] text-dark-text3 mt-0.5 font-medium">
              Real-time automated audit of Meta campaigns and creative variations.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <div className="bg-dark-bg/60 border border-dark-border/60 rounded-lg px-2.5 py-1 flex items-center gap-2">
              <CheckCircle2 size={12} className="text-emerald-400" />
              <span className="text-[10px] font-semibold text-dark-text">
                All {summary.total_campaigns} Campaigns Healthy
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col items-center justify-center py-6 text-center">
          <CheckCircle2 size={24} className="text-emerald-400 mb-2" />
          <h3 className="text-xs font-bold text-dark-text">All Campaigns are Healthy!</h3>
          <p className="text-[10px] text-dark-text3 mt-1 font-medium">No issues detected across your active Meta campaigns.</p>
        </div>
      </div>
    );
  }

  // Formatting helpers
  const formatMoney = (val: number) =>
    `$${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const formatShortMoney = (val: number) =>
    `$${val.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

  const formatPercent = (val: number) => `${val.toFixed(2)}%`;

  // Get status class for delivery status
  const getStatusConfig = (status: string) => {
    const s = (status || "UNKNOWN").toUpperCase();
    if (s === "ACTIVE") {
      return { dot: "bg-emerald-400", text: "text-emerald-400", label: "Active" };
    }
    if (s === "IN_PROCESS" || s === "LEARNING") {
      return { dot: "bg-blue-400", text: "text-blue-400", label: "Learning" };
    }
    if (s.includes("PAUSED")) {
      return { dot: "bg-amber-400", text: "text-amber-400", label: "Paused" };
    }
    return { dot: "bg-gray-500", text: "text-dark-text3", label: status };
  };

  // Get color for issue severity
  const getSeverityBadgeClass = (severity: string) => {
    switch (severity.toLowerCase()) {
      case "critical":
        return "bg-red-500/15 text-red-400 border border-red-500/30";
      case "high":
        return "bg-orange-500/15 text-orange-400 border border-orange-500/30";
      case "medium":
        return "bg-amber-500/15 text-amber-400 border border-amber-500/30";
      case "low":
      default:
        return "bg-purple-500/10 text-purple-400 border border-purple-500/20";
    }
  };

  // Get color and text for efficiency tag
  const getEfficiencyConfig = (tag: string) => {
    switch (tag) {
      case "LOW_SPEND_HIGH_PERF":
        return {
          label: "Highly Efficient",
          icon: Sparkles,
          class: "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30",
        };
      case "HIGH_SPEND_HIGH_PERF":
        return {
          label: "Scaling Leader",
          icon: Award,
          class: "bg-indigo-500/15 text-indigo-400 border border-indigo-500/30",
        };
      case "HIGH_SPEND_LOW_PERF":
        return {
          label: "Budget Wasted",
          icon: Flame,
          class: "bg-red-500/15 text-red-400 border border-red-500/30 animate-pulse",
        };
      case "NORMAL":
      default:
        return {
          label: "Stable",
          icon: CheckCircle2,
          class: "bg-gray-500/10 text-dark-text2 border border-gray-500/20",
        };
    }
  };

  return (
    <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4 space-y-4">
      {/* ─── Header & Top Metrics Summary ─────────────────────────────────── */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-2 border-b border-dark-border/40">
        <div>
          <h2 className="text-xs font-bold text-dark-text flex items-center gap-2">
            <AlertTriangle size={14} className="text-amber-400" />
            Campaign Health &amp; Ads Performance
          </h2>
          <p className="text-[10px] text-dark-text3 mt-0.5 font-medium">
            Real-time automated audit of Meta campaigns and creative variations.
          </p>
        </div>

        {/* Small stats badges */}
        <div className="flex flex-wrap gap-2">
          <div className="bg-dark-bg/60 border border-dark-border/60 rounded-lg px-2.5 py-1 flex items-center gap-2">
            <AlertCircle size={12} className="text-red-400" />
            <span className="text-[10px] font-semibold text-dark-text">
              {summary.issue_count} Campaigns with Issues
            </span>
          </div>

          <div className="bg-dark-bg/60 border border-dark-border/60 rounded-lg px-2.5 py-1 flex items-center gap-2">
            <CheckCircle2 size={12} className="text-emerald-400" />
            <span className="text-[10px] font-semibold text-dark-text">
              {summary.healthy_count} Healthy Campaigns
            </span>
          </div>

          {summary.wasted_spend > 0 && (
            <div className="bg-red-950/20 border border-red-500/25 rounded-lg px-2.5 py-1 flex items-center gap-2">
              <TrendingDown size={12} className="text-red-400" />
              <span className="text-[10px] font-semibold text-red-300">
                {formatShortMoney(summary.wasted_spend)} Wasted Spend (0 Sales)
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ─── Campaigns list table ────────────────────────────────────────── */}
      <div className="overflow-x-auto">
        <ColorableTable id="MetaCampaignIssuesPanel-1"><table className="w-full text-xs">
          <thead>
            <tr className="text-dark-text3 border-b-2 border-dark-border text-[10px] uppercase tracking-wide">
              <th className="py-2.5 px-2 text-left w-6"></th>
              <th className="py-2.5 px-2 text-left">Campaign Name</th>
              <th className="py-2.5 px-2 text-left w-20">Delivery</th>
              <th className="py-2.5 px-2 text-right w-20">Spend</th>
              <th className="py-2.5 px-2 text-right w-16">Sales</th>
              <th className="py-2.5 px-2 text-right w-24">Purchase Amt</th>
              <th className="py-2.5 px-2 text-right w-16">ROAS</th>
              <th className="py-2.5 px-2 text-right w-20">CPA</th>
              <th className="py-2.5 px-2 text-right w-16">CTR</th>
              <th className="py-2.5 px-2 text-left w-52">Detected Issues</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-dark-border/50">
            {campaignsWithIssues.map((c: any) => {
              const isExpanded = !!expandedCampaigns[c.id];
              const statusCfg = getStatusConfig(c.status);
              const effConfig = getEfficiencyConfig(c.efficiency_tag);

              return (
                <Fragment key={c.id}>
                  {/* Campaign Main Row */}
                  <tr
                    onClick={() => toggleCampaign(c.id)}
                    className={`cursor-pointer transition-all hover:bg-dark-bg3/50 ${
                      isExpanded ? "bg-indigo-500/[0.03]" : ""
                    } ${c.issue_score > 0 ? "border-l-2 border-l-red-500/40" : "border-l-2 border-l-emerald-500/40"} h-10`}
                  >
                    <td className="py-2 px-2 text-center text-dark-text3">
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </td>
                    <td className="py-2 px-2 font-medium max-w-[240px]">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="truncate font-semibold text-dark-text hover:text-indigo-400 transition-colors"
                          title={c.name}
                        >
                          {c.name}
                        </span>
                        {c.account_id && (
                          <a
                            href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${c.account_id}&business_id=2781673898822047&selected_campaign_ids=${c.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-dark-text3 hover:text-indigo-400 transition-colors shrink-0"
                            title="View in Meta Ads Manager"
                          >
                            <ExternalLink size={10} />
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusCfg.dot}`} />
                        <span className={`text-[10px] font-medium ${statusCfg.text}`}>
                          {statusCfg.label}
                        </span>
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums text-dark-text2 font-semibold">
                      {formatShortMoney(c.spend)}
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums text-dark-text2">
                      {c.purchases}
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums text-dark-text2 font-semibold">
                      {formatMoney(c.revenue)}
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums">
                      {c.spend > 0 ? (
                        <span
                          className={
                            c.roas >= 3
                              ? "text-emerald-400 font-bold"
                              : c.roas >= 1.5
                              ? "text-amber-400"
                              : "text-red-400 font-semibold"
                          }
                        >
                          {c.roas.toFixed(2)}x
                        </span>
                      ) : (
                        <span className="text-dark-text3">—</span>
                      )}
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums">
                      {c.cpa !== null ? (
                        <span
                          className={
                            c.cpa < 25
                              ? "text-emerald-400 font-medium"
                              : c.cpa < 50
                              ? "text-amber-400"
                              : "text-red-400 font-semibold"
                          }
                        >
                          {formatShortMoney(c.cpa)}
                        </span>
                      ) : (
                        <span className="text-dark-text3">—</span>
                      )}
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums text-dark-text3">
                      {formatPercent(c.ctr)}
                    </td>
                    <td className="py-2 px-2">
                      <div className="flex flex-wrap gap-1">
                        {c.issues.length === 0 ? (
                          <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded leading-none uppercase">
                            Healthy
                          </span>
                        ) : (
                          c.issues.map((iss: any, idx: number) => (
                            <span
                              key={idx}
                              className={`text-[9px] font-bold px-1.5 py-0.5 rounded leading-none uppercase ${getSeverityBadgeClass(
                                iss.severity
                              )}`}
                              title={iss.detail}
                            >
                              {iss.label}
                            </span>
                          ))
                        )}
                        {c.positives.map((pos: any, idx: number) => (
                          <span
                            key={`pos-${idx}`}
                            className="text-[9px] font-bold bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 px-1.5 py-0.5 rounded leading-none uppercase"
                            title={pos.detail}
                          >
                            ⭐ {pos.label}
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>

                  {/* Expanded Sub-table containing Ads */}
                  {isExpanded && (
                    <tr>
                      <td colSpan={10} className="px-3 py-3 bg-dark-bg/50 border-b border-dark-border/50">
                        <div className="pl-4 space-y-2">
                          <div className="flex justify-between items-center">
                            <h4 className="text-[10px] font-bold text-dark-text uppercase tracking-wider">
                              Creative Variations ({c.ads?.length || 0} Ads)
                            </h4>
                          </div>

                          {(!c.ads || c.ads.length === 0) ? (
                            <p className="text-[10px] text-dark-text3">No creative variation issues found under this campaign.</p>
                          ) : (
                            <div className="overflow-x-auto border border-dark-border/45 rounded-lg">
                              <table className="w-full text-xs text-left">
                                <thead>
                                  <tr className="bg-dark-bg2 text-dark-text3 border-b-2 border-dark-border text-[10px] uppercase tracking-wide">
                                    <th className="py-2.5 px-2 w-12 text-center">Thumb</th>
                                    <th className="py-2.5 px-2">Ad Name / Ad Set</th>
                                    <th className="py-2.5 px-2 w-20">Status</th>
                                    <th className="py-2.5 px-2 text-right w-20">Spend</th>
                                    <th className="py-2.5 px-2 text-right w-12">Sales</th>
                                    <th className="py-2.5 px-2 text-right w-20">Purchase Amt</th>
                                    <th className="py-2.5 px-2 text-right w-12">ROAS</th>
                                    <th className="py-2.5 px-2 text-right w-12">CTR</th>
                                    <th className="py-2.5 px-2 text-left w-64">Ad Performance Issues</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-dark-border/50 bg-dark-bg/30">
                                  {c.ads.map((ad: any) => {
                                    const adStatus = getStatusConfig(ad.effective_status);
                                    return (
                                      <tr key={ad.id} className="hover:bg-dark-bg3/50 transition-colors h-[52px]">
                                        <td className="py-2 px-2 text-center">
                                          {ad.thumbnail_url ? (
                                            <img
                                              src={ad.thumbnail_url}
                                              alt=""
                                              className="w-8 h-8 rounded object-cover border border-dark-border/40 mx-auto bg-dark-bg"
                                            />
                                          ) : (
                                            <div className="w-8 h-8 rounded border border-dark-border/30 bg-dark-bg3/30 flex items-center justify-center text-[9px] text-dark-text3 font-medium mx-auto">
                                              AD
                                            </div>
                                          )}
                                        </td>
                                        <td className="py-2 px-2">
                                          <div className="flex flex-col">
                                            <span className="font-semibold text-dark-text max-w-[320px] truncate">
                                              {ad.name}
                                            </span>
                                            <span className="text-[9px] text-dark-text3 max-w-[320px] truncate mt-0.5">
                                              {ad.adset_name}
                                            </span>
                                          </div>
                                        </td>
                                        <td className="py-2 px-2">
                                          <div className="flex items-center gap-1">
                                            <span className={`w-1 h-1 rounded-full ${adStatus.dot}`} />
                                            <span className={`text-[9px] font-medium ${adStatus.text}`}>
                                              {adStatus.label}
                                            </span>
                                          </div>
                                        </td>
                                        <td className="py-2 px-2 text-right tabular-nums text-dark-text2 font-semibold">
                                          {formatMoney(ad.spend)}
                                        </td>
                                        <td className="py-2 px-2 text-right tabular-nums text-dark-text2">
                                          {ad.purchases}
                                        </td>
                                        <td className="py-2 px-2 text-right tabular-nums text-dark-text2 font-semibold">
                                          {formatMoney(ad.revenue)}
                                        </td>
                                        <td className="py-2 px-2 text-right tabular-nums">
                                          {ad.spend > 0 ? (
                                            <span
                                              className={
                                                ad.roas >= 3
                                                  ? "text-emerald-400 font-bold"
                                                  : ad.roas >= 1.5
                                                  ? "text-amber-400"
                                                  : "text-red-400 font-semibold"
                                              }
                                            >
                                              {ad.roas.toFixed(2)}x
                                            </span>
                                          ) : (
                                            <span className="text-dark-text3">—</span>
                                          )}
                                        </td>
                                        <td className="py-2 px-2 text-right tabular-nums text-dark-text3">
                                          {formatPercent(ad.ctr)}
                                        </td>
                                        <td className="py-2 px-2">
                                          <div className="flex flex-wrap gap-1">
                                            {ad.issues.length === 0 ? (
                                              <span className="text-[8px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/15 px-1.5 py-0.5 rounded leading-none uppercase">
                                                Healthy
                                              </span>
                                            ) : (
                                              ad.issues.map((iss: any, idx: number) => (
                                                <span
                                                  key={idx}
                                                  className={`text-[8px] font-bold px-1.5 py-0.5 rounded leading-none uppercase ${getSeverityBadgeClass(
                                                    iss.severity
                                                  )}`}
                                                  title={iss.detail}
                                                >
                                                  {iss.label}
                                                </span>
                                              ))
                                            )}
                                            {ad.positives.map((pos: any, idx: number) => (
                                              <span
                                                key={`ad-pos-${idx}`}
                                                className="text-[8px] font-bold bg-indigo-500/10 text-indigo-400 border border-indigo-500/15 px-1.5 py-0.5 rounded leading-none uppercase"
                                                title={pos.detail}
                                              >
                                                ⭐ {pos.label}
                                              </span>
                                            ))}
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          )}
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
    </div>
  );
}
