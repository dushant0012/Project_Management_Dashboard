import ColorableTable from "../../table/ColorableTable";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useMemo, useState } from "react";
import {
  MonitorPlay, Search, ChevronUp, ChevronDown, ExternalLink,
  AlertTriangle, Layers, DollarSign, Eye, ShoppingCart,
} from "lucide-react";
import { useGetMetaAdsViewQuery } from "../../../store/metaAdsApi";

// ─── Types ────────────────────────────────────────────────────────────────────

interface AdRow {
  id: string;
  name: string;
  campaign_name: string;
  adset_name: string;
  effective_status: "ACTIVE" | "PAUSED" | "IN_PROCESS" | "ARCHIVED" | "UNKNOWN";
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  ctr: number;
  cpc: number;
  cpm: number;
  frequency: number;
  purchases: number;
  purchase_value: number;
  roas: number;
  view_content: number;
  add_to_cart: number;
  video_views: number;
  thumbnail_url: string;
  landing_page_url: string;
  cta_type: string;
  channels?: string[];
  conversion_rate: number;
}

type SortKey = keyof Pick<
  AdRow,
  "name" | "spend" | "impressions" | "purchases" | "purchase_value" | "roas" | "ctr" | "cpc" | "clicks" | "conversion_rate" | "campaign_name"
>;
type SortDir = "asc" | "desc";

type DeliveryFilter = "all" | "active" | "learning" | "draft" | "paused";

// ─── Delivery badge config ─────────────────────────────────────────────────────

const DELIVERY_CFG: Record<
  string,
  { dot: string; text: string; label: string; filter: DeliveryFilter }
> = {
  ACTIVE:     { dot: "bg-emerald-400", text: "text-emerald-400", label: "Active",   filter: "active" },
  IN_PROCESS: { dot: "bg-blue-400",    text: "text-blue-400",    label: "Learning", filter: "learning" },
  PAUSED:     { dot: "bg-amber-400",   text: "text-amber-400",   label: "Paused",   filter: "paused" },
  ARCHIVED:   { dot: "bg-gray-500",    text: "text-gray-400",    label: "In Draft", filter: "draft" },
  UNKNOWN:    { dot: "bg-gray-600",    text: "text-dark-text3",  label: "—",        filter: "draft" },
};

