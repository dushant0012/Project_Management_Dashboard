import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import PageSkeleton from "../ui/PageSkeleton";
import { SkBlock, SkChart, SkKpiTile } from "../ui/SkeletonPrimitives";
﻿import { useEffect, useMemo, useRef, useState } from "react";
import { Filter, ChevronDown } from "lucide-react";
import { useGetAdsCampaignsQuery, useGetAdsCampaignBreakdownQuery } from "../../store/adsApi";
import type { AdsCampaignsList, AdsCampaignBreakdownData } from "../../types/ads";
import AdsCampaignKpis from "./AdsCampaignKpis";
import AdsCampaignAdsList from "./AdsCampaignAdsList";
import AdsCampaignProducts from "./AdsCampaignProducts";
import AdsRevenuePlatformPanel from "./AdsRevenuePlatformPanel";

interface Props {
  start: string;
  end: string;
}

export default function AdsCampaignBreakdown({ start, end }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  // ── RTK Query: campaign list ──────────────────────────────────────────
  // Cache in Redux store — switching date presets and back is instant.
  const {
    currentData: list,   // currentData: no stale data from previous date range
    isFetching:  fetchingList,
    isError:     listError,
  } = useGetAdsCampaignsQuery({ start, end });
  const loadingList = !list && fetchingList;

  // ── RTK Query: single campaign breakdown ──────────────────────────────
  const {
    currentData: data,   // currentData: no stale data when switching campaigns or dates
    isFetching:  fetchingData,
    isError:     dataError,
  } = useGetAdsCampaignBreakdownQuery(
    { name: selected!, start, end },
    { skip: !selected }
  );
  const loadingData = !data && fetchingData;

  const error = listError
    ? "Failed to load campaigns"
    : dataError
    ? "Failed to load campaign data"
    : null;

  // Auto-select first campaign when list loads or date changes
  useEffect(() => {
    if (!list) return;
    const first = list.campaigns[0]?.name ?? null;
    setSelected(curr =>
      curr && list.campaigns.some(c => c.name === curr) ? curr : first
    );
  }, [list]);

  // Close the inline picker on outside click
  useEffect(() => {
    if (!pickerOpen) return;
    function onClick(e: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [pickerOpen]);

  const selectedSummary = useMemo(
    () => list?.campaigns.find((c) => c.name === selected),
    [list, selected],
  );

  return (
    <div className="card mb-4">
      {/* Header — matches mockup: "Campaign Breakdown - 'campaign name'" + Filters */}
      <div className="flex items-start justify-between flex-wrap gap-3 mb-4">
        <div>
          <h2 className="text-base font-bold uppercase tracking-wider text-dark-text">
            Ads Department
          </h2>
          <div className="text-sm text-dark-text2 mt-1 flex items-center gap-1">
            <span>Campaign Breakdown —</span>
            {selected ? (
              <div className="relative" ref={pickerRef}>
                <button
                  onClick={() => setPickerOpen((o) => !o)}
                  disabled={(list?.campaigns.length ?? 0) <= 1}
                  className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 disabled:hover:text-indigo-400 disabled:cursor-default outline-none"
                  title={
                    (list?.campaigns.length ?? 0) > 1
                      ? "Click to switch campaign"
                      : undefined
                  }
                >
                  <span>"{selected}"</span>
                  {(list?.campaigns.length ?? 0) > 1 && <ChevronDown size={12} />}
                </button>
                {pickerOpen && (list?.campaigns.length ?? 0) > 1 && (
                  <div className="absolute z-10 left-0 mt-1 min-w-[220px] max-h-[260px] overflow-y-auto bg-dark-bg2 border border-dark-border rounded-lg shadow-lg py-1">
                    {(list?.campaigns ?? []).map((c) => (
                      <button
                        key={c.name}
                        onClick={() => {
                          setSelected(c.name);
                          setPickerOpen(false);
                        }}
                        className={`w-full text-left px-3 py-1.5 text-xs hover:bg-dark-bg3 truncate ${
                          c.name === selected
                            ? "text-indigo-400 font-semibold"
                            : "text-dark-text2"
                        }`}
                      >
                        {c.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <span className="text-dark-text3">(no campaign selected)</span>
            )}
          </div>
        </div>

        <button
          disabled
          className="text-xs flex items-center gap-1 px-3 py-1.5 rounded-lg bg-dark-bg2 border border-dark-border text-dark-text3 opacity-60 cursor-not-allowed"
          title="Filters — coming soon"
        >
          <Filter size={11} /> Filters
        </button>
      </div>

      {/* States: empty list, loading, error, data */}
      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/5 text-red-300 text-xs px-3 py-2 mb-3">
          {error}
        </div>
      )}

      {<PageLoadingBoundary compact loading={!!(loadingList)} skeleton={<CampaignBreakdownSkeleton />}>{loadingList ? null : list && list.campaigns.length === 0 ? (
        <div className="text-[11px] text-dark-text3 py-10 text-center">
          No paid campaigns detected for this date range.
          <div className="mt-1 text-[10px] text-dark-text3/70">
            Campaign Breakdown relies on <code>utm_campaign</code> tagging in your paid ad URLs.
          </div>
        </div>
      ) : loadingData || !data ? (
        <CampaignBreakdownSkeleton />
      ) : (
        <>
          {/* Light selected-campaign breadcrumb stats */}
          {selectedSummary && (
            <div className="flex items-center gap-4 text-[11px] text-dark-text3 mb-3">
              <span>
                Sessions:{" "}
                <span className="text-dark-text2 font-bold">
                  {selectedSummary.sessions.toLocaleString("en-US")}
                </span>
              </span>
              <span>
                Orders:{" "}
                <span className="text-dark-text2 font-bold">
                  {selectedSummary.transactions.toLocaleString("en-US")}
                </span>
              </span>
              {!data.data_sources.utm_content_tagged && data.ads_fallback_type === "landing_page" && (
                <span className="px-1.5 py-0.5 rounded border bg-amber-500/10 text-amber-300 border-amber-500/30">
                  utm_content missing — using landing pages
                </span>
              )}
              {!data.data_sources.utm_content_tagged && !data.ads_fallback_type && (
                <span className="px-1.5 py-0.5 rounded border bg-amber-500/10 text-amber-300 border-amber-500/30">
                  No ad-level data
                </span>
              )}
            </div>
          )}

          <AdsCampaignKpis kpis={data.kpis} />

          {/* Revenue by platform — filtered to THIS campaign only, total = campaign revenue */}
          {data.channel_revenue && data.channel_revenue.length > 0 && (
            <div className="mb-4">
              <AdsRevenuePlatformPanel
                channels={data.channel_revenue}
                compact
                title="Campaign Revenue by Platform"
              />
            </div>
          )}

          <AdsCampaignAdsList
            topAds={data.top_ads}
            burnAds={data.burn_ads}
            utmContentTagged={data.data_sources.utm_content_tagged}
            adsTotal={data.ads_total}
            fallbackType={data.ads_fallback_type}
          />
          <AdsCampaignProducts products={data.products} />
        </>
      )}</PageLoadingBoundary>}
    </div>
  );
}

function CampaignBreakdownSkeleton() {
  return (
    <PageSkeleton name="campaign breakdown" className="!min-h-0">
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3">{[0, 1, 2].map(index => <SkKpiTile key={index} height={104} />)}</div>
        <SkChart height={160} type="bar" />
        <div className="grid grid-cols-2 gap-3">{[0, 1].map(panel => <div key={panel} className="space-y-4 rounded-md border border-dark-border p-3"><SkBlock width="70%" height={15} />{[0, 1, 2].map(row => <div key={row} className="flex gap-3"><SkBlock width="60%" height={10} /><SkBlock width="30%" height={10} /></div>)}</div>)}</div>
        <div className="grid grid-cols-3 gap-3">{[0, 1, 2].map(index => <div key={index} className="flex flex-col items-center gap-2 rounded-md bg-dark-bg3 p-3"><SkBlock width={80} height={80} /><SkBlock width="75%" height={12} /></div>)}</div>
      </div>
    </PageSkeleton>
  );
}
