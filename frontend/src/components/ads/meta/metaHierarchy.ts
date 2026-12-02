import { overviewKpis } from "./metaKpis.ts";
import { aggregatePlacements } from "./metaPlacements.ts";

export type HierarchyRow = Record<string, any> & {
  key: string;
  campaignKey: string;
  adSetKey?: string;
  adCount: number;
  adSetCount?: number;
};

const idOf = (value: unknown) => value == null ? "" : String(value).trim();
const numeric = (value: unknown): number | null => {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

function ratios(row: Record<string, any>) {
  const values = overviewKpis({
    total_spend: numeric(row.spend), total_purchases: numeric(row.purchases),
    total_purchase_value: numeric(row.purchase_value), total_clicks: numeric(row.clicks),
    total_impressions: numeric(row.impressions),
  });
  return { roas: values.roas, cpa: values.cpa, cpc: values.cpc, cpm: values.cpm, ctr: values.ctr };
}

function childDetails(ads: HierarchyRow[]) {
  const thumbnail = ads.find(ad => ad.thumbnail_url);
  const landings = new Map<string, number>();
  for (const ad of ads) if (ad.landing_page_url) landings.set(ad.landing_page_url, (landings.get(ad.landing_page_url) || 0) + 1);
  return {
    adCount: ads.length, _adCount: ads.length,
    _engagementUnavailable: ads.some(ad => ad._engagementUnavailable),
    _thumb: thumbnail?.thumbnail_url || "", _thumbSource: thumbnail?.thumbnail_source,
    landing_page_url: [...landings].sort((a, b) => b[1] - a[1])[0]?.[0] || "",
    placements: aggregatePlacements(ads),
  };
}

export function buildMetaHierarchy(campaignRows: Record<string, any>[], adRows: Record<string, any>[]): {
  campaigns: HierarchyRow[]; adSets: HierarchyRow[]; ads: HierarchyRow[];
} {
  const campaignById = new Map<string, HierarchyRow>();
  const campaigns: HierarchyRow[] = campaignRows.map((campaign, index) => {
    const id = idOf(campaign.id);
    const key = id ? `campaign:${id}` : `campaign:missing:${index}`;
    const row = { ...campaign, ...ratios(campaign), key, campaignKey: key, adCount: 0, adSetCount: 0 };
    if (id) campaignById.set(id, row);
    return row;
  });
  const sets = new Map<string, HierarchyRow>();
  const adsByCampaign = new Map<string, HierarchyRow[]>();
  const adsBySet = new Map<string, HierarchyRow[]>();
  const ads: HierarchyRow[] = adRows.map((ad, index) => {
    const adId = idOf(ad.id);
    const key = adId ? `ad:${adId}` : `ad:missing:${index}`;
    const campaignId = idOf(ad.campaign_id);
    const campaign = campaignId ? campaignById.get(campaignId) : undefined;
    // Missing IDs cannot be associated by name: duplicate names are valid in Meta.
    const campaignKey = campaign?.key || (campaignId ? `campaign:${campaignId}` : `campaign:missing:${key}`);
    const adSetId = idOf(ad.adset_id);
    const adSetKey = `${campaignKey}/adset:${adSetId || `missing:${key}`}`;
    const row = {
      ...ad, ...ratios(ad), key, campaignKey, adSetKey, adCount: 1,
      campaign_name: campaign?.name || ad.campaign_name || "Unknown campaign",
      adset_name: ad.adset_name || "Unknown ad set",
      likes: numeric(ad.likes ?? ad.post_engagement?.likes ?? 0),
      shares: numeric(ad.shares ?? ad.post_engagement?.shares ?? 0),
    };
    if (!sets.has(adSetKey)) sets.set(adSetKey, {
      id: adSetId, name: row.adset_name, key: adSetKey, campaignKey, adSetKey,
      campaign_id: campaignId, campaign_name: row.campaign_name, adCount: 0,
      // Ad delivery is not the ad set's delivery status.
      effective_status: "UNKNOWN", reach: null, frequency: null,
    });
    const campaignAds = adsByCampaign.get(campaignKey) || [];
    campaignAds.push(row); adsByCampaign.set(campaignKey, campaignAds);
    const setAds = adsBySet.get(adSetKey) || [];
    setAds.push(row); adsBySet.set(adSetKey, setAds);
    return row;
  });
  const additive = ["spend", "impressions", "clicks", "purchases", "purchase_value", "video_views", "likes", "shares"];
  const adSets = [...sets.values()].map(adSet => {
    const children = adsBySet.get(adSet.key)!;
    const totals: Record<string, number | null> = {};
    for (const field of additive) {
      const values = children.map(ad => numeric(ad[field]));
      totals[field] = values.some(value => value == null) ? null : values.reduce<number>((sum, value) => sum + value!, 0);
    }
    return { ...adSet, ...totals, ...ratios(totals), ...childDetails(children) };
  });
  for (const campaign of campaigns) {
    const children = adsByCampaign.get(campaign.key) || [];
    Object.assign(campaign, childDetails(children), { adSetCount: new Set(children.map(ad => ad.adSetKey)).size });
    for (const field of ["likes", "shares", "video_views"]) {
      if (campaign[field] == null && children.length) {
        const values = children.map(ad => numeric(ad[field]));
        campaign[field] = values.some(value => value == null) ? null : values.reduce<number>((sum, value) => sum + value!, 0);
      }
    }
  }
  return { campaigns, adSets, ads };
}
