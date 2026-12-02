import test from "node:test";
import assert from "node:assert/strict";
import { buildMetaHierarchy } from "./metaHierarchy.ts";

const ad = (id, campaign_id, adset_id, extra = {}) => ({
  id, campaign_id, adset_id, campaign_name: "Same campaign", adset_name: "Same ad set",
  name: id, effective_status: "ACTIVE", spend: 10, purchases: 1, purchase_value: 30,
  impressions: 100, clicks: 10, video_views: 0, ...extra,
});

test("hierarchy uses IDs and scopes ad sets to their campaign without merging duplicate names", () => {
  const result = buildMetaHierarchy([
    { id: "c1", name: "Same campaign", spend: 99, purchases: 3, purchase_value: 297, effective_status: "PAUSED" },
    { id: "c2", name: "Same campaign", spend: 10, purchases: 1, purchase_value: 30 },
  ], [ad("a1", "c1", "s1"), ad("a2", "c2", "s1")]);
  assert.equal(result.campaigns.length, 2);
  assert.equal(result.adSets.length, 2);
  assert.notEqual(result.campaigns[0].key, result.campaigns[1].key);
  assert.notEqual(result.adSets[0].key, result.adSets[1].key);
  assert.equal(result.ads[0].campaignKey, result.campaigns[0].key);
  assert.equal(result.ads[1].campaignKey, result.campaigns[1].key);
  assert.equal(result.campaigns[0].spend, 99);
  assert.equal(result.campaigns[0].effective_status, "PAUSED");
  assert.equal(result.ads[0].effective_status, "ACTIVE");
  assert.equal(result.adSets[0].effective_status, "UNKNOWN");
  assert.equal(result.campaigns[0].adCount, 1);
  assert.equal(result.campaigns[0].adSetCount, 1);
});

test("ad set ratios use combined totals and do not sum reach or average child ratios", () => {
  const result = buildMetaHierarchy([], [
    ad("a1", "c1", "s1", { spend: 10, purchases: 1, purchase_value: 30, impressions: 100, clicks: 20, reach: 90, roas: 500, ctr: 500 }),
    ad("a2", "c1", "s1", { spend: 90, purchases: 3, purchase_value: 170, impressions: 900, clicks: 30, reach: 800, roas: 500, ctr: 500 }),
  ]);
  const row = result.adSets[0];
  assert.equal(row.spend, 100);
  assert.equal(row.purchases, 4);
  assert.equal(row.cpa, 25);
  assert.equal(row.roas, 2);
  assert.equal(row.ctr, 5);
  assert.equal(row.cpc, 2);
  assert.equal(row.cpm, 100);
  assert.equal(row.reach, null);
  assert.equal(row.frequency, null);
  assert.equal(row.adCount, 2);
  assert.equal(result.ads[0].roas, 3);
});

test("missing denominators and partial metrics stay unavailable instead of becoming zero", () => {
  const result = buildMetaHierarchy([], [ad("a1", "c1", "s1", {
    spend: 0, purchases: 0, purchase_value: 0, impressions: 0, clicks: 0,
  })]);
  for (const field of ["cpa", "cpc", "cpm", "ctr", "roas"]) assert.equal(result.adSets[0][field], null);
  const partial = buildMetaHierarchy([], [ad("a1", "c1", "s1"), ad("a2", "c1", "s1", { spend: null })]);
  assert.equal(partial.adSets[0].spend, null);
  assert.equal(partial.adSets[0].cpa, null);
  assert.equal(partial.adSets[0].roas, null);
});

test("campaign and ad set engagement stays unavailable while any child detail is unavailable", () => {
  for (const unavailable of [true, false]) {
    const result = buildMetaHierarchy([{ id: "c1", name: "Campaign" }], [
      ad("a1", "c1", "s1", { _engagementUnavailable: unavailable }),
      ad("a2", "c1", "s1", { _engagementUnavailable: false }),
    ]);
    assert.equal(result.campaigns[0]._engagementUnavailable, unavailable);
    assert.equal(result.adSets[0]._engagementUnavailable, unavailable);
  }
});

test("missing IDs never attach orphan ads to a campaign by name", () => {
  const campaigns = [{ name: "Same campaign" }, { id: "c1", name: "Same campaign" }];
  const result = buildMetaHierarchy(campaigns, [ad("a1", "", ""), ad("a2", "", ""), ad("a3", "other", "s1")]);
  assert.equal(result.campaigns[0].adCount, 0);
  assert.equal(result.campaigns[1].adCount, 0);
  assert.equal(result.ads.length, 3);
  assert.equal(new Set(result.ads.map(row => row.campaignKey)).size, 3);
  assert.equal(new Set(result.adSets.map(row => row.key)).size, 3);
  assert.equal(result.ads[2].id, "a3");
  assert.equal(result.ads[2].campaign_name, "Same campaign");
});
