import type { ColumnColors } from "../../../lib/columnColors";

export const META_RECORD_COLUMNS = { delivery: true, ad_spend: true, purchase_value: true, ad_purchases: true, ad_roas: true, cpa: true, ctr: true };

export function roasBand(roas: number | null | undefined): "strong" | "moderate" | "low" | null {
  if (roas == null || !Number.isFinite(roas)) return null;
  return roas >= 3 ? "strong" : roas >= 1.5 ? "moderate" : "low";
}

// Remove the previous automatic fills without clearing custom column or value colors.
export const META_LEGACY_TABLE_COLORS: Record<string, ColumnColors> = {
  Campaign: { pillColor: "#ede9fe", textColor: "#5b21b6" },
  "Ad set": { pillColor: "#dbeafe", textColor: "#1e40af" },
  Ad: { pillColor: "#ccfbf1", textColor: "#115e59" },
  Spend: { pillColor: "#eef2ff", textColor: "#3730a3" },
  "Meta purchase value": { pillColor: "#dcfce7", textColor: "#166534" },
  Purchases: { pillColor: "#ccfbf1", textColor: "#115e59" },
  CPA: { pillColor: "#fff1f2", textColor: "#9f1239" },
  CTR: { pillColor: "#e0f2fe", textColor: "#075985" },
  CPC: { pillColor: "#fff7ed", textColor: "#9a3412" },
  Impressions: { pillColor: "#f5f3ff", textColor: "#5b21b6" },
};
