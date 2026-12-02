import test from "node:test";
import assert from "node:assert/strict";
import { adsTemplateHierarchy } from "./adsTemplateHierarchy.ts";

test("campaign drilldown scopes duplicate names by ID and gives every level its own saved-content identity", () => {
  const campaign = { _row_id: "existing-campaign-row", _source_id: "database", "Campaign ID": "c1", Campaign: "Duplicate", "_Ads Currency": "EUR" };
  const ad = (id, campaign_id, adset_id) => ({ id, campaign_id, adset_id, name: "Duplicate ad", adset_name: "Duplicate set",
    spend: 10, purchases: 1, purchase_value: 30, impressions: 100, clicks: 10, effective_status: "PAUSED" });
  const input = [ad("a1", "c1", "s1"), ad("a2", "c1", "s1"), ad("a3", "c1", "s2"), ad("a4", "c2", "s1")];
  input[0].post_engagement = { likes: 4, shares: 2 };
  const result = adsTemplateHierarchy(campaign, input);
  assert.equal(result.adSets.length, 2);
  assert.equal(result.ads.length, 3);
  assert.equal(result.adSets[0].Spend, "20");
  assert.equal(result.adSets[0].ROAS, "3");
  assert.equal(result.adSets[0].Status, "UNKNOWN");
  assert.equal(result.adSets[0].Reach, "");
  assert.equal(result.ads[0].Status, "PAUSED");
  assert.equal(result.ads[0].Likes, "4");
  assert.equal(result.ads[1].Likes, "");
  assert.equal(result.ads[0]["_Ads Currency"], "EUR");
  const keys = [campaign._row_id, ...result.adSets.map(row => row._row_id), ...result.ads.map(row => row._row_id)];
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(result.ads[0]._source_id, "database");
  assert.equal(adsTemplateHierarchy(campaign, input.toReversed()).ads.find(row => row["Ad ID"] === "a1")._row_id, result.ads[0]._row_id);
  assert.deepEqual(adsTemplateHierarchy(campaign, []).ads, []);
});
