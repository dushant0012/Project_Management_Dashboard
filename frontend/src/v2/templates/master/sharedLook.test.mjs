import test from "node:test";
import assert from "node:assert/strict";
import { mergeMasterLook, MASTER_V2_PAGES } from "./sharedLook.ts";

test("shared design cannot replace page identity, data filters or permissions", () => {
  const local = { title: "Orders", focusVendors: ["Vendor"], tabAccess: { tasks: ["Alice"] }, accent: "#111111" };
  const result = mergeMasterLook(local, { title: "Products", focusVendors: [], tabAccess: {}, accent: "#222222" });
  assert.equal(result.title, "Orders");
  assert.deepEqual(result.focusVendors, ["Vendor"]);
  assert.deepEqual(result.tabAccess, local.tabAccess);
  assert.equal(result.accent, "#222222");
  assert.equal(local.accent, "#111111");
});
test("matching column settings merge without losing local columns; reset restores local settings", () => {
  const local = { columns: { name: { label: "Order", color: "#111111" }, amount: { hidden: true } }, order: ["amount"], addedColumns: [{ key: "local", label: "Local", type: "text" }] };
  const shared = { columns: { name: { color: "#222222" } }, order: ["name"], addedColumns: [{ key: "master_check", label: "Check", type: "choice", options: ["yes", "no"] }] };
  const merged = mergeMasterLook(local, shared);
  assert.deepEqual(merged.columns.name, { label: "Order", color: "#222222" });
  assert.deepEqual(merged.columns.amount, { hidden: true });
  assert.deepEqual(merged.order, ["name", "amount"]);
  assert.equal(merged.addedColumns.length, 2);
  assert.deepEqual(mergeMasterLook(local, {}).addedColumns, local.addedColumns);
  assert.equal(mergeMasterLook(local, {}).columns.name.color, "#111111");
});
test("all seven Master panels are available in the shared editor", () => {
  assert.deepEqual(MASTER_V2_PAGES.map(page => page.slug), ["sales", "products", "wholesale", "bookkeeping", "orders", "content", "email-marketing"]);
});

test("full design and pins are shared without changing page-specific metadata", () => {
  const design = { fontFamily: "Poppins", popup: "side", popupTabs: [{ id: "analytics", place: "overview", hidden: false }], popupParts: { notes: false } };
  const result = mergeMasterLook({ title: "Orders", groups: { open: "Open orders" } }, { design, pinnedColumns: ["name", "qty"] });
  assert.deepEqual(result.design, design);
  assert.deepEqual(result.pinnedColumns, ["name", "qty"]);
  assert.deepEqual(result.groups, { open: "Open orders" });
  assert.equal(result.title, "Orders");
});