function DeliveryBadge({ status }: { status: string }) {
  const cfg = DELIVERY_CFG[status] ?? DELIVERY_CFG.UNKNOWN;
  return (
    <div className="flex items-center gap-1.5">
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${cfg.dot}`} />
      <span className={`text-[10px] font-semibold ${cfg.text}`}>{cfg.label}</span>
    </div>
  );
}

// ─── ROAS colour ──────────────────────────────────────────────────────────────

function roasClass(r: number) {
  if (r >= 3) return "text-emerald-400 font-bold";
  if (r >= 1.5) return "text-amber-400 font-semibold";
  return "text-red-400 font-semibold";
}

function convRateClass(r: number) {
  if (r >= 2.0) return "text-emerald-400 font-bold";
  if (r >= 0.5) return "text-amber-400 font-semibold";
  return "text-red-400 font-semibold";
}

// ─── Channel badge renderer ───────────────────────────────────────────────────

function ChannelBadge({ channel }: { channel: string }) {
  const c = String(channel).toLowerCase();
  if (c === "facebook") {
    return (
      <span className="bg-blue-600/10 text-blue-400 border border-blue-500/20 px-1.5 py-0.5 rounded text-[9px] uppercase font-bold tracking-wide">
        Facebook
      </span>
    );
  }
  if (c === "instagram") {
    return (
      <span className="bg-pink-600/10 text-pink-400 border border-pink-500/20 px-1.5 py-0.5 rounded text-[9px] uppercase font-bold tracking-wide">
        Instagram
      </span>
    );
  }
  if (c === "messenger") {
    return (
      <span className="bg-cyan-600/10 text-cyan-400 border border-cyan-500/20 px-1.5 py-0.5 rounded text-[9px] uppercase font-bold tracking-wide">
        Messenger
      </span>
    );
  }
  if (c === "audience_network") {
    return (
      <span className="bg-purple-600/10 text-purple-400 border border-purple-500/20 px-1.5 py-0.5 rounded text-[9px] uppercase font-bold tracking-wide">
        Aud. Network
      </span>
    );
  }
  return (
    <span className="bg-gray-600/10 text-dark-text3 border border-gray-500/20 px-1.5 py-0.5 rounded text-[9px] uppercase font-bold tracking-wide">
      {channel}
    </span>
  );
}

// ─── Sortable header cell ─────────────────────────────────────────────────────

function SortTh({
  label, col, sortKey, sortDir, onSort, align = "right",
}: {
  label: string; col: SortKey; sortKey: SortKey; sortDir: SortDir;
  onSort: (k: SortKey) => void; align?: "left" | "right";
}) {
  const active = sortKey === col;
  const alignClass = align === "left" ? "text-left" : "text-right";
  const justifyClass = align === "left" ? "justify-start" : "justify-end";
  return (
    <th
      className={`px-2 py-2.5 cursor-pointer select-none hover:text-dark-text transition-colors ${alignClass}`}
      onClick={() => onSort(col)}
    >
      <span className={`inline-flex items-center gap-0.5 ${justifyClass} w-full`}>
        {label}
        {active ? (
          sortDir === "asc" ? <ChevronUp size={10} /> : <ChevronDown size={10} />
        ) : (
          <ChevronDown size={10} className="opacity-30" />
        )}
      </span>
    </th>
  );
}

// ─── Main Component ────────────────────────────────────────────────────────────

export default function MetaAdsViewTab({ start, end }: { start?: string; end?: string }) {
  const { data, isLoading, isError, error } = useGetMetaAdsViewQuery({ start, end });

  const [search, setSearch] = useState("");
  const [deliveryFilter, setDeliveryFilter] = useState<DeliveryFilter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("spend");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [groupByCampaign, setGroupByCampaign] = useState(false);

  function handleSort(k: SortKey) {
    if (k === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(k);
      setSortDir("desc");
    }
  }

  const ads: AdRow[] = useMemo(() => {
    return (data?.ads ?? []).map((ad: any) => ({
      ...ad,
      conversion_rate: ad.clicks > 0 ? (ad.purchases / ad.clicks) * 100 : 0.0,
    }));
  }, [data]);

  const filtered = useMemo(() => {
    let rows = ads;

    if (deliveryFilter !== "all") {
      rows = rows.filter(
        (r) => (DELIVERY_CFG[r.effective_status]?.filter ?? "draft") === deliveryFilter
      );
    }

    const q = search.trim().toLowerCase();
    if (q) {
      rows = rows.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.campaign_name.toLowerCase().includes(q) ||
          r.adset_name.toLowerCase().includes(q)
      );
    }

    return [...rows].sort((a, b) => {
      const av = a[sortKey] as number | string;
      const bv = b[sortKey] as number | string;
      const dir = sortDir === "asc" ? 1 : -1;
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }, [ads, deliveryFilter, search, sortKey, sortDir]);

  const totals = useMemo(
    () => ({
      impressions: filtered.reduce((a, r) => a + r.impressions, 0),
      clicks: filtered.reduce((a, r) => a + r.clicks, 0),
      spend: filtered.reduce((a, r) => a + r.spend, 0),
      purchases: filtered.reduce((a, r) => a + r.purchases, 0),
      purchase_value: filtered.reduce((a, r) => a + r.purchase_value, 0),
    }),
    [filtered]
  );
  const totalRoas = totals.spend > 0 ? totals.purchase_value / totals.spend : 0;
  const totalConvRate = totals.clicks > 0 ? (totals.purchases / totals.clicks) * 100 : 0;

  if (isLoading) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Ads View" kind="table" labels={["Ad / Creative","Channel","Delivery"]} rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  if (isError) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Ads View" kind="table" labels={["Ad / Creative","Channel","Delivery"]} rows={4} />
    )}>{(
      <div className="card border-red-500/30 bg-red-500/5 text-red-300 text-xs flex items-start gap-2">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
        <div>
          <div className="font-semibold">Ads view data unavailable</div>
          <div className="mt-1 text-red-200/80">
            {(error as any)?.data?.detail ?? "Failed to load Meta Ads view data"}
          </div>
        </div>
      </div>
    )}</PageLoadingBoundary>;
  }

  const statCards = [
    { label: "Total Ads",         icon: Layers,       value: (data?.total_ads ?? ads.length).toLocaleString(),        border: "border-indigo-500/20",  bg: "bg-indigo-500/10",  iconText: "text-indigo-400" },
    { label: "Total Spend",       icon: DollarSign,   value: `$${(data?.total_spend ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`, border: "border-violet-500/20", bg: "bg-violet-500/10", iconText: "text-violet-400" },
    { label: "Total Impressions", icon: Eye,          value: (data?.total_impressions ?? 0).toLocaleString(),         border: "border-cyan-500/20",    bg: "bg-cyan-500/10",    iconText: "text-cyan-400" },
    { label: "Total Purchases",   icon: ShoppingCart, value: (data?.total_purchases ?? 0).toLocaleString(),          border: "border-emerald-500/20", bg: "bg-emerald-500/10", iconText: "text-emerald-400" },
  ];

  return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Ads View" kind="table" labels={["Ad / Creative","Channel","Delivery"]} rows={4} />
    )}>{(
    <div className="space-y-4 mt-1">

      {/* ── Stat bar ──────────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {statCards.map((s) => {
          const Icon = s.icon;
          return (
            <div key={s.label} className={`bg-dark-bg2 border ${s.border} rounded-xl p-4 flex flex-col gap-1.5`}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-dark-text3 font-medium">{s.label}</span>
                <div className={`w-6 h-6 ${s.bg} rounded-md flex items-center justify-center ${s.iconText}`}>
                  <Icon size={12} />
                </div>
              </div>
              <span className="text-xl font-bold text-dark-text">{s.value}</span>
            </div>
          );
        })}
      </div>

      {/* ── Controls row ─────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search size={12} className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" />
          <input
            type="text"
            placeholder="Search ads, campaigns, ad sets…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 bg-dark-bg2 border border-dark-border rounded-lg text-xs text-dark-text2 placeholder:text-dark-text3 outline-none focus:border-indigo-500/50 transition-colors"
          />
        </div>

        <div className="flex items-center gap-0.5 bg-dark-bg2 border border-dark-border rounded-lg p-0.5">
          {(
            [
              ["all",      "All"],
              ["active",   "Active"],
              ["learning", "Learning"],
              ["draft",    "In Draft"],
              ["paused",   "Paused"],
            ] as [DeliveryFilter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setDeliveryFilter(key)}
              className={`text-[11px] px-2.5 py-1 rounded-md font-semibold transition-colors ${
                deliveryFilter === key
                  ? "bg-indigo-500/20 text-indigo-300"
                  : "text-dark-text3 hover:text-dark-text2"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* ── Table ─────────────────────────────────────────────── */}
      <div className="bg-dark-bg2 border border-dark-border rounded-xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <ColorableTable id="MetaAdsViewTab-1"><table className="w-full text-xs">
            <thead>
              <tr className="text-dark-text3 border-b-2 border-dark-border text-[10px] uppercase tracking-wide">
                <th className="text-left px-2 py-2.5 min-w-[220px]">Ad / Creative</th>
                <SortTh label="Campaign"      col="campaign_name"  sortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="left" />
                <th className="text-left px-2 py-2.5 min-w-[110px]">Channel</th>
                <th className="text-left px-2 py-2.5 min-w-[80px]">Delivery</th>
                <SortTh label="Impressions"   col="impressions"    sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                <SortTh label="Clicks"        col="clicks"         sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                <SortTh label="Spend"         col="spend"          sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                <SortTh label="Revenue"       col="purchase_value" sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                <SortTh label="ROAS"          col="roas"           sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                <SortTh label="Conv. Rate"    col="conversion_rate"sortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-12 text-center text-dark-text3 text-xs">
                    <div className="flex flex-col items-center gap-2">
                      <MonitorPlay size={32} className="opacity-20" />
                      <span>No ads match the current filters.</span>
                    </div>
                  </td>
                </tr>
              ) : (
                filtered.map((ad) => (
                  <tr key={ad.id} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors align-middle h-[52px]">
                    {/* Thumbnail + Ad name */}
                    <td className="px-2 py-2">
                      <div className="flex items-start gap-2.5">
                        <div className="w-10 h-10 rounded-lg overflow-hidden bg-dark-bg3 border border-dark-border shrink-0 flex items-center justify-center">
                          {ad.thumbnail_url ? (
                            <img
                              src={ad.thumbnail_url}
                              alt={ad.name}
                              className="w-full h-full object-cover"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = "none";
                              }}
                            />
                          ) : (
                            <MonitorPlay size={18} className="text-dark-text3 opacity-40" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-dark-text font-semibold truncate max-w-[160px] text-[11px]" title={ad.name}>
                              {ad.name}
                            </span>
                            {ad.cta_type && (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border border-indigo-500/25 bg-indigo-500/10 text-indigo-300 uppercase tracking-wide shrink-0 font-sans">
                                {ad.cta_type.replace(/_/g, " ")}
                              </span>
                            )}
                            {ad.landing_page_url && (
                              <a
                                href={ad.landing_page_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-dark-text3 hover:text-indigo-400 transition-colors"
                                title={ad.landing_page_url}
                              >
                                <ExternalLink size={10} />
                              </a>
                            )}
                          </div>
                          <div className="text-[9.5px] text-dark-text3/60 truncate max-w-[200px]" title={ad.adset_name}>
                            {ad.adset_name}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Campaign Column */}
                    <td className="px-2 py-2 text-left font-medium text-dark-text2">
                      <div className="truncate max-w-[160px]" title={ad.campaign_name}>
                        {ad.campaign_name}
                      </div>
                    </td>

                    {/* Channels Badges Column */}
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap gap-1 max-w-[110px]">
                        {ad.channels && ad.channels.length > 0 ? (
                          ad.channels.map((chan) => (
                            <ChannelBadge key={chan} channel={chan} />
                          ))
                        ) : (
                          <span className="text-dark-text3">—</span>
                        )}
                      </div>
                    </td>

                    <td className="px-2 py-2">
                      <DeliveryBadge status={ad.effective_status} />
                    </td>

                    <td className="px-2 py-2 text-dark-text3 tabular-nums text-right">
                      {ad.impressions.toLocaleString()}
                    </td>

                    <td className="px-2 py-2 text-dark-text3 tabular-nums text-right">
                      {ad.clicks.toLocaleString()}
                    </td>

                    <td className="px-2 py-2 text-dark-text2 tabular-nums text-right font-medium">
                      ${ad.spend.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>

                    <td className="px-2 py-2 text-dark-text2 tabular-nums text-right">
                      ${ad.purchase_value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>

                    <td className={`px-2 py-2 tabular-nums text-right ${roasClass(ad.roas)}`}>
                      {ad.roas > 0 ? `${ad.roas.toFixed(2)}x` : "—"}
                    </td>

                    <td className={`px-2 py-2 tabular-nums text-right ${convRateClass(ad.conversion_rate)}`}>
                      {ad.conversion_rate > 0 ? `${ad.conversion_rate.toFixed(2)}%` : "0.00%"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>

            {filtered.length > 0 && (
              <tfoot>
                <tr className="border-t border-dark-border/50 bg-dark-bg3/30 text-[10px] font-bold text-dark-text2">
                  <td className="px-2 py-2 text-dark-text3 font-semibold">
                    {filtered.length} ad{filtered.length !== 1 ? "s" : ""}
                  </td>
                  <td colSpan={3} />
                  <td className="px-2 py-2 tabular-nums text-right">{totals.impressions.toLocaleString()}</td>
                  <td className="px-2 py-2 tabular-nums text-right">{totals.clicks.toLocaleString()}</td>
                  <td className="px-2 py-2 tabular-nums text-right">${totals.spend.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                  <td className="px-2 py-2 tabular-nums text-right">${totals.purchase_value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                  <td className={`px-2 py-2 tabular-nums text-right ${roasClass(totalRoas)}`}>
                    {totalRoas > 0 ? `${totalRoas.toFixed(2)}x` : "—"}
                  </td>
                  <td className={`px-2 py-2 tabular-nums text-right ${convRateClass(totalConvRate)}`}>
                    {totalConvRate > 0 ? `${totalConvRate.toFixed(2)}%` : "0.00%"}
                  </td>
                </tr>
              </tfoot>
            )}
          </table></ColorableTable>
        </div>
      </div>
    </div>
  )}</PageLoadingBoundary>;
}
