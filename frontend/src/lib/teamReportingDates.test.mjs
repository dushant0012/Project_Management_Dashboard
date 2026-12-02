import assert from "node:assert/strict";
import test from "node:test";
import { currentTeamWeek, shiftTeamDay, teamDay } from "./teamReportingDates.ts";
import { presetRange, splitDateRange } from "./workfolioCustomTemplate.ts";

test("custom Workfolio uses the same local Monday–Sunday reporting week", () => {
  const originalZone = process.env.TZ;
  try {
    process.env.TZ = "Asia/Kolkata";
    const now = new Date("2026-11-08T20:00:00Z");
    assert.equal(teamDay(now), "2026-11-09");
    assert.equal(currentTeamWeek(now), "2026-11-09");
    assert.deepEqual(presetRange("week", now), { start: "2026-11-09", end: "2026-11-15" });
    assert.deepEqual(presetRange("today", now), { start: "2026-11-09", end: "2026-11-09" });
    assert.deepEqual(presetRange("yesterday", now), { start: "2026-11-08", end: "2026-11-08" });
    assert.deepEqual(presetRange("7", now), { start: "2026-11-03", end: "2026-11-09" });
    assert.equal(currentTeamWeek(new Date("2026-11-15T12:00:00Z")), "2026-11-09");

    process.env.TZ = "America/Los_Angeles";
    const sunday = new Date("2026-11-09T02:00:00Z");
    assert.equal(teamDay(sunday), "2026-11-08");
    assert.deepEqual(presetRange("week", sunday), { start: "2026-11-02", end: "2026-11-08" });
    assert.deepEqual(presetRange("today", sunday), { start: "2026-11-08", end: "2026-11-08" });
    assert.equal(shiftTeamDay("2026-11-01", 1), "2026-11-02");
    assert.deepEqual(splitDateRange("2026-10-15", "2026-11-15"), [
      { start: "2026-10-15", end: "2026-11-14" },
      { start: "2026-11-15", end: "2026-11-15" },
    ]);
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});

test("Today and Yesterday use Workfolio's timezone while the browser is in India", () => {
  const originalZone = process.env.TZ;
  try {
    process.env.TZ = "Asia/Kolkata";
    const now = new Date("2026-11-11T07:00:00Z");
    assert.deepEqual(presetRange("today", now, "America/Los_Angeles"), { start: "2026-11-10", end: "2026-11-10" });
    assert.deepEqual(presetRange("yesterday", now, "America/Los_Angeles"), { start: "2026-11-09", end: "2026-11-09" });
    assert.deepEqual(presetRange("7", now, "America/Los_Angeles"), { start: "2026-11-04", end: "2026-11-10" });
    assert.deepEqual(presetRange("today", new Date("2026-11-11T08:00:00Z"), "America/Los_Angeles"), { start: "2026-11-11", end: "2026-11-11" });
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});
