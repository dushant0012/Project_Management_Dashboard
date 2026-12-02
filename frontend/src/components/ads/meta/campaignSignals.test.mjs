import test from "node:test";
import assert from "node:assert/strict";
import { campaignSignals } from "./campaignSignals.ts";
import { roasBand } from "./metaTablePresentation.ts";

const texts = (c) => campaignSignals(c).map(s => s.text);

test("ROAS presentation keeps the existing bands and treats missing or invalid values as unreported", () => {
  for (const value of [null, undefined, NaN, Infinity]) assert.equal(roasBand(value), null);
  for (const value of [-1, 0, 1.49]) assert.equal(roasBand(value), "low");
  for (const value of [1.5, 2.99]) assert.equal(roasBand(value), "moderate");
  for (const value of [3, 30]) assert.equal(roasBand(value), "strong");
});

test("no sales comes first", () => {
  assert.deepEqual(texts({ spend: 120, purchases: 0, ctr: 5 }), ["No sales", "Strong CTR"]);
});

test("caps at 2 signals", () => {
  assert.deepEqual(texts({ spend: 100, purchases: 10, purchase_value: 1200, ctr: 9 }), ["Top ROAS", "Super CTR"]);
});

test("warnings outrank positives", () => {
  assert.deepEqual(texts({ spend: 100, purchases: 1, purchase_value: 120, ctr: 5, frequency: 4 }), ["Low ROAS", "High CPA"]);
});

test("nothing notable gives no signals", () => {
  assert.deepEqual(texts({ spend: 0 }), []);
});

test("signals carry tone and tooltip", () => {
  const [s] = campaignSignals({ spend: 120, purchases: 0 });
  assert.equal(s.tone, "bad");
  assert.ok(s.tooltip.length > 0);
});

test("USD CPA thresholds are not applied to other or unknown currencies", () => {
  for (const currency of ["EUR", null]) {
    for (const spend of [10, 100]) {
      assert.equal(campaignSignals({ spend, purchases: 1, purchase_value: spend * 2 }, currency).some(signal => signal.text.includes("CPA")), false);
    }
  }
  assert.equal(campaignSignals({ spend: 100, purchases: 1, purchase_value: 200 }, "USD")[0].text, "High CPA");
});
