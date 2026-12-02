import test from "node:test";
import assert from "node:assert/strict";
import { canAssignAdsTask } from "./adsTaskPermissions.ts";

test("Ads assignment requires both server create and assign capabilities", () => {
  for (const capabilities of [undefined, null, {}, { create: true }, { assign: true }, { create: true, assign: false }]) {
    assert.equal(canAssignAdsTask(capabilities), false);
  }
  assert.equal(canAssignAdsTask({ create: true, assign: true }), true);
});
