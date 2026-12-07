import test from "node:test";
import assert from "node:assert/strict";
import { applyBoardLook, boardColumns, BOARD_DEFAULTS, changePct, pickNumbers, resolveBoardLook } from "./board.ts";

const label = (h) => ({ problem: "Problem", attention: "Needs attention", good: "Good", idle: "No spend" })[h];
const fixLabel = { open: "To do", doing: "In progress", stuck: "Stuck", sent_back: "Sent back", review: "Waiting approval", fixed: "Fixed" };
const rows = [
  { id: "a", group: "active", meta: { owner: "Shweta" } },
  { id: "b", group: "paused", meta: {} },
  { id: "c", group: "active", meta: { owner: "Farzan" } },
  { id: "d", group: null, meta: null },
];
const health = { a: "problem", b: "good", c: "attention", d: "idle" };
const fix = { a: "doing", c: "fixed" };
const base = { healthOf: (r) => health[r.id], fixOf: (r) => fix[r.id] ?? null, healthLabel: label, fixLabel, groups: [{ key: "active", label: "Running" }, { key: "paused", label: "Paused" }], owners: ["Shweta", "Farzan", "Prabhdeep"], hideEmpty: false };
const ids = (c) => c.items.map((r) => r.id);

test("every row lands in exactly one column, for every way of grouping", () => {
  for (const groupBy of ["health", "fix", "group", "owner"]) {
    const cols = boardColumns(rows, { ...base, groupBy });
    assert.equal(cols.flatMap(ids).sort().join(""), "abcd", groupBy);
  }
});

test("status columns keep the order and hide 'idle' unless something is idle", () => {
  const cols = boardColumns(rows, { ...base, groupBy: "health" });
  assert.deepEqual(cols.map((c) => c.key), ["problem", "attention", "good", "idle"]);
  const noIdle = boardColumns(rows.filter((r) => r.id !== "d"), { ...base, groupBy: "health" });
  assert.deepEqual(noIdle.map((c) => c.key), ["problem", "attention", "good"]);
});

test("a renamed status colour reaches its column", () => {
  const cols = boardColumns(rows, { ...base, groupBy: "health", healthColor: { problem: "#112233" } });
  assert.equal(cols[0].color, "#112233");
});

test("fix columns: rows with no task go to 'No task yet'", () => {
  const cols = boardColumns(rows, { ...base, groupBy: "fix" });
  assert.deepEqual(ids(cols.find((c) => c.key === "none")), ["b", "d"]);
  assert.deepEqual(ids(cols.find((c) => c.key === "doing")), ["a"]);
  assert.equal(cols.find((c) => c.key === "doing").label, "In progress");
});

test("group columns use the page's names; a row with no known group goes to Other", () => {
  const cols = boardColumns(rows, { ...base, groupBy: "group" });
  assert.deepEqual(cols.map((c) => c.label), ["Running", "Paused", "Other"]);
  assert.deepEqual(ids(cols[2]), ["d"]);
});

test("owner columns take dropped cards, and people with no cards still get a column", () => {
  const cols = boardColumns(rows, { ...base, groupBy: "owner" });
  assert.ok(cols.every((c) => c.drop));
  assert.deepEqual(cols.map((c) => c.label), ["Nobody yet", "Shweta", "Farzan", "Prabhdeep"]);
  assert.deepEqual(ids(cols[0]), ["b", "d"]);
  const extra = boardColumns([{ id: "x", group: null, meta: { owner: "Someone new" } }], { ...base, groupBy: "owner" });
  assert.ok(extra.some((c) => c.label === "Someone new" && c.items.length === 1));
});

test("hide empty columns", () => {
  const cols = boardColumns(rows, { ...base, groupBy: "owner", hideEmpty: true });
  assert.deepEqual(cols.map((c) => c.label), ["Nobody yet", "Shweta", "Farzan"]);
});

test("saved look: defaults, bad values, and the four-number limit", () => {
  assert.deepEqual(resolveBoardLook(undefined), BOARD_DEFAULTS);
  const r = resolveBoardLook({ groupBy: "nonsense", density: "huge", showOwner: false, numbers: ["a", "b", "c", "d", "e", 7] });
  assert.equal(r.groupBy, "health");
  assert.equal(r.density, "normal");
  assert.equal(r.showOwner, false);
  assert.equal(r.showImage, true);
  assert.deepEqual(r.numbers, ["a", "b", "c", "d"]);
});

test("card numbers: chosen ones that exist, else the first visible number columns", () => {
  const fields = [
    { key: "name", label: "Name", type: "text" }, { key: "spend", label: "Spend", type: "currency" }, { key: "roas", label: "ROAS", type: "number" },
    { key: "ctr", label: "CTR", type: "percent" }, { key: "clicks", label: "Clicks", type: "number" }, { key: "image", label: "Creative", type: "image" },
  ];
  assert.deepEqual(pickNumbers(fields, {}, ["roas", "gone", "image", "spend"]).map((f) => f.key), ["roas", "spend"]);
  assert.deepEqual(pickNumbers(fields, { spend: false }, []).map((f) => f.key), ["roas", "ctr", "clicks"]);
  assert.deepEqual(pickNumbers(fields, {}, [], 2).map((f) => f.key), ["spend", "roas"]);
});

test("change against the previous period", () => {
  assert.equal(changePct(150, 100), 50);
  assert.equal(changePct(50, 100), -50);
  assert.equal(changePct(5, 0), null);
  assert.equal(changePct("x", 1), null);
});

test("applying board settings to other pages changes only the board", () => {
  const looks = { seo: { title: "SEO", board: { groupBy: "fix" } }, ads: undefined };
  const out = applyBoardLook(looks, { groupBy: "owner", density: "compact" });
  assert.deepEqual(out.seo, { title: "SEO", board: { groupBy: "owner", density: "compact" } });
  assert.deepEqual(out.ads, { board: { groupBy: "owner", density: "compact" } });
  assert.equal(looks.seo.board.groupBy, "fix");
  assert.equal(applyBoardLook({ seo: looks.seo }, undefined).seo.board, undefined);
});
