import test from "node:test";
import assert from "node:assert/strict";
import { previousPeriod, percentChange, formatMoney, comparisonLabel, overviewKpis, campaignMatches } from "./metaKpis.ts";

test("previousPeriod returns an equal-length range ending the day before start", () => {
  assert.deepEqual(previousPeriod("2026-10-06", "2026-11-04"), { start: "2026-09-06", end: "2026-10-05" });
});

test("previousPeriod single day", () => {
  assert.deepEqual(previousPeriod("2026-11-16", "2026-11-16"), { start: "2026-11-15", end: "2026-11-15" });
});

test("previousPeriod crosses month and year boundaries", () => {
  assert.deepEqual(previousPeriod("2026-01-01", "2026-01-07"), { start: "2025-12-25", end: "2025-12-31" });
});

test("percentChange computes relative change", () => {
  assert.equal(percentChange(100, 80), 25);
  assert.equal(percentChange(80, 80), 0);
});

test("percentChange returns null when previous is 0", () => {
  assert.equal(percentChange(5, 0), null);
  assert.equal(percentChange(NaN, 5), null);
  assert.equal(percentChange(null, 5), null);
  assert.equal(percentChange(5, undefined), null);
});

test("formatMoney", () => {
  assert.equal(formatMoney(6152.8, false), "$6,153");
  assert.equal(formatMoney(22.874), "$22.87");
  assert.equal(formatMoney(22.874, true, "EUR"), "€22.87");
  assert.equal(formatMoney(22.874, true, null), "22.87");
  assert.equal(formatMoney(22.874, true, "invalid"), "22.87");
  for (const value of [null, undefined, NaN, Infinity]) assert.equal(formatMoney(value), "—");
});

test("overview costs and comparisons remain unavailable without a denominator", () => {
  const current = overviewKpis({ total_spend: 100, total_purchases: 0, total_purchase_value: 0, total_clicks: 0, total_impressions: 0 });
  assert.equal(current.cpa, null);
  assert.equal(current.cpc, null);
  assert.equal(current.cpm, null);
  assert.equal(current.ctr, null);
  assert.equal(current.roas, 0);
  assert.equal(percentChange(current.cpa, 20), null);
  assert.equal(formatMoney(current.cpa), "—");
});

test("overview derives weighted metrics and preserves missing values", () => {
  const result = overviewKpis({ total_spend: 100, total_purchases: 4, total_purchase_value: 400, total_clicks: 20, total_impressions: 1000, campaigns: [{ spend: 50, purchases: 0 }, { spend: 50, purchases: 4 }] });
  assert.equal(result.cpa, 25);
  assert.equal(result.cpc, 5);
  assert.equal(result.cpm, 100);
  assert.equal(result.ctr, 2);
  assert.equal(result.roas, 4);
  assert.equal(result.wastedPct, 50);
  assert.equal(result.reach, null);
  assert.equal(overviewKpis().spend, null);
  assert.equal(overviewKpis({ total_spend: NaN }).spend, null);
  assert.equal(overviewKpis({ campaigns: [{ spend: 5 }] }).wastedPct, null);
});

test("campaign search combines status with the existing spend scope", () => {
  const campaign = { name: "DPA Retargeting", spend: 10, effective_status: "ACTIVE" };
  assert.equal(campaignMatches(campaign, "  RETARGET ", "active"), true);
  assert.equal(campaignMatches(campaign, "prospecting", "all"), false);
  assert.equal(campaignMatches(campaign, "", "paused"), false);
  assert.equal(campaignMatches({ ...campaign, spend: 0 }, "", "all"), false);
  assert.equal(campaignMatches({ ...campaign, effective_status: "ADSET_PAUSED" }, "dpa", "paused"), true);
  assert.equal(campaignMatches({ ...campaign, effective_status: "IN_PROCESS" }, "", "active"), true);
});

test("comparisonLabel", () => {
  assert.equal(comparisonLabel(1), "vs previous day");
  assert.equal(comparisonLabel(30), "vs previous 30 days");
});
