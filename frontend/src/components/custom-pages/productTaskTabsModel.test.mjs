import test from "node:test";
import assert from "node:assert/strict";
import { recordTaskIdentity, tasksForProduct } from "./productTaskTabsModel.ts";

test("an explicit task style links a record that has no custom page", () => {
  assert.deepEqual(
    recordTaskIdentity({ _row_id: "campaign:c1" }, { sourceKey: "ads-meta-campaign", recordTitle: "Summer Sale", taskStyle: "Ads: campaign:c1" }),
    { style: "Ads: campaign:c1", name: "Summer Sale", label: "Task: Summer Sale" },
  );
});

test("the explicit task style wins over a style column", () => {
  assert.equal(recordTaskIdentity({ Style: "1357" }, { sourceKey: "s", taskStyle: "Ads: ad:9" })?.style, "Ads: ad:9");
});

test("without a task style, existing identities are unchanged", () => {
  assert.equal(recordTaskIdentity({ _row_id: "campaign:c1" }, { sourceKey: "ads-meta-campaign" }), null);
  assert.deepEqual(recordTaskIdentity({ "Style Number": "1357" }, { sourceKey: "products" }), { style: "1357", name: "1357", label: "Product Task: 1357" });
  assert.equal(recordTaskIdentity({ _row_id: "7" }, { pageId: "p1", sourceKey: "sheet", recordTitle: "Row" })?.style, "Custom Page: p1:sheet:7");
});

test("a blank task style is ignored", () => {
  assert.equal(recordTaskIdentity({ _row_id: "x" }, { sourceKey: "s", taskStyle: "  " }), null);
});

test("Ads task styles only match their own record", () => {
  const tasks = [{ id: 1, style: "Ads: campaign:1" }, { id: 2, style: "Ads: campaign:12" }];
  assert.deepEqual(tasksForProduct(tasks, "Ads: campaign:1").map(task => task.id), [1]);
});
