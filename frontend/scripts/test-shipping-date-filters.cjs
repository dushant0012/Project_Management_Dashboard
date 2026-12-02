const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
function load(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(code, { exports, Date, Number, String, require: name => {
    assert.ok(imports[name], `Unexpected import: ${name}`);
    return imports[name];
  }});
  return exports;
}
const dates = load("src/lib/dates.ts");
const { shippingDateMatches: matches, shippingDateRange: range } = load(
  "src/components/custom-pages/shippingDateFilters.ts", { "../../lib/dates": dates },
);

for (const zone of ["UTC", "America/Los_Angeles", "America/New_York"]) {
  process.env.TZ = zone;
  const now = new Date(2026, 9, 28, 12);
  for (const days of [7, 14, 30, 60, 90]) {
    const { startDate, endDate } = range(days, now);
    let count = 0;
    for (let age = 0; age < 100; age++) {
      const timestamp = new Date(2026, 9, 28 - age, 12).toISOString();
      if (matches(timestamp, startDate, endDate)) count++;
    }
    assert.equal(count, days, `${zone}: exact ${days}-date window`);
    assert.equal(endDate, "2026-10-28");
    assert.equal(matches("", startDate, endDate), false);
    assert.equal(matches("not-a-date", startDate, endDate), false);
    assert.equal(matches(new Date(2026, 9, 29, 12).toISOString(), startDate, endDate), false);
  }
  assert.equal(range(7, now).startDate, "2026-10-22");
  assert.equal(range(14, now).startDate, "2026-10-15");
  assert.equal(range(90, now).startDate, "2026-07-31");
  assert.equal(range(0, now).startDate, "");
  assert.equal(matches("", "", ""), true);
  assert.equal(matches("2026-10-28", "2026-10-28", "2026-10-28"), true);
  assert.equal(matches("2026-10-28T04:30:00Z", "2026-10-28", "2026-10-28"), zone !== "America/Los_Angeles");
  const dst = range(7, new Date(2026, 10, 2, 12));
  assert.equal(dst.startDate, "2026-10-27", `${zone}: DST-safe calendar subtraction`);
}
console.log("PASS: Shipping date presets, boundaries, clearing, manual dates and US timezone/DST checks");
