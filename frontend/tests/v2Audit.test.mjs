// Tests for the Audit template's logic (frontend/src/v2/templates/audit/audit.ts).
// Run: npm run test:v2
import assert from "node:assert/strict";
import test from "node:test";
import { auditRows, buildTree, filterTree, rowMatchesText, sumTotals } from "../src/v2/templates/audit/audit.ts";

const row = (id, fields, extra = {}) => ({ id, parent_id: null, group: null, title: id, subtitle: "", note_count: 0, fields, ...extra });

const rows = [
  row("flow:A", { delivered: 300, clicked: 3, revenue: 10 }, { group: "flows" }),
  row("email:1", { delivered: 200, clicked: 1, revenue: 0 }, { parent_id: "flow:A", group: "flows" }),
  row("email:2", { delivered: 100, clicked: 2, revenue: 10 }, { parent_id: "flow:A", group: "flows" }),
  row("campaign:X", { delivered: 1000, clicked: 30, revenue: 50 }, { group: "campaigns" }),
  row("campaign:idle", { delivered: 0, clicked: 0, revenue: 0 }, { group: "campaigns" }),
];

const config = {
  key: "t",
  title: "T",
  description: "",
  checks: [
    { key: "low", label: "Low clicks", severity: "problem", applies: (r) => r.fields.delivered >= 100, fails: (r) => r.fields.clicked / r.fields.delivered < 0.01 },
    { key: "norev", label: "No revenue", severity: "attention", fails: (r) => r.fields.revenue === 0 },
  ],
  isIdle: (r) => r.fields.delivered === 0,
  childNoun: ["email", "emails"],
  stats: [],
  popup: { highlight: [], tabs: [] },
};

test("buildTree nests children under their parent", () => {
  const tree = buildTree(rows);
  assert.equal(tree.length, 3);
  assert.deepEqual(tree.find((r) => r.id === "flow:A").children.map((c) => c.id), ["email:1", "email:2"]);
});

test("a row's status is its worst failed check", () => {
  const audited = auditRows(buildTree(rows), config);
  assert.equal(audited.get("email:1").health, "problem"); // 0.5% clicks and no revenue
  assert.deepEqual(audited.get("email:1").findings.map((f) => f.check.key), ["low", "norev"]);
  assert.equal(audited.get("email:2").health, "good");
  assert.equal(audited.get("campaign:X").health, "good");
});

test("idle rows are not judged", () => {
  const audited = auditRows(buildTree(rows), config);
  assert.equal(audited.get("campaign:idle").health, "idle");
  assert.equal(audited.get("campaign:idle").findings.length, 0);
});

test("a parent reflects its children's problems, worst first", () => {
  const audited = auditRows(buildTree(rows), config);
  const flow = audited.get("flow:A");
  assert.equal(flow.health, "problem");
  assert.equal(flow.findings[0].check.label, "1 email has a problem");
});

test("filterTree keeps matching children and their parent", () => {
  const tree = buildTree(rows);
  const kept = filterTree(tree, (r) => r.id === "email:2");
  assert.equal(kept.length, 1);
  assert.equal(kept[0].id, "flow:A");
  assert.deepEqual(kept[0].children.map((c) => c.id), ["email:2"]);
});

test("filterTree keeps all children when the parent itself matches", () => {
  const kept = filterTree(buildTree(rows), (r) => r.id === "flow:A");
  assert.equal(kept[0].children.length, 2);
});

test("sumTotals adds top-level rows only and derives rates", () => {
  const fields = [
    { key: "delivered", label: "", type: "number", summary: "sum", description: "" },
    { key: "clicked", label: "", type: "number", summary: "sum", description: "" },
    { key: "click_rate", label: "", type: "percent", summary: "none", description: "" },
  ];
  const totals = sumTotals(buildTree(rows), fields, (s) => ({ click_rate: (s.clicked / s.delivered) * 100 }));
  assert.equal(totals.delivered, 1300); // flow (300) + campaigns (1000 + 0), children not double-counted
  assert.equal(totals.clicked, 33);
  assert.ok(Math.abs(totals.click_rate - 2.538) < 0.01);
});

test("search looks at title, subtitle and text fields", () => {
  const r = row("x", { subject: "Black Friday deals" }, { title: "Campaign 12", subtitle: "Flows" });
  assert.ok(rowMatchesText(r, "black friday"));
  assert.ok(rowMatchesText(r, "campaign"));
  assert.ok(!rowMatchesText(r, "welcome"));
});
