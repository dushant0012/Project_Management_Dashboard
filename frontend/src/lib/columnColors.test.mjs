import test from "node:test";
import assert from "node:assert/strict";
import { columnColorOptions, patchColumnColors, resolveColumnColors } from "./columnColors.ts";

test("different statuses retain independent colors after saving", () => {
  let column = { color: "#633552", emoji: "?" };
  column = patchColumnColors(column, { pillColor: "#008800", textColor: "#FFFFFF" }, "Synced");
  column = patchColumnColors(column, { pillColor: "#EE0000" }, "Not Synced");
  const saved = JSON.parse(JSON.stringify(column));
  assert.equal(resolveColumnColors(saved, "  SYNCED ").pillColor, "#008800");
  assert.equal(resolveColumnColors(saved, "Not Synced").pillColor, "#EE0000");
  assert.equal(resolveColumnColors(saved, "Mismatch").color, "#633552");
  assert.equal(resolveColumnColors(saved, "Mismatch").pillColor, undefined);
  assert.equal(saved.emoji, "?");
});

test("resetting one status color keeps other statuses and column settings", () => {
  let column = patchColumnColors({ pillColor: "#222222" }, { pillColor: "#008800", textColor: "#FFFFFF" }, "Synced");
  column = patchColumnColors(column, { pillColor: "#EE0000" }, "Not Synced");
  const original = JSON.stringify(column);
  const reset = patchColumnColors(column, { pillColor: null }, "Synced");
  assert.equal(resolveColumnColors(reset, "Synced").pillColor, "#222222");
  assert.equal(resolveColumnColors(reset, "Synced").textColor, "#FFFFFF");
  assert.equal(resolveColumnColors(reset, "Not Synced").pillColor, "#EE0000");
  assert.equal(JSON.stringify(column), original);
  const globalReset = patchColumnColors(reset, { pillColor: null });
  assert.equal(resolveColumnColors(globalReset, "Not Synced").pillColor, "#EE0000");
  assert.deepEqual(patchColumnColors({}, { pillColor: "#000000" }, " "), {});
});

test("value options include all sources and deduplicate saved lowercase labels", () => {
  assert.deepEqual(columnColorOptions(["Synced", "Not Synced", "Mismatch", "mismatch", " synced ", "", null]), ["Mismatch", "Not Synced", "Synced"]);
});
