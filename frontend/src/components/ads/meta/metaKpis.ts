const DAY_MS = 86_400_000;
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function previousPeriod(start: string, end: string): { start: string; end: string } {
  const days = Math.round((toMs(end) - toMs(start)) / DAY_MS) + 1;
  const prevEnd = toMs(start) - DAY_MS;
  return { start: toIso(prevEnd - (days - 1) * DAY_MS), end: toIso(prevEnd) };
}

export function percentChange(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current == null || previous == null || !Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export function formatMoney(value: number | null | undefined, cents = true, currency: string | null = "USD"): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const digits = cents ? 2 : 0;
  return value.toLocaleString("en-US", {
    ...(currency && /^[a-z]{3}$/i.test(currency) ? { style: "currency", currency } : {}),
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
}

type Overview = {
  total_spend?: number | null; total_purchase_value?: number | null; total_purchases?: number | null;
  total_clicks?: number | null; total_impressions?: number | null; total_reach?: number | null;
  campaigns?: { spend?: number | null; purchases?: number | null }[];
};

export function overviewKpis(overview?: Overview | null): Record<string, number | null> {
  const finite = (value: number | null | undefined) => value != null && Number.isFinite(value) ? value : null;
  const spend = finite(overview?.total_spend), purchases = finite(overview?.total_purchases);
  const revenue = finite(overview?.total_purchase_value), clicks = finite(overview?.total_clicks);
  const impressions = finite(overview?.total_impressions);
  const ratio = (value: number | null, base: number | null) => value != null && base != null && base > 0 ? value / base : null;
  const cpm = ratio(spend, impressions), ctr = ratio(clicks, impressions);
  const campaigns = overview?.campaigns;
  return {
    spend, revenue, purchases, roas: ratio(revenue, spend), cpa: ratio(spend, purchases), cpc: ratio(spend, clicks),
    cpm: cpm == null ? null : cpm * 1000, ctr: ctr == null ? null : ctr * 100,
    reach: finite(overview?.total_reach),
    wastedPct: campaigns?.length && campaigns.every(c => finite(c.spend) != null && finite(c.purchases) != null)
      ? campaigns.filter(c => c.spend! > 0 && c.purchases === 0).length / campaigns.length * 100 : null,
  };
}

export function campaignMatches(campaign: { name?: string; spend?: number; effective_status?: string }, query: string, status: "all" | "active" | "paused"): boolean {
  if (!(Number(campaign.spend) > 0) || !(campaign.name || "").toLowerCase().includes(query.trim().toLowerCase())) return false;
  const current = String(campaign.effective_status || "").toUpperCase();
  return status === "all" || (status === "active" ? current === "ACTIVE" || current === "IN_PROCESS" : ["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"].includes(current));
}

export function comparisonLabel(days: number): string {
  return days === 1 ? "vs previous day" : `vs previous ${days} days`;
}
