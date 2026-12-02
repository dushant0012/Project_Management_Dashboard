import assert from "node:assert/strict";
import test from "node:test";
import { PRODUCT_HEADER_DESCRIPTIONS, syncHeaderDescription } from "./headerDescriptions.ts";

test("stock and availability tooltips identify their store and explain different checks", () => {
  assert.match(syncHeaderDescription("TDO", "inventory"), /reference/);
  for (const store of ["WDO", "KOS", "IM", "Faire", "Faire IM"]) {
    assert.ok(syncHeaderDescription(store, "inventory").includes(store));
    assert.match(syncHeaderDescription(store, "inventory"), /differences from TDO/);
    assert.ok(syncHeaderDescription(store, "availability").includes(store));
    assert.match(syncHeaderDescription(store, "availability"), /listing is active or published/);
  }
});

test("price tooltips distinguish retail, wholesale comparison and Faire markup", () => {
  assert.match(syncHeaderDescription("TDO", "price"), /Retail price/);
  for (const store of ["WDO", "KOS", "IM"]) {
    assert.match(syncHeaderDescription(store, "price"), /other wholesale stores/);
    assert.doesNotMatch(syncHeaderDescription(store, "price"), /TDO|15%/);
  }
  for (const store of ["Faire", "Faire IM"]) {
    assert.ok(syncHeaderDescription(store, "price").includes(store));
    assert.match(syncHeaderDescription(store, "price"), /WDO's price plus 15%/);
  }
  assert.match(PRODUCT_HEADER_DESCRIPTIONS.wholesaleDiff, /WDO, KOS, and IM/);
  assert.match(PRODUCT_HEADER_DESCRIPTIONS.daysOfInventory, /retail sales during the selected period/);
});

test("Price and Google Custom Labels have explanations for their additional headers", () => {
  for (const key of ["cost", "wholesale", "retailMultiplier", "wholesaleMultiplier", "approval", "labelStatus", "gmcErrors", "gmcDescription", "connectionRow"]) {
    assert.ok(PRODUCT_HEADER_DESCRIPTIONS[key]?.length > 20, `${key} needs a column explanation`);
  }
  assert.match(PRODUCT_HEADER_DESCRIPTIONS.retailMultiplier, /Retail price divided by/);
  assert.match(PRODUCT_HEADER_DESCRIPTIONS.wholesaleMultiplier, /Wholesale price divided by/);
  for (let index = 0; index < 5; index++) {
    const key = index === 0 ? "customLabel" : `customLabel${index}`;
    assert.ok(PRODUCT_HEADER_DESCRIPTIONS[key].includes(`custom label ${index}`));
  }
  assert.match(PRODUCT_HEADER_DESCRIPTIONS.labelStatus, /selected country/);
  assert.match(PRODUCT_HEADER_DESCRIPTIONS.gmcErrors, /Google Merchant Center/);
});
