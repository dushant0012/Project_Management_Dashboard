import type { AdsCampaignAd, AdsFallbackType } from "../../types/ads";

interface Props {
  topAds: AdsCampaignAd[];
  burnAds: AdsCampaignAd[];
  utmContentTagged: boolean;
  adsTotal: number;
  fallbackType: AdsFallbackType;
}

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

interface ListProps {
  ads: AdsCampaignAd[];
  variant: "top" | "burn";
  emptyHint: string;
  fallbackType: AdsFallbackType;
}

function AdList({ ads, variant, emptyHint, fallbackType }: ListProps) {
  const color = variant === "top" ? "#22c55e" : "#ef4444";
  const dotColor = variant === "top" ? "bg-blue-500" : "bg-red-500";

  // Scale bar widths against the max revenue in the list so the highest is 100%
  const maxRevenue = Math.max(...ads.map((a) => a.revenue), 1);

  if (ads.length === 0) {
    return (
      <div className="text-[11px] text-dark-text3 py-8 text-center">{emptyHint}</div>
    );
  }

  return (
    <div className="space-y-2.5">
      {ads.map((ad, i) => {
        const pct = Math.max((ad.revenue / maxRevenue) * 100, 6);
        const isLanding = fallbackType === "landing_page";
        const label = isLanding
          ? ad.ad_content                  // landing path: /collections/dresses
          : `Ad #${i + 1}: "${ad.ad_content}"`;
        return (
          <div key={`${variant}-${i}-${ad.ad_content}`} className="flex items-center gap-3">
            <div className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
            <span
              className="text-xs text-dark-text2 flex-1 truncate"
              title={ad.ad_content}
            >
              {label}
            </span>
            <div className="w-28 h-1.5 bg-dark-bg3 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{ width: `${pct}%`, background: color }}
              />
            </div>
            <span className="text-xs font-bold w-16 text-right text-dark-text">
              {fmtCurrency(ad.revenue)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function AdsCampaignAdsList({
  topAds, burnAds, utmContentTagged, adsTotal, fallbackType,
}: Props) {
  const isLandingFallback = fallbackType === "landing_page";

  // Headings switch when we're showing landing pages instead of utm_content ads.
  const topHeading  = isLandingFallback ? "Top Performing Landing Pages" : "Top Performing Ads";
  const burnHeading = isLandingFallback ? "Underperforming Landing Pages" : "Underperforming Ads";

  // No-data hints — different reasons need different copy
  const noTaggingHint = "Ad-level data needs utm_content tagging per ad (and no landing pages found either)";
  const emptyTop = fallbackType ? "No data for this campaign yet" : noTaggingHint;

  let emptyBurn: string;
  if (!fallbackType) {
    emptyBurn = noTaggingHint;
  } else if (adsTotal > 0 && adsTotal < 4) {
    const noun = isLandingFallback ? "landing page" : "ad";
    const plural = adsTotal === 1 ? noun : `${noun}s`;
    emptyBurn = `Only ${adsTotal} ${plural} in this campaign — nothing to flag as underperforming`;
  } else {
    emptyBurn = isLandingFallback
      ? "No low-revenue landing pages in this campaign"
      : "No low-revenue ads in this campaign";
  }

  return (
    <div className="grid grid-cols-2 gap-3 mb-4">
      <div className="card">
        <h3 className="text-sm font-semibold mb-3">
          {topHeading}
          {isLandingFallback && (
            <span className="text-dark-text3 text-[11px] font-normal ml-2">
              (utm_content not tagged — showing landing pages)
            </span>
          )}
        </h3>
        <AdList ads={topAds} variant="top" emptyHint={emptyTop} fallbackType={fallbackType} />
      </div>
      <div className="card">
        <h3 className="text-sm font-semibold mb-3">
          {burnHeading}{" "}
          <span className="text-dark-text3 text-[11px] font-normal">(Burn Only)</span>
        </h3>
        <AdList ads={burnAds} variant="burn" emptyHint={emptyBurn} fallbackType={fallbackType} />
      </div>
    </div>
  );
}
