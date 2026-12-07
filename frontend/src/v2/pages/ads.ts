/**
 * Ads — every Meta campaign in the date range and the ads inside it, with
 * what Meta flags on each (no purchases, weak ROAS, tired creative…).
 * Data: backend/v2/sources/ads.py. Template: Audit.
 */
import { childrenTab } from "../popup/tabs";
import type { AuditConfig } from "../templates/audit/types";
import type { TreeRow } from "../types";

const n = (r: TreeRow, k: string) => (typeof r.fields[k] === "number" ? (r.fields[k] as number) : 0);
const round = (v: number) => Math.round(v * 100) / 100;

export const ads: AuditConfig = {
  key: "ads",
  auditBoard: true,
  title: "Ads",
  description: "Every Meta campaign and the ads inside it: what it spent, what it sold, and what needs fixing.",
  nameLabel: "Campaign / ad",
  searchPlaceholder: "Search campaign, ad or ad set…",
  defaultDays: 7,
  // The flags come from Meta's own numbers in the source, so the page adds no rules of its own.
  checks: [],
  isIdle: (r) => n(r, "spend") === 0,
  idleLabel: "No spend",
  childNoun: ["ad", "ads"],
  deriveTotals: (s) => ({
    roas: s.spend ? round(s.revenue / s.spend) : null,
    cpa: s.purchases ? round(s.spend / s.purchases) : null,
    ctr: s.impressions ? round((s.clicks / s.impressions) * 100) : null,
    cpc: s.clicks ? round(s.spend / s.clicks) : null,
  }),
  stats: [
    { label: "Spend", key: "spend", type: "currency" },
    { label: "Revenue", key: "revenue", type: "currency", hint: "Purchase value Meta reports" },
    { label: "ROAS", key: "roas", type: "number", hint: "Revenue ÷ spend" },
    { label: "Purchases", key: "purchases", type: "number" },
    { label: "Cost / purchase", key: "cpa", type: "currency" },
    { label: "Click rate", key: "ctr", type: "percent", hint: "Clicks ÷ impressions" },
  ],
  hiddenColumns: ["cpc", "impressions", "clicks", "add_to_cart", "efficiency", "adset", "landing_page", "image"],
  initialSort: { id: "spend", desc: true },
  popup: {
    kindOf: (r) => (r.parent_id ? "Ad" : "Campaign"),
    highlight: ["spend", "revenue", "roas", "purchases"],
    badgeFields: ["status", "efficiency"],
    tabs: [childrenTab("Ads", ["spend", "revenue", "roas", "purchases", "ctr"])],
  },
};
