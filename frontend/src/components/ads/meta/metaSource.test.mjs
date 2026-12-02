import test from "node:test";
import assert from "node:assert/strict";
import { channelName, metaSourceParts } from "./metaSource.ts";

test("channelName title-cases raw platform keys", () => {
  assert.equal(channelName("facebook"), "Facebook");
  assert.equal(channelName("audience_network"), "Audience Network");
  assert.equal(channelName(""), "Unknown");
});

const account = { id: "123", name: "The Dress Outlet", currency: "USD", timezone: "UTC", api_version: "v21.0" };

test("metaSourceParts names platform, account, currency, reporting timezone and fetch time", () => {
  const parts = metaSourceParts({ account, platforms: ["facebook", "instagram"], fetchedAt: Date.UTC(2026, 10, 16, 15, 42) });
  assert.deepEqual(parts.slice(0, 6), ["Meta Ads", "Account: The Dress Outlet (123)", "Currency: USD", "Reporting timezone: UTC", "Facebook + Instagram", "Meta-reported purchases & revenue"]);
  assert.match(parts[6], /^Last fetched /);
  assert.equal(parts[7], "Reports may be cached up to 5 min");
});

test("metaSourceParts falls back to the id when the account has no name", () => {
  assert.equal(metaSourceParts({ account: { ...account, name: null } })[1], "Account: 123");
});

test("metaSourceParts omits missing pieces", () => {
  assert.deepEqual(metaSourceParts({}), ["Meta Ads", "Meta-reported purchases & revenue", "Reports may be cached up to 5 min"]);
});
