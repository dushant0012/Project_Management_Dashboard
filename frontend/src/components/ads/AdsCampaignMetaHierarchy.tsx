import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
import { useEffect, useState, useMemo, Fragment } from "react";
import { ChevronDown, ExternalLink, MonitorPlay, RefreshCw, Download, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { useGetAdsCampaignMetaHierarchyQuery } from "../../store/adsApi";

interface Props {
  campaign: string | null;
  start?: string;
  end?: string;
  campaignId?: string;
  accountId?: string;
}

const AGE_GROUPS = ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"] as const;
type AgeGroup = typeof AGE_GROUPS[number];

const AGE_COLORS: Record<AgeGroup, string> = {
  "18-24": "#8b5cf6",
  "25-34": "#6366f1",
  "35-44": "#06b6d4",
  "45-54": "#f59e0b",
  "55-64": "#f97316",
  "65+":   "#ef4444",
};

function cellOpacity(spend: number, maxSpend: number): number {
  if (maxSpend === 0 || spend === 0) return 0;
  return Math.max(0.06, (spend / maxSpend) * 0.85);
}

function AgeBar({ ageSpends, totalSpend }: { ageSpends: Record<string, number>; totalSpend: number }) {
  if (totalSpend === 0) return <div className="h-1.5 bg-dark-bg3 rounded-full" />;
  return (
    <div className="flex h-1.5 w-full rounded-full overflow-hidden">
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

function GenderBar({ female, male, other }: { female: number; male: number; other: number }) {
  const total = female + male + other;
  if (total === 0) return null;
  return (
    <div className="flex h-1 w-full rounded-full overflow-hidden mt-1">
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

function money(value: number) {
  return `$${Number(value || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function num(value: number) {
  return Number(value || 0).toLocaleString("en-US");
}

function pct(value: number) {
  return `${Number(value || 0).toFixed(2)}x`;
}

function cleanPlacement(value: string) {
  return String(value || "unknown").replace(/_/g, " ");
}

function topPlacement(ad: any) {
  const placements = [...(ad.placements ?? [])].sort((a: any, b: any) => (b.spend ?? 0) - (a.spend ?? 0));
  const top = placements[0];
  if (!top) return "unknown";
  return `${cleanPlacement(top.channel)} / ${cleanPlacement(top.position)}`;
}

function adChannels(ad: any): string[] {
  const list = (ad.placements ?? []).map((p: any) => String(p.channel).toLowerCase());
  return Array.from(new Set(list)) as string[];
}

function urlLabel(url: string) {
  if (!url) return "No URL";
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`.slice(0, 48);
  } catch {
    return url.slice(0, 48);
  }
}

function MiniChannelBadge({ channel }: { channel: string }) {
  const c = String(channel).toLowerCase();
  if (c === "facebook") {
    return (
      <span className="bg-blue-600/10 text-blue-400 border border-blue-500/20 px-1 py-0.5 rounded text-[8px] uppercase font-bold tracking-wide">
        FB
      </span>
    );
  }
  if (c === "instagram") {
    return (
      <span className="bg-pink-600/10 text-pink-400 border border-pink-500/20 px-1 py-0.5 rounded text-[8px] uppercase font-bold tracking-wide">
        IG
      </span>
    );
  }
  if (c === "messenger") {
    return (
      <span className="bg-cyan-600/10 text-cyan-400 border border-cyan-500/20 px-1 py-0.5 rounded text-[8px] uppercase font-bold tracking-wide">
        MSG
      </span>
    );
  }
  if (c === "audience_network") {
    return (
      <span className="bg-purple-600/10 text-purple-400 border border-purple-500/20 px-1 py-0.5 rounded text-[8px] uppercase font-bold tracking-wide">
        AUD
      </span>
    );
  }
  return (
    <span className="bg-gray-600/10 text-dark-text3 border border-gray-500/20 px-1 py-0.5 rounded text-[8px] uppercase font-bold tracking-wide">
      {channel}
    </span>
  );
}

export default function AdsCampaignMetaHierarchy({ campaign, start, end, campaignId, accountId }: Props) {
  const [openAdSet, setOpenAdSet] = useState<string | null>(null);
  const [openAd, setOpenAd] = useState<string | null>(null);
  const [adSubTabs, setAdSubTabs] = useState<Record<string, "placements" | "demographics" | "pages">>({}); 
  const [isExporting, setIsExporting] = useState(false);
  const hasRequiredParams = Boolean(campaign && start && end);

  // ── Ad Sets sorting ──
  const [adSetSortBy, setAdSetSortBy] = useState<string>("spend");
  const [adSetSortDesc, setAdSetSortDesc] = useState<boolean>(true);

  // ── Per-adset Ads table sorting (shared key: `adset_id:field`) ──
  const [adsSortBy, setAdsSortBy] = useState<Record<string, string>>({});
  const [adsSortDesc, setAdsSortDesc] = useState<Record<string, boolean>>({});

  const handleExport = async () => {
    if (!hasRequiredParams) return;
    const campaignName = campaign || "";
    setIsExporting(true);
    try {
      const token = localStorage.getItem("tdo_token");
      const cleanStart = start === "undefined" || start === "null" ? "" : start;
      const cleanEnd = end === "undefined" || end === "null" ? "" : end;
      const url = `/api/ads/campaign-meta-hierarchy/export?name=${encodeURIComponent(campaignName)}&start=${cleanStart}&end=${cleanEnd}`;
      const response = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) {
        let errMsg = `Server returned status ${response.status}: ${response.statusText}`;
        try {
          const errData = await response.json();
          if (errData && errData.detail) {
            errMsg = errData.detail;
          }
        } catch (_) {}
        throw new Error(errMsg);
      }
      const blob = await response.blob();
      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = `Campaign_Ads_Export_${campaignName.replace(/\s+/g, "_")}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(downloadUrl);
    } catch (err: any) {
      console.error(err);
      alert(`Error exporting campaign data: ${err.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  const { currentData: data, isFetching, isError } = useGetAdsCampaignMetaHierarchyQuery(
    { name: campaign || "", start: start || "", end: end || "" },
    { skip: !hasRequiredParams }
  );

  const resolvedAccountId = accountId || data?.account_id;
  const resolvedCampaignId = campaignId || data?.campaign_id;

  useEffect(() => {
    const first = data?.ad_sets?.[0]?.id ?? null;
    setOpenAdSet(first);
  }, [data?.campaign, data?.date_range?.start, data?.date_range?.end]);

  const rawAdSets = data?.ad_sets ?? [];
  const summary = data?.summary ?? {};

  // ── sorted ad sets ──
  const adSets = useMemo(() => {
    const arr = [...rawAdSets];
    arr.sort((a: any, b: any) => {
      let va: any, vb: any;
      if (adSetSortBy === "name") {
        return adSetSortDesc
          ? String(b.name).localeCompare(String(a.name))
          : String(a.name).localeCompare(String(b.name));
      }
      switch (adSetSortBy) {
        case "spend":       va = a.spend ?? 0;       vb = b.spend ?? 0;       break;
        case "impressions": va = a.impressions ?? 0; vb = b.impressions ?? 0; break;
        case "clicks":      va = a.clicks ?? 0;      vb = b.clicks ?? 0;      break;
        case "purchases":   va = a.purchases ?? 0;   vb = b.purchases ?? 0;   break;
        case "roas":        va = a.roas ?? 0;        vb = b.roas ?? 0;        break;
        default:            va = a.spend ?? 0;       vb = b.spend ?? 0;
      }
      return adSetSortDesc ? vb - va : va - vb;
    });
    return arr;
  }, [rawAdSets, adSetSortBy, adSetSortDesc]);

  if (!hasRequiredParams) return null;

  if (isFetching && !data) {
    return <PageLoadingBoundary compact loading={!!(isFetching && !data)} skeleton={(
      <BodySkeleton name="Ads Campaign Meta Hierarchy" kind="table" labels={["Landing Page","Channel / Placement","Spend","Impressions","Clicks","Purchases","ROAS"]} rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  if (isError) {
    return <PageLoadingBoundary compact loading={!!(isFetching && !data)} skeleton={(
      <BodySkeleton name="Ads Campaign Meta Hierarchy" kind="table" labels={["Landing Page","Channel / Placement","Spend","Impressions","Clicks","Purchases","ROAS"]} rows={4} />
    )}>{(
      <div className="card mb-4 border-red-500/25 bg-red-500/5 text-red-300 text-xs">
        Failed to load Meta delivery breakdown for this campaign.
      </div>
    )}</PageLoadingBoundary>;
  }

  // ── helper: sort handler for ad sets ──
  const handleAdSetSort = (field: string) => {
    if (adSetSortBy === field) {
      setAdSetSortDesc(prev => !prev);
    } else {
      setAdSetSortBy(field);
      setAdSetSortDesc(field !== "name");
    }
  };

  // ── helper: sort handler for the ads table inside a specific ad set ──
  const handleAdsSort = (adSetId: string, field: string) => {
    const key = adSetId;
    const curField = adsSortBy[key] ?? "spend";
    if (curField === field) {
      setAdsSortDesc(prev => ({ ...prev, [key]: !(prev[key] ?? true) }));
    } else {
      setAdsSortBy(prev => ({ ...prev, [key]: field }));
      setAdsSortDesc(prev => ({ ...prev, [key]: field !== "name" }));
    }
  };

  // ── helper: render sortable th for ads table ──
  const renderAdsTh = (adSetId: string, label: string, field: string, align: "left" | "right" = "left") => {
    const curField = adsSortBy[adSetId] ?? "spend";
    const active = curField === field;
    const desc = adsSortDesc[adSetId] ?? true;
    const justify = align === "right" ? "justify-end" : "justify-start";
    return (
      <th
        key={field}
        className={`py-2.5 px-2 text-[10px] uppercase tracking-wider cursor-pointer select-none group text-${align}`}
        onClick={() => handleAdsSort(adSetId, field)}
      >
        <span className={`flex items-center gap-0.5 transition-colors ${justify} ${active ? "text-indigo-400 font-bold" : "text-dark-text3 hover:text-dark-text2"}` }>
          {label}
          {active ? (
            desc ? <ArrowDown size={9} className="shrink-0" /> : <ArrowUp size={9} className="shrink-0" />
          ) : (
            <ArrowUpDown size={9} className="opacity-20 group-hover:opacity-60 transition-opacity shrink-0" />
          )}
        </span>
      </th>
    );
  };

  return <PageLoadingBoundary compact loading={!!(isFetching && !data)} skeleton={(
      <BodySkeleton name="Ads Campaign Meta Hierarchy" kind="table" labels={["Landing Page","Channel / Placement","Spend","Impressions","Clicks","Purchases","ROAS"]} rows={4} />
    )}>{(
    <div className="card mb-4 border-indigo-500/15 bg-gradient-to-br from-indigo-500/[0.06] to-dark-bg2">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <div className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-400 flex items-center gap-1.5">
            <MonitorPlay size={12} /> Meta Delivery Breakdown
          </div>
          <h3 className="text-sm font-bold text-dark-text mt-1 flex items-center gap-1.5">
            <span>{campaign || "Campaign"} → Ad Sets → Ads</span>
            {resolvedAccountId && resolvedCampaignId && (
              <a
                href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${resolvedAccountId}&business_id=2781673898822047&selected_campaign_ids=${resolvedCampaignId}&selected_campaign_nav_source=ads_reporting&selected_nav_source=reporting&breakdown_regrouping=true&nav_source=reporting&campaign_reporting_pivot=true&insights_date_preset=last_30d${start && end ? `&insights_date=${start}_${end}` : ""}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-400/65 hover:text-indigo-300 transition-colors shrink-0 ml-1"
                title="Open Campaign in Meta Ads Manager"
              >
                <ExternalLink size={10} />
              </a>
            )}
          </h3>
          <p className="text-[10px] text-dark-text3 mt-0.5">
            Meta Ads API hierarchy for this campaign, grouped by ad set and ad creative.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isFetching && <RefreshCw className="w-3.5 h-3.5 text-dark-text3" />}
        </div>
      </div>

      {adSets.length === 0 ? (
        <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-3 py-3 text-[11px] text-amber-300">
          No Meta ad sets or ads were returned for this campaign in the selected date range.
        </div>
      ) : (
        <>
          {/* ── Ad Sets Sort Toolbar ── */}
          <div className="flex flex-wrap items-center gap-1.5 mb-2">
            <span className="text-[9px] font-extrabold uppercase tracking-widest text-dark-text3 mr-0.5">Sort Ad Sets:</span>
            {(["name", "spend", "impressions", "clicks", "purchases", "roas"] as const).map((field) => {
              const active = adSetSortBy === field;
              const labels: Record<string, string> = { name: "Name", spend: "Spend", impressions: "Impressions", clicks: "Clicks", purchases: "Purchases", roas: "ROAS" };
              return (
                <button
                  key={field}
                  onClick={() => handleAdSetSort(field)}
                  className={`flex items-center gap-0.5 px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide border transition-all ${
                    active
                      ? "bg-indigo-500/15 border-indigo-500/30 text-indigo-300"
                      : "bg-dark-bg3/20 border-dark-border/20 text-dark-text3 hover:text-dark-text2 hover:border-dark-border/40"
                  }`}
                >
                  {labels[field]}
                  {active ? (
                    adSetSortDesc ? <ArrowDown size={8} className="shrink-0" /> : <ArrowUp size={8} className="shrink-0" />
                  ) : (
                    <ArrowUpDown size={8} className="opacity-30 shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
          {/* ad sets list */}
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-2 mb-4">
            {[
              ["Ad Sets", summary.adset_count],
              ["Ads", summary.ad_count],
              ["Spend", money(summary.spend)],
              ["Impressions", num(summary.impressions)],
              ["Clicks", num(summary.clicks)],
              ["Video Views", num(summary.video_views)],
              ["Purchases", num(summary.purchases)],
              ["ROAS", pct(summary.roas)],
            ].map(([label, value]) => (
              <div key={label as string} className="rounded-xl border border-dark-border/50 bg-dark-bg3/35 px-3 py-2">
                <div className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold">{label}</div>
                <div className="text-xs font-extrabold text-dark-text mt-1 tabular-nums">{value}</div>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            {adSets.map((adSet: any) => {
              const open = openAdSet === adSet.id;
              return (
                <div key={adSet.id} className="rounded-2xl border border-dark-border/50 bg-dark-bg2/70 overflow-hidden">
                  <button
                    onClick={() => setOpenAdSet(open ? null : adSet.id)}
                    className="w-full px-3 py-2.5 flex items-center justify-between gap-3 hover:bg-dark-bg3/30 transition-colors"
                  >
                    <div className="text-left min-w-0">
                      <div className="flex items-center gap-1.5">
                        <div className="text-xs font-bold text-dark-text truncate max-w-[400px]">{adSet.name}</div>
                        {resolvedAccountId && adSet.id && (
                          <a
                            href={`https://adsmanager.facebook.com/adsmanager/manage/adsets?act=${resolvedAccountId}&business_id=2781673898822047&selected_adset_ids=${adSet.id}&selected_campaign_nav_source=ads_reporting&selected_nav_source=reporting&breakdown_regrouping=true&nav_source=reporting&campaign_reporting_pivot=true&insights_date_preset=last_30d${start && end ? `&insights_date=${start}_${end}` : ""}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-indigo-400/65 hover:text-indigo-300 transition-colors shrink-0"
                            title="Open Ad Set in Meta Ads Manager"
                          >
                            <ExternalLink size={10} />
                          </a>
                        )}
                      </div>
                      <div className="text-[10px] text-dark-text3 mt-0.5">
                        {adSet.ads?.length ?? 0} ads · {money(adSet.spend)} spend · {num(adSet.impressions)} impressions · {num(adSet.clicks)} clicks
                      </div>
                    </div>
                    <div className="flex items-center gap-4 shrink-0 text-[10px] text-dark-text3">
                      <span>Purchases: <b className="text-dark-text2">{num(adSet.purchases)}</b></span>
                      <span>ROAS: <b className="text-indigo-300">{pct(adSet.roas)}</b></span>
                      <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180 text-indigo-400" : ""}`} />
                    </div>
                  </button>

                  {open && (
                    <div className="overflow-x-auto border-t border-dark-border/50">
                      <ColorableTable id="AdsCampaignMetaHierarchy-1"><table className="w-full text-xs">
                        <thead>
                          <tr className="border-b-2 border-dark-border">
                            {renderAdsTh(adSet.id, "Ad / Creative", "name", "left")}
                            <th className="text-left px-2 py-2.5 text-[10px] uppercase tracking-wider text-dark-text3">Landing Page</th>
                            <th className="text-left px-2 py-2.5 text-[10px] uppercase tracking-wider text-dark-text3">Channel / Placement</th>
                            {renderAdsTh(adSet.id, "Spend", "spend", "right")}
                            {renderAdsTh(adSet.id, "Views", "video_views", "right")}
                            {renderAdsTh(adSet.id, "Clicks", "clicks", "right")}
                            {renderAdsTh(adSet.id, "Purchases", "purchases", "right")}
                            {renderAdsTh(adSet.id, "ROAS", "roas", "right")}
                            <th className="w-8 py-2.5 px-2" />
                          </tr>
                        </thead>
                        <tbody>
                          {(() => {
                            const sortField = adsSortBy[adSet.id] ?? "spend";
                            const sortDesc = adsSortDesc[adSet.id] ?? true;
                            const sortedAds = [...(adSet.ads ?? [])].sort((a: any, b: any) => {
                              if (sortField === "name") {
                                return sortDesc
                                  ? String(b.name).localeCompare(String(a.name))
                                  : String(a.name).localeCompare(String(b.name));
                              }
                              const va = a[sortField] ?? 0;
                              const vb = b[sortField] ?? 0;
                              return sortDesc ? vb - va : va - vb;
                            });
                            return sortedAds.map((ad: any) => {
                            const isAdOpen = openAd === ad.id;
                            const channels = adChannels(ad);
                            const activeAdSubTab = adSubTabs[ad.id] ?? "placements";
                            return (
                              <Fragment key={ad.id}>
                                <tr
                                  onClick={() => setOpenAd(isAdOpen ? null : ad.id)}
                                  className="border-b border-dark-border/50 hover:bg-dark-bg3/50 cursor-pointer h-[52px]"
                                >
                                  <td className="px-2 py-2 min-w-[220px]">
                                    <div className="flex items-center gap-2">
                                      {ad.thumbnail_url ? (
                                        <img src={ad.thumbnail_url} alt="" className="w-9 h-9 rounded-lg object-cover border border-dark-border/50" />
                                      ) : (
                                        <div className="w-9 h-9 rounded-lg bg-dark-bg3 border border-dark-border/50 flex items-center justify-center text-dark-text3">
                                          <MonitorPlay size={14} />
                                        </div>
                                      )}
                                      <div className="min-w-0">
                                        <div className="flex items-center gap-1.5">
                                          <div className="font-semibold text-dark-text truncate max-w-[180px]" title={ad.name}>{ad.name}</div>
                                          {resolvedAccountId && ad.id && (
                                            <a
                                              href={`https://adsmanager.facebook.com/adsmanager/manage/ads?act=${resolvedAccountId}&business_id=2781673898822047&selected_ad_ids=${ad.id}&selected_campaign_nav_source=ads_reporting&selected_nav_source=reporting&breakdown_regrouping=true&nav_source=reporting&campaign_reporting_pivot=true&insights_date_preset=last_30d${start && end ? `&insights_date=${start}_${end}` : ""}`}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              onClick={(e) => e.stopPropagation()}
                                              className="text-indigo-400/65 hover:text-indigo-300 transition-colors shrink-0"
                                              title="Open Ad in Meta Ads Manager"
                                            >
                                              <ExternalLink size={10} />
                                            </a>
                                          )}
                                        </div>
                                        {ad.cta_type && <div className="text-[9px] text-dark-text3 uppercase font-semibold">CTA: {ad.cta_type}</div>}
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-2 py-2 min-w-[220px]">
                                    {ad.landing_page_url ? (
                                      <a
                                        href={ad.landing_page_url}
                                        target="_blank"
                                        rel="noreferrer"
                                        onClick={e => e.stopPropagation()}
                                        className="text-indigo-300 hover:text-indigo-200 flex items-center gap-1 truncate max-w-[200px]"
                                        title={ad.landing_page_url}
                                      >
                                        {urlLabel(ad.landing_page_url)} <ExternalLink size={10} />
                                      </a>
                                    ) : (
                                      <span className="text-dark-text3">Not returned</span>
                                    )}
                                  </td>
                                  <td className="px-2 py-2 text-dark-text2 min-w-[160px]">
                                    <div className="flex flex-wrap gap-1 items-center">
                                      {channels.map((chan) => (
                                        <MiniChannelBadge key={chan} channel={chan} />
                                      ))}
                                      <span className="text-[10px] text-dark-text3 ml-1 capitalize truncate max-w-[100px]" title={topPlacement(ad)}>
                                        {topPlacement(ad)}
                                      </span>
                                    </div>
                                  </td>
                                  <td className="px-2 py-2 text-right tabular-nums font-semibold text-dark-text2">{money(ad.spend)}</td>
                                  <td className="px-2 py-2 text-right tabular-nums text-dark-text2">{num(ad.video_views)}</td>
                                  <td className="px-2 py-2 text-right tabular-nums text-dark-text2">{num(ad.clicks)}</td>
                                  <td className="px-2 py-2 text-right tabular-nums text-dark-text2">{num(ad.purchases)}</td>
                                  <td className="px-2 py-2 text-right tabular-nums font-bold text-indigo-300">{pct(ad.roas)}</td>
                                  <td className="py-2 px-2 text-right">
                                    <ChevronDown size={12} className={`transition-transform text-dark-text3 ${isAdOpen ? "rotate-180 text-indigo-400" : ""}`} />
                                  </td>
                                </tr>

                                {/* ── Placement Breakdown Sub-table ── */}
                                {isAdOpen && ad.placements && ad.placements.length > 0 && (
                                  <tr>
                                    <td colSpan={9} className="p-0 bg-dark-bg3/10 border-b border-dark-border/50">
                                      <div className="px-6 py-3 bg-dark-bg3/15 border-l-2 border-indigo-500/40 space-y-3">
                                        
                                        {/* Sub-tab selection menu */}
                                        <div className="flex items-center gap-1.5 bg-dark-bg3/40 border border-dark-border/20 rounded-lg p-0.5 w-max text-[8.5px] font-bold uppercase tracking-wider">
                                          <button
                                            onClick={() => setAdSubTabs(prev => ({ ...prev, [ad.id]: "placements" }))}
                                            className={`px-2.5 py-0.5 rounded transition-all ${activeAdSubTab === "placements" ? "bg-indigo-500/10 text-indigo-300 border border-indigo-500/15" : "text-dark-text3 hover:text-dark-text"}`}
                                          >
                                            Placement splits
                                          </button>
                                          {ad.ga4_landing_pages && ad.ga4_landing_pages.length > 0 && (
                                            <button
                                              onClick={() => setAdSubTabs(prev => ({ ...prev, [ad.id]: "pages" }))}
                                              className={`px-2.5 py-0.5 rounded transition-all ${activeAdSubTab === "pages" ? "bg-indigo-500/10 text-indigo-300 border border-indigo-500/15" : "text-dark-text3 hover:text-dark-text"}`}
                                            >
                                              Page Visits (GA4)
                                            </button>
                                          )}
                                          {ad.demographics && ad.demographics.age_groups && Object.keys(ad.demographics.age_groups).length > 0 && (
                                            <button
                                              onClick={() => setAdSubTabs(prev => ({ ...prev, [ad.id]: "demographics" }))}
                                              className={`px-2.5 py-0.5 rounded transition-all ${activeAdSubTab === "demographics" ? "bg-indigo-500/10 text-indigo-300 border border-indigo-500/15" : "text-dark-text3 hover:text-dark-text"}`}
                                            >
                                              Demographics
                                            </button>
                                          )}
                                        </div>

                                        {/* Tab 1: Placements splits */}
                                        {activeAdSubTab === "placements" && (
                                          <div className="space-y-2 animate-fadeIn">
                                            <div className="text-[9px] font-extrabold uppercase tracking-widest text-indigo-400">
                                              Placement Performance Splits
                                            </div>
                                            <div className="overflow-x-auto rounded-lg border border-dark-border/40 bg-dark-bg2/40">
                                              <table className="w-full text-left text-xs font-medium text-dark-text2">
                                                <thead>
                                                  <tr className="bg-dark-bg2 text-[10px] uppercase tracking-wider text-dark-text3 border-b-2 border-dark-border font-semibold">
                                                    <th className="px-2 py-2.5">Placement / Position</th>
                                                    <th className="px-2 py-2.5 text-right">Spend</th>
                                                    <th className="px-2 py-2.5 text-right">Impressions</th>
                                                    <th className="px-2 py-2.5 text-right">Clicks</th>
                                                    <th className="px-2 py-2.5 text-right">Purchases</th>
                                                    <th className="px-2 py-2.5 text-right">ROAS</th>
                                                  </tr>
                                                </thead>
                                                <tbody className="divide-y divide-dark-border/50">
                                                  {ad.placements.map((p: any, idx: number) => {
                                                    const pRoas = p.spend > 0 ? p.purchase_value / p.spend : 0.0;
                                                    return (
                                                      <tr key={idx} className="hover:bg-dark-bg3/50 font-sans h-10">
                                                        <td className="px-2 py-2 capitalize text-dark-text">
                                                          {cleanPlacement(p.channel)} / {cleanPlacement(p.position)}
                                                        </td>
                                                        <td className="px-2 py-2 text-right tabular-nums">{money(p.spend)}</td>
                                                        <td className="px-2 py-2 text-right tabular-nums">{num(p.impressions)}</td>
                                                        <td className="px-2 py-2 text-right tabular-nums">{num(p.clicks)}</td>
                                                        <td className="px-2 py-2 text-right tabular-nums">{num(p.purchases)}</td>
                                                        <td className={`px-2 py-2 text-right tabular-nums font-bold ${
                                                          pRoas >= 3 ? "text-emerald-400" : pRoas >= 1.5 ? "text-amber-400" : "text-red-400"
                                                        }`}>
                                                          {pRoas > 0 ? `${pRoas.toFixed(2)}x` : "—"}
                                                        </td>
                                                      </tr>
                                                    );
                                                  })}
                                                </tbody>
                                              </table>
                                            </div>
                                          </div>
                                        )}

                                        {/* Tab 2: Visited pages */}
                                        {activeAdSubTab === "pages" && ad.ga4_landing_pages && ad.ga4_landing_pages.length > 0 && (
                                          <div className="space-y-2 animate-fadeIn">
                                            <div className="text-[9px] font-extrabold uppercase tracking-widest text-indigo-400">
                                              Top Page Visits (GA4) & Stock
                                            </div>
                                            <div className="space-y-1.5">
                                              {ad.ga4_landing_pages.map((lp: any) => (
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
                                                      onClick={e => e.stopPropagation()}
                                                    >
                                                      <ExternalLink size={10} />
                                                    </a>
                                                    <span className="text-[10px] text-dark-text truncate mr-2" title={lp.landing_page}>
                                                      {lp.landing_page}
                                                    </span>
                                                    {lp.inventory !== undefined && lp.inventory !== null && (
                                                      <span className={`px-1.5 py-0.5 rounded text-[8px] font-bold shrink-0 ${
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

                                         {/* Tab 3: Demographics */}
                                         {activeAdSubTab === "demographics" && ad.demographics && (
                                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 animate-fadeIn">
                                            {/* Age and Gender split bars */}
                                            <div className="bg-dark-bg2/40 border border-dark-border/40 rounded-xl p-3 space-y-3">
                                              <div>
                                                <div className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold mb-1">
                                                  Age Group Split
                                                </div>
                                                {(() => {
                                                  const totalSpend = AGE_GROUPS.reduce((sum, ag) => sum + (ad.demographics.age_groups[ag]?.spend ?? 0), 0);
                                                  const ageSpends: Record<string, number> = {};
                                                  for (const ag of AGE_GROUPS) ageSpends[ag] = ad.demographics.age_groups[ag]?.spend ?? 0;
                                                  const topAgeByPurchases = AGE_GROUPS.reduce(
                                                    (best, a) => ((ad.demographics.age_groups[a]?.purchases ?? 0) > (ad.demographics.age_groups[best]?.purchases ?? 0) ? a : best),
                                                    AGE_GROUPS[0]
                                                  );
                                                  return (
                                                    <div className="space-y-2">
                                                      <AgeBar ageSpends={ageSpends} totalSpend={totalSpend} />
                                                      <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                                                        {AGE_GROUPS.map((ag) => {
                                                          const sp = ageSpends[ag] ?? 0;
                                                          if (sp === 0) return null;
                                                          const percent = totalSpend > 0 ? ((sp / totalSpend) * 100).toFixed(0) : "0";
                                                          return (
                                                            <span key={ag} className="flex items-center gap-1 text-[8px] text-dark-text3">
                                                              <span className="w-1.5 h-1.5 rounded-sm shrink-0" style={{ backgroundColor: AGE_COLORS[ag] }} />
                                                              {ag}: {percent}%
                                                            </span>
                                                          );
                                                        })}
                                                      </div>
                                                      <div className="text-[9px] text-dark-text3 pt-1 border-t border-dark-border/15">
                                                        Top performing age bracket by purchase count is <span className="font-extrabold text-indigo-400">{topAgeByPurchases}</span>
                                                      </div>
                                                    </div>
                                                  );
                                                })()}
                                              </div>
                                              <div>
                                                <div className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold mb-1">
                                                  Gender Split
                                                </div>
                                                {(() => {
                                                  const f = ad.demographics.female?.spend ?? 0;
                                                  const m = ad.demographics.male?.spend ?? 0;
                                                  const o = ad.demographics.other?.spend ?? 0;
                                                  const total = f + m + o;
                                                  return (
                                                    <div className="space-y-1.5">
                                                      <GenderBar female={f} male={m} other={o} />
                                                      <div className="flex flex-wrap gap-x-2 gap-y-0.5 mt-1.5">
                                                        {f > 0 && (
                                                          <span className="flex items-center gap-1 text-[8px] text-pink-400 font-bold">
                                                            <span className="w-1.5 h-1.5 rounded-sm shrink-0 bg-[#ec4899]" />
                                                            Female {total > 0 ? ((f / total) * 100).toFixed(0) : 0}%
                                                          </span>
                                                        )}
                                                        {m > 0 && (
                                                          <span className="flex items-center gap-1 text-[8px] text-blue-400 font-bold">
                                                            <span className="w-1.5 h-1.5 rounded-sm shrink-0 bg-[#3b82f6]" />
                                                            Male {total > 0 ? ((m / total) * 100).toFixed(0) : 0}%
                                                          </span>
                                                        )}
                                                        {o > 0 && (
                                                          <span className="flex items-center gap-1 text-[8px] text-gray-400 font-bold">
                                                            <span className="w-1.5 h-1.5 rounded-sm shrink-0 bg-[#6b7280]" />
                                                            Other {total > 0 ? ((o / total) * 100).toFixed(0) : 0}%
                                                          </span>
                                                        )}
                                                      </div>
                                                    </div>
                                                  );
                                                })()}
                                              </div>
                                            </div>

                                            {/* Heatmap table */}
                                            <div className="bg-dark-bg2/40 border border-dark-border/40 rounded-xl p-3">
                                              <div className="text-[8.5px] uppercase tracking-wider text-dark-text3 font-extrabold mb-2">
                                                Demographic Heatmap
                                              </div>
                                              <div className="overflow-x-auto">
                                                <table className="w-full text-xs text-left">
                                                  <thead>
                                                    <tr className="text-dark-text3 text-[10px] uppercase tracking-wide border-b-2 border-dark-border">
                                                      <th className="px-2 py-2.5">Age</th>
                                                      <th className="px-2 py-2.5 text-center text-pink-400">Female</th>
                                                      <th className="px-2 py-2.5 text-center text-blue-400">Male</th>
                                                      <th className="px-2 py-2.5 text-center text-gray-400">Other</th>
                                                    </tr>
                                                  </thead>
                                                  <tbody>
                                                    {(() => {
                                                      const f = ad.demographics.female?.spend ?? 0;
                                                      const m = ad.demographics.male?.spend ?? 0;
                                                      const o = ad.demographics.other?.spend ?? 0;
                                                      const maxFemale = Math.max(...AGE_GROUPS.map(a => ad.demographics.age_groups[a]?.female ?? 0), 1);
                                                      const maxMale   = Math.max(...AGE_GROUPS.map(a => ad.demographics.age_groups[a]?.male ?? 0), 1);
                                                      const maxOther  = Math.max(...AGE_GROUPS.map(a => ad.demographics.age_groups[a]?.other ?? 0), 1);
                                                      return (
                                                        <>
                                                          {AGE_GROUPS.map((age) => {
                                                            const cellFemale = ad.demographics.age_groups[age]?.female ?? 0;
                                                            const cellMale   = ad.demographics.age_groups[age]?.male ?? 0;
                                                            const cellOther  = ad.demographics.age_groups[age]?.other ?? 0;
                                                            return (
                                                              <tr key={age} className="border-b border-dark-border/50 h-10">
                                                                <td className="px-2 py-2 font-semibold text-dark-text2">{age}</td>
                                                                <td className="px-2 py-1 text-center">
                                                                  <div
                                                                    className="inline-flex px-1.5 py-0.5 rounded text-pink-300 tabular-nums text-[9px] font-bold"
                                                                    style={{ backgroundColor: `rgba(236, 72, 153, ${cellOpacity(cellFemale, maxFemale)})` }}
                                                                  >
                                                                    ${cellFemale.toFixed(0)}
                                                                  </div>
                                                                </td>
                                                                <td className="px-2 py-1 text-center">
                                                                  <div
                                                                    className="inline-flex px-1.5 py-0.5 rounded text-blue-300 tabular-nums text-[9px] font-bold"
                                                                    style={{ backgroundColor: `rgba(59, 130, 246, ${cellOpacity(cellMale, maxMale)})` }}
                                                                  >
                                                                    ${cellMale.toFixed(0)}
                                                                  </div>
                                                                </td>
                                                                <td className="px-2 py-1 text-center">
                                                                  <div
                                                                    className="inline-flex px-1.5 py-0.5 rounded text-gray-300 tabular-nums text-[9px] font-bold"
                                                                    style={{ backgroundColor: `rgba(107, 114, 128, ${cellOpacity(cellOther, maxOther)})` }}
                                                                  >
                                                                    ${cellOther.toFixed(0)}
                                                                  </div>
                                                                </td>
                                                              </tr>
                                                            );
                                                          })}
                                                          <tr className="border-t border-dark-border/50 font-extrabold bg-dark-bg3/10 h-10">
                                                            <td className="px-2 py-2 text-dark-text">Total</td>
                                                            <td className="px-2 py-2 text-center text-pink-400">${f.toFixed(0)}</td>
                                                            <td className="px-2 py-2 text-center text-blue-400">${m.toFixed(0)}</td>
                                                            <td className="px-2 py-2 text-center text-gray-400">${o.toFixed(0)}</td>
                                                          </tr>
                                                        </>
                                                      );
                                                    })()}
                                                  </tbody>
                                                </table>
                                              </div>
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          });
                          })()}
                        </tbody>
                      </table></ColorableTable>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  )}</PageLoadingBoundary>;
}
