import { buildMetaHierarchy, type HierarchyRow } from "./meta/metaHierarchy.ts";

export type AdsRecord = Record<string, string>;

const fields: Record<string, string> = {
  Spend: "spend", Purchases: "purchases", "Purchase Value": "purchase_value", ROAS: "roas",
  CPA: "cpa", CTR: "ctr", CPC: "cpc", CPM: "cpm", Clicks: "clicks", Impressions: "impressions",
  Reach: "reach", Frequency: "frequency", Views: "video_views", Likes: "likes", Shares: "shares",
  "Add to Cart": "add_to_cart", "Content Views": "view_content",
};

export function adsTemplateHierarchy(campaign: AdsRecord, ads: Record<string, any>[]) {
  const campaignId = campaign["Campaign ID"];
  const scoped = ads.filter(ad => campaignId && String(ad.campaign_id) === campaignId);
  const hierarchy = buildMetaHierarchy([{ id: campaignId, name: campaign.Campaign }], scoped);
  const record = (node: HierarchyRow, level: "Ad set" | "Ad"): AdsRecord => ({
    _row_id: `${campaign._row_id}:${level === "Ad" ? "ad" : "adset"}:${node.id || node.key}`,
    ...(campaign._source_id ? { _source_id: campaign._source_id } : {}),
    "Campaign ID": campaignId, Campaign: campaign.Campaign,
    "Ad Set ID": level === "Ad set" ? String(node.id || node.key) : String(node.adset_id || node.adSetKey),
    "Ad Set": level === "Ad set" ? node.name : node.adset_name,
    ...(level === "Ad" ? { "Ad ID": String(node.id || node.key), "Ad / Creative": node.name,
      Image: node.image_url || node.thumbnail_url || "", "Video URL": node.video_url || "",
      "Preview Source": node.thumbnail_source || "",
      "Audience Details": JSON.stringify(node.demographics || {}),
      "Landing Page": node.landing_page_url || "", "Placement / Position": (node.placements || []).map((p: any) => `${p.channel} / ${p.position}`).join(", ") } : {}),
    Level: level, Name: node.name, Status: node.effective_status || "UNKNOWN",
    "Account ID": campaign["Account ID"] || "", "_Ads Currency": campaign["_Ads Currency"] || "",
    "_Ads Timezone": campaign["_Ads Timezone"] || "", "_Ads Account Name": campaign["_Ads Account Name"] || "",
    ...Object.fromEntries(Object.entries(fields).map(([label, field]) => [label,
      node[field] == null || (["likes", "shares"].includes(field) && (!node.post_engagement || node.post_engagement.permission_denied)) ? "" : String(node[field])])),
    "Ads Count": String(node.adCount),
  });
  return { adSets: hierarchy.adSets.map(node => record(node, "Ad set")), ads: hierarchy.ads.map(node => record(node, "Ad")) };
}
