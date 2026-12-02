export type CampaignSignal = { text: string; tone: "good" | "warn" | "bad"; tooltip: string };

type CampaignInput = { spend?: number; purchases?: number; purchase_value?: number; ctr?: number | string; frequency?: number | string };

const MAX_SIGNALS = 2;

// Candidates are listed in priority order: warnings first, then positives.
export function campaignSignals(c: CampaignInput, currency: string | null = "USD"): CampaignSignal[] {
  const spend = c.spend ?? 0;
  const purchases = c.purchases ?? 0;
  const purchaseValue = c.purchase_value ?? 0;
  const roas = spend > 0 && purchaseValue > 0 ? purchaseValue / spend : null;
  const cpa = spend > 0 && purchases > 0 ? spend / purchases : null;
  const ctr = parseFloat(String(c.ctr ?? "0"));
  const freq = parseFloat(String(c.frequency ?? "0"));

  const candidates: (CampaignSignal & { on: boolean })[] = [
    { on: spend > 0 && purchases === 0, text: "No sales", tone: "bad", tooltip: "Spent money but recorded no purchases" },
    { on: roas !== null && roas < 1.5, text: "Low ROAS", tone: "bad", tooltip: "ROAS is below target of 1.5x" },
    { on: currency === "USD" && cpa !== null && cpa >= 33, text: "High CPA", tone: "warn", tooltip: "Cost-per-acquisition above $33" },
    { on: freq >= 3.5, text: "Fatigue Risk", tone: "warn", tooltip: "Audience seeing ads too frequently" },
    { on: ctr > 0 && ctr < 0.5, text: "Low CTR", tone: "warn", tooltip: "CTR is below 0.5%" },
    { on: roas !== null && roas >= 10, text: "Top ROAS", tone: "good", tooltip: "High performance ROAS exceeding 10x" },
    { on: roas !== null && roas >= 6 && roas < 10, text: "High ROAS", tone: "good", tooltip: "Solid performance ROAS exceeding 6x" },
    { on: ctr >= 8, text: "Super CTR", tone: "good", tooltip: "Outstanding CTR indicating high relevance" },
    { on: ctr >= 4 && ctr < 8, text: "Strong CTR", tone: "good", tooltip: "Healthy engagement and audience match" },
    { on: currency === "USD" && cpa !== null && cpa < 18, text: "Low CPA", tone: "good", tooltip: "Efficient acquisition cost below $18" },
  ];
  return candidates.filter(s => s.on).slice(0, MAX_SIGNALS).map(({ on: _on, ...signal }) => signal);
}
