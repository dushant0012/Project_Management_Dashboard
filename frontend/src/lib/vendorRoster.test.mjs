import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

const source = readFileSync(new URL("./vendorRoster.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(code, { module, exports: module.exports });
const { buildVendorRoster } = module.exports;

test("vendor roster restores the union and lets Shopify metrics override sheet values", () => {
  const sheet = [{
    sheet_row: 2, vendor: "Sheet Vendor", active_products: 9, available_inventory: 90,
    last_new_listing_added: "", days_since_new_listing: null, last_listing_updated: "",
    days_since_listing_update: null, last_large_inventory_movement: "",
    days_since_movement: null, inventory_change: "", notes: "Keep me",
  }];
  const listings = {
    "sheet vendor": { vendor: "SHEET VENDOR", total_styles: 99, total_inventory: 999, last_inventory_updated: null, last_listing_date: null, days_since_listing: null },
    "listing vendor": { vendor: "Listing Vendor", total_styles: 5, total_inventory: 50, last_inventory_updated: "2026-10-05", days_since_inventory_update: 1, last_listing_date: "2026-10-04", days_since_listing: 2 },
  };
  const sources = { "source vendor": { vendor: "Source Vendor", tdo_listings: 12 } };
  const gaps = { "gap vendor": { vendor: "Gap Vendor" } };

  const rows = buildVendorRoster(sheet, listings, sources, gaps, true);
  assert.equal(rows.length, 4);
  assert.equal(rows.find((row) => row.vendor === "Sheet Vendor").active_products, 99);
  assert.equal(rows.find((row) => row.vendor === "Sheet Vendor").available_inventory, 999);
  assert.equal(rows.find((row) => row.vendor === "Sheet Vendor").notes, "Keep me");
  assert.equal(rows.find((row) => row.vendor === "Listing Vendor").available_inventory, 50);
  assert.equal(rows.find((row) => row.vendor === "Listing Vendor").days_since_movement, 1);
  assert.equal(rows.find((row) => row.vendor === "Source Vendor").active_products, 0);
  assert.equal(rows.find((row) => row.vendor === "Gap Vendor").active_products, 0);
});
