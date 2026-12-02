import test from "node:test";
import assert from "node:assert/strict";
import { buildModel, toSyncData, parseSheetDate } from "./productSyncModel.ts";

const NOW = new Date(2026, 10, 17, 10, 0);
const iso = daysAgo => { const d = new Date(NOW.getTime() - daysAgo * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T00:00:00`; };

const issue = over => ({
  id: "X-1", first: iso(2), last: iso(1), style: "1700", channel: "IM - Faire", field: "Price ($)", header: "FAIRE IM $",
  type: "Price Mismatch", sev: "Yellow", cell: "$99.00 Mismatch", expected: "114", before: "99", after: "", action: "",
  fixedIn: "", fixType: "None", status: "Open", verified: "", seen: 1, days: null, prio: null, light: "", conf: "High",
  owner: "Wholesale Team", link: "", notes: "", ...over,
});
const run = over => ({
  id: "RUN-1", date: iso(1), styles: 485, cells: 1000, red: 0, orange: 0, yellow: 10, newI: 0, recurring: 0, fixed: 5,
  escalated: 1, failed: 0, cleared: 0, health: 0.99, sent: "Yes", notes: "", ...over,
});
const payload = over => ({
  queue: [], runs: [run()], types: [{ name: "Price Mismatch", field: "Price ($)", auto: "Yes", confirmed: "Yes" }],
  ignore: [], settings: {}, text_dates: 0, sheet_url: "", fetched_at: "", ...over,
});
const model = over => buildModel(toSyncData(payload(over), NOW));
const status = (m, id) => m.checks.find(c => c.id === id).status;

test("a healthy board is green with every check clear", () => {
  const m = model({ queue: [issue({ status: "Closed" })] });
  assert.equal(m.overall, "OK");
  assert.equal(m.columns[3].cards.length, 1, "closed row shows under Cleared recently");
});

test("an open orange flag turns the board red and lands in Needs you", () => {
  const m = model({ queue: [issue({ sev: "Orange" })] });
  assert.equal(m.overall, "RED");
  assert.equal(status(m, "red_open"), "RED");
  assert.equal(m.columns[0].cards[0].title, "1700");
  assert.equal(m.columns[0].cards[0].tag, "Faire IM");
});

test("the sheet's Traffic Light column wins over the derived light", () => {
  const m = model({ queue: [issue({ sev: "Red", light: "YELLOW" })] });
  assert.equal(status(m, "red_open"), "OK");
  assert.equal(status(m, "yellow_open"), "YELLOW");
});

test("temporary fixes go to Make it permanent, and old ones turn red", () => {
  const m = model({ queue: [issue({ status: "Fixed - Temp", days: 30, verified: "Yes" }), issue({ id: "X-2", status: "Fixed - Temp", days: 2, verified: "Yes" })] });
  const cards = m.columns[1].cards;
  assert.deepEqual(cards.map(c => c.level), ["RED", "YELLOW"]);
  assert.equal(status(m, "temp_old"), "YELLOW");
});

test("a stale sweep and a partial scan are red system checks", () => {
  const m = model({ runs: [run({ date: iso(10), styles: 20 })] });
  assert.equal(status(m, "bot_silent"), "RED");
  assert.equal(status(m, "incomplete"), "RED");
  assert.ok(m.columns[2].cards.some(c => c.check?.id === "incomplete"));
});

test("no run logged reads as never", () => {
  const m = model({ runs: [] });
  assert.equal(status(m, "bot_silent"), "RED");
  assert.equal(m.botLine[0][1], "Grokbot swept never");
});

test("Ignore List snoozes checks and hides styles only while active and unexpired", () => {
  const q = [issue({ sev: "Red" })];
  const hidden = model({ queue: q, ignore: [{ type: "Style", value: "1700", reason: "", by: "", added: null, expires: null, active: "Y" }] });
  assert.equal(status(hidden, "red_open"), "OK");
  const expired = model({ queue: q, ignore: [{ type: "Style", value: "1700", reason: "", by: "", added: null, expires: iso(1), active: "Y" }] });
  assert.equal(status(expired, "red_open"), "RED");
  const snoozed = model({ queue: q, ignore: [{ type: "Health check", value: "Red / orange flags still on the board", reason: "", by: "", added: null, expires: null, active: "Y" }] });
  assert.equal(status(snoozed, "red_open"), "SNOOZED");
});

test("the yellow flag-% check is hidden while the red one fires", () => {
  const m = model({ runs: [run({ health: 0.8 })] });
  assert.equal(status(m, "flag_red"), "RED");
  assert.equal(status(m, "flag_yellow"), "OK");
});

test("unknown issue types and text dates are flagged", () => {
  const m = model({ queue: [issue({ type: "Other Issue (log exact text)" })], text_dates: 2 });
  assert.equal(status(m, "unknown"), "YELLOW");
  assert.equal(status(m, "textdates"), "YELLOW");
});

test("priority follows the sheet formula when the column is empty", () => {
  const m = model({ queue: [issue({ sev: "Red", days: 5, seen: 2, status: "Needs Human" })] });
  assert.equal(m.columns[0].cards[0].issue.prio, 100 + 10 + 10 + 15);
});

test("parseSheetDate reads naive ISO as local time", () => {
  assert.equal(parseSheetDate("2026-11-16T00:00:00").getDate(), 16);
  assert.equal(parseSheetDate(null), null);
});
