import test from "node:test";
import assert from "node:assert/strict";
import { placementLabel, splitPlacements } from "./metaPlacements.ts";

test("placementLabel strips a repeated channel prefix", () => {
  assert.equal(placementLabel("facebook", "facebook_reels"), "Facebook · Reels");
  assert.equal(placementLabel("instagram", "instagram_stories"), "Instagram · Stories");
});

test("placementLabel keeps positions without the prefix", () => {
  assert.equal(placementLabel("facebook", "feed"), "Facebook · Feed");
  assert.equal(placementLabel("audience_network", "rewarded_video"), "Audience Network · Rewarded Video");
});

test("splitPlacements separates spending rows and keeps order", () => {
  const { active, idle } = splitPlacements([{ spend: 162 }, { spend: 0 }, { spend: 15 }, { spend: 0 }]);
  assert.deepEqual(active.map(p => p.spend), [162, 15]);
  assert.equal(idle.length, 2);
});

test("splitPlacements with all zero spend", () => {
  const { active, idle } = splitPlacements([{ spend: 0 }, {}]);
  assert.deepEqual(active, []);
  assert.equal(idle.length, 2);
});
