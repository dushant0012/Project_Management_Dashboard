import assert from "node:assert/strict";
import test from "node:test";
import { syncTooltipPosition } from "./syncTooltipPosition.ts";

test("sync tooltip stays inside the viewport and flips above when needed", () => {
  assert.deepEqual(
    syncTooltipPosition({ left: 900, top: 100, bottom: 130 }, 3, { width: 1000, height: 700 }),
    { left: 672, top: 140, above: false, arrow: 228 },
  );
  assert.deepEqual(
    syncTooltipPosition({ left: 20, top: 650, bottom: 680 }, 3, { width: 1000, height: 700 }),
    { left: 8, top: 410, above: true, arrow: 16 },
  );
});

test("sync tooltip is centred on the hovered store chips", () => {
  assert.deepEqual(
    syncTooltipPosition({ left: 400, top: 100, bottom: 124, width: 100 }, 4, { width: 1200, height: 900 }),
    { left: 290, top: 134, above: false, arrow: 160 },
  );
});
