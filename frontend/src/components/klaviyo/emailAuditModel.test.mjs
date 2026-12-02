import test from "node:test";
import assert from "node:assert/strict";
import {
  EMAIL_SOURCES, emailSourceOf, emailSourceOfRow, emptyEmailModel, mergeSourceBoards, messageItemKey, routeSignals, routeSubtasks,
  sourceBoardModel, checksInSourceColumns, collapseSharedChecks, fanOutShared,
} from "./emailAuditModel.ts";

const col = key => ({ key, title: key, hint: "", ok: "", tone: "ok" });
const item = (id, key, column) => ({ id, key, column, level: "OK", title: id, tag: null, age: "", what: "", tags: [], detail: {} });
const model = (columns, items) => ({ ...emptyEmailModel(), columns, items });

const tdo = model([col("audit:error"), col("g:tdo")], [item("a", "audit:11", "audit:error")]);
const wdo = model([col("audit:error"), col("g:wdo")], [item("b", "manual:x", "g:wdo")]);

test("mergeSourceBoards unions columns, tags cards and maps owners", () => {
  const { model: m, owner } = mergeSourceBoards([
    { key: "tdo", label: "TDO", model: tdo }, { key: "wdo", label: "WDO", model: wdo },
  ]);
  assert.deepEqual(m.columns.map(c => c.key), ["audit:error", "g:tdo", "g:wdo"]);
  assert.deepEqual(m.items.map(i => i.tag), ["TDO", "WDO"]);
  assert.equal(m.nativeColumnCount, 0);
  assert.equal(m.overall, "OK");
  assert.equal(owner.get("audit:11"), "tdo");
  assert.equal(owner.get("manual:x"), "wdo");
});

const stub = (src, calls) => ({
  lists: { [src]: [] }, canEdit: true,
  onChange: async k => { calls.push([src, "change", k]); return null; },
  onAuditStatus: async (id, s) => { calls.push([src, "status", id, s]); return null; },
  onAdd: async () => null,
});

test("routeSubtasks routes by owner", async () => {
  const calls = [];
  const by = {};
  for (const s of EMAIL_SOURCES) by[s.key] = stub(s.key, calls);
  const owner = new Map([["audit:11", "tdo"], ["manual:x", "wdo"]]);
  const r = routeSubtasks(owner, by, new Map());
  assert.equal(await r.onAuditStatus(11, "passed"), null);
  assert.deepEqual(calls, [["tdo", "status", 11, "passed"]]);
  await r.onChange("manual:x", []);
  assert.deepEqual(calls[1], ["wdo", "change", "manual:x"]);
  assert.equal(await r.onChange("nope", []), "Refresh and try again.");
  assert.equal(typeof r.onAdd, "function");
  assert.equal(typeof r.onAddGroup, "function");
  assert.equal(typeof r.onRemoveColumn, "function");
  assert.equal(r.canEdit, true);
});

test("routeSubtasks is undefined when a source is missing", () => {
  assert.equal(routeSubtasks(new Map(), { tdo: stub("tdo", []) }, new Map()), undefined);
});

const fanStub = (src, calls, over = {}) => ({
  lists: { [src]: [] }, canEdit: true,
  onChange: async () => null,
  onAdd: async (column, title) => { calls.push([src, "add", column, title]); return null; },
  onAddGroup: async (name, color) => { calls.push([src, "group", name, color]); return { id: `g-${src}`, name }; },
  onRemoveColumn: async column => { calls.push([src, "remove", column]); return null; },
  ...over,
});
const fanSetup = (over = {}) => {
  const calls = [];
  const by = {};
  for (const s of EMAIL_SOURCES) by[s.key] = fanStub(s.key, calls, over[s.key]);
  return { calls, by };
};

test("onAdd on a merged status column calls all five sources with their own column", async () => {
  const { calls, by } = fanSetup();
  const own = Object.fromEntries(EMAIL_SOURCES.map(s => [s.key, { ...col("audit:open"), title: `open-${s.key}` }]));
  const r = routeSubtasks(new Map(), by, new Map([["audit:open", own]]));
  assert.equal(await r.onAdd(col("audit:open"), "Check it"), null);
  assert.deepEqual(calls.map(c => c[0]), EMAIL_SOURCES.map(s => s.key));
  for (const c of calls) { assert.equal(c[1], "add"); assert.equal(c[2], own[c[0]]); assert.equal(c[3], "Check it"); }
});

test("onAdd on a source column calls only that source", async () => {
  const { calls, by } = fanSetup();
  const own = { tdo: col("src_tdo") };
  const r = routeSubtasks(new Map(), by, new Map([["src_tdo", own]]));
  assert.equal(await r.onAdd(col("src_tdo"), "x"), null);
  assert.deepEqual(calls, [["tdo", "add", own.tdo, "x"]]);
  assert.equal(await r.onAdd(col("unknown"), "x"), "Refresh and try again.");
  assert.equal(calls.length, 1);
});

test("onAdd resolves the first error but still calls the rest", async () => {
  const { calls, by } = fanSetup({ wdo: { onAdd: async () => "wdo failed" }, kos: { onAdd: async () => "kos failed" } });
  const own = Object.fromEntries(EMAIL_SOURCES.map(s => [s.key, col("audit:open")]));
  const r = routeSubtasks(new Map(), by, new Map([["audit:open", own]]));
  assert.equal(await r.onAdd(col("audit:open"), "x"), "wdo failed");
  assert.deepEqual(calls.map(c => c[0]), ["tdo", "im", "klaviyo"]);
});

test("onAddGroup calls all five and returns the first created group", async () => {
  const { calls, by } = fanSetup();
  const r = routeSubtasks(new Map(), by, new Map());
  const g = await r.onAddGroup("Follow-up", "blue");
  assert.deepEqual(g, { id: "g-tdo", name: "Follow-up" });
  assert.deepEqual(calls.map(c => c.slice(0, 4)), EMAIL_SOURCES.map(s => [s.key, "group", "Follow-up", "blue"]));
});

test("onAddGroup throws a source's error", async () => {
  const { by } = fanSetup({ kos: { onAddGroup: async () => { throw new Error("boom"); } } });
  const r = routeSubtasks(new Map(), by, new Map());
  await assert.rejects(() => r.onAddGroup("X"), /boom/);
});

test("onRemoveColumn calls each mapped source with its own column", async () => {
  const { calls, by } = fanSetup();
  const own = { tdo: { ...col("g:1") }, im: { ...col("g:9") } };
  const r = routeSubtasks(new Map(), by, new Map([["g:1", own]]));
  assert.equal(await r.onRemoveColumn(col("g:1")), null);
  assert.deepEqual(calls, [["tdo", "remove", own.tdo], ["im", "remove", own.im]]);
});

test("group columns with the same title merge, remapping items and recording owners", () => {
  const grp = (key, title) => ({ ...col(key), title, auditGroup: key });
  const a = model([col("src_tdo"), grp("grp:a", "Follow up")], [item("i1", "m1", "grp:a")]);
  const b = model([col("src_wdo"), grp("grp:b", "  FOLLOW \t  up ")], [item("i2", "m2", "grp:b"), item("i3", "m3", "src_wdo")]);
  const { model: m, columnOwner } = mergeSourceBoards([{ key: "tdo", label: "TDO", model: a }, { key: "wdo", label: "WDO", model: b }]);
  assert.deepEqual(m.columns.map(c => c.key), ["src_tdo", "src_wdo", "grp:a"]);
  assert.deepEqual(m.items.map(i => i.column), ["grp:a", "grp:a", "src_wdo"]);
  const o = columnOwner.get("grp:a");
  assert.equal(o.tdo.key, "grp:a");
  assert.equal(o.wdo.key, "grp:b");
  assert.equal(Object.keys(o).length, 2);
  assert.deepEqual(Object.keys(columnOwner.get("src_wdo")), ["wdo"]);
  assert.equal(columnOwner.has("grp:b"), false);
});

test("a list titled like a store never swallows the store column", () => {
  const grp = (key, title) => ({ ...col(key), title, auditGroup: key });
  const a = model([col("src_tdo"), grp("src_wdo", "WDO")], [item("i1", "m1", "src_wdo")]);
  const b = model([col("src_wdo"), grp("grp:b", "Other")], [item("i2", "m2", "src_wdo")]);
  const { model: m, columnOwner } = mergeSourceBoards([{ key: "tdo", label: "TDO", model: a }, { key: "wdo", label: "WDO", model: b }]);
  assert.deepEqual(m.columns.map(c => c.key), ["src_tdo", "src_wdo", "grp:b"]);
  assert.deepEqual(Object.keys(columnOwner.get("src_wdo")).sort(), ["tdo", "wdo"]);
  const c = model([col("src_wdo"), grp("grp:w", "wdo")], [item("i3", "m3", "grp:w")]);
  const x = mergeSourceBoards([{ key: "tdo", label: "TDO", model: a }, { key: "wdo", label: "WDO", model: c }]);
  assert.deepEqual(x.model.items.map(i => i.column), ["src_wdo", "grp:w"]);
});

test("the empty board explains messages and Audit Template checks", () => {
  assert.equal(emptyEmailModel().summary, "No messages or checks yet. Checks you add in Audit Template appear here.");
});

test("status columns share a key and list every source's own column", () => {
  const st = key => ({ ...col("audit:open"), auditStatus: "open" });
  const boards = ["tdo", "wdo"].map(key => ({ key, label: key, model: model([st(key)], []) }));
  const { columnOwner } = mergeSourceBoards(boards);
  const o = columnOwner.get("audit:open");
  assert.deepEqual(Object.keys(o), ["tdo", "wdo"]);
  assert.notEqual(o.tdo, o.wdo);
});

test("source helpers", () => {
  assert.equal(emailSourceOf("all"), null);
  assert.equal(emailSourceOf("kos"), "kos");
  assert.equal(emptyEmailModel().columns.length, 0);
});

const row = (over = {}) => ({
  title: "Black Friday", message_name: "BF Teaser", message_type: "Campaign", status: "Sent", source: "tdo",
  delivered: 1200, opened: 500, clicked: 80, revenue_generated: 1234.5, open_rate_pct: 45.26, click_rate_pct: 0,
  unsubscribed: 0, bounced: 3, spam_complaints: 0, skipped_sends: 0, campaign_send_date: "2025-11-22", ...over,
});

test("emailSourceOfRow maps the row's source", () => {
  assert.equal(emailSourceOfRow(row({ source: "Klaviyo API" })), "klaviyo");
  assert.equal(emailSourceOfRow(row({ source: "TDO" })), "tdo");
  assert.equal(emailSourceOfRow(row({ source: "other" })), null);
  assert.equal(emailSourceOfRow(row({ source: undefined })), null);
});

test("messageItemKey is msg:<source>:<8 hex>, stable and send-date sensitive", () => {
  const a = messageItemKey("tdo", row());
  assert.match(a, /^msg:tdo:[0-9a-f]{8}$/);
  assert.equal(a, messageItemKey("tdo", row()));
  assert.notEqual(a, messageItemKey("tdo", row({ campaign_send_date: "2025-11-23" })));
});

test("messageItemKey hashes MessageDetailModal's messageDetailKey formula", () => {
  // FNV-1a of the formula's JSON, computed here independently.
  const r = row({ attribute_name: "A", campaign_send_date: null, scheduled_date: "2025-12-01" });
  const json = JSON.stringify(["tdo", "A", "BF Teaser", "Campaign", "2025-12-01"]);
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(json)) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  assert.equal(messageItemKey("tdo", r), `msg:tdo:${h.toString(16).padStart(8, "0")}`);
  const bare = row({ message_name: undefined, message_type: undefined, source: undefined, campaign_send_date: undefined });
  const json2 = JSON.stringify(["", "", "Black Friday", "", ""]);
  h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(json2)) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  assert.equal(messageItemKey("wdo", bare), `msg:wdo:${h.toString(16).padStart(8, "0")}`);
});

test("sourceBoardModel builds one column and a card per row of that source", () => {
  const m = sourceBoardModel("tdo", [row(), row({ source: "wdo", title: "Other" })]);
  assert.deepEqual(m.columns, [{ key: "src_tdo", title: "TDO", hint: "Messages from TDO", ok: "No messages", tone: "info", color: "#10B981" }]);
  assert.equal(m.items.length, 1);
  assert.equal(m.nativeColumnCount, 1);
  assert.equal(m.overall, "OK");
  const c = m.items[0];
  assert.equal(c.key, c.id);
  assert.equal(c.id, messageItemKey("tdo", row()));
  assert.equal(c.column, "src_tdo");
  assert.equal(c.level, "OK");
  assert.equal(c.title, "Black Friday");
  assert.equal(c.tag, null);
  assert.equal(c.what, "Campaign · Sent");
  assert.equal(c.age, "Nov 22");
  assert.deepEqual(c.tags.map(t => t.text), ["1,200 delivered", "45.3% open", "$1,234.5 revenue", "3 bounced"]);
  assert.ok(c.tags.every(t => t.tone === "neutral"));
  assert.equal(c.detail.title, "Black Friday");
  assert.equal(c.detail.subtitle, "TDO · Campaign · Sent");
  assert.equal(c.detail.link, null);
  assert.equal(c.detail.table, null);
  assert.ok(c.detail.fields.some(f => f.label === "Delivered" && f.value === "1,200"));
});

test("group-row keys are stable across date window, type and title casing", () => {
  const g = (over = {}) => row({ children: [], message_name: undefined, attribute_name: "Welcome Series", title: "Welcome Series", ...over });
  const a = messageItemKey("klaviyo", g());
  assert.match(a, /^msg:klaviyo:[0-9a-f]{8}$/);
  assert.equal(a, messageItemKey("klaviyo", g({ campaign_send_date: "2026-01-01", message_type: "Flow", title: "Welcome Series (30d)" })));
  assert.equal(a, messageItemKey("klaviyo", g({ attribute_name: "welcome-series" })));
  assert.notEqual(a, messageItemKey("klaviyo", g({ attribute_name: "Other" })));
  assert.notEqual(a, messageItemKey("wdo", g()));
  const noAttr = g({ attribute_name: undefined, title: "Welcome  SERIES!" });
  assert.equal(a, messageItemKey("klaviyo", noAttr));
});

test("duplicate keys within a source get -2, -3 suffixes in row order", () => {
  const m = sourceBoardModel("tdo", [row(), row(), row(), row({ title: "Other", message_name: "Other" })]);
  const base = messageItemKey("tdo", row());
  assert.deepEqual(m.items.slice(0, 3).map(i => i.key), [base, `${base}-2`, `${base}-3`]);
  assert.equal(m.items[0].id, base);
  assert.equal(m.items[1].id, `${base}-2`);
  assert.equal(new Set(m.items.map(i => i.key)).size, 4);
});

test("cards ignore name clashes and open their own row", () => {
  const r1 = row({ title: "One", message_name: "One" });
  const r2 = row({ title: "Two", message_name: "Two" });
  const opened = [];
  const m = sourceBoardModel("tdo", [r1, r2], r => opened.push(r));
  assert.ok(m.items.every(i => i.ignoreNameClash === true));
  assert.ok(m.items.every(i => i.openLabel === "Open message"));
  m.items[1].openProduct();
  m.items[0].openProduct();
  assert.deepEqual(opened, [r2, r1]);
  const plain = sourceBoardModel("tdo", [r1]).items[0];
  assert.equal(plain.ignoreNameClash, true);
  assert.equal(plain.openProduct, undefined);
  assert.equal(plain.openLabel, undefined);
});

test("shortDate keeps a non-ISO value as-is", () => {
  assert.equal(sourceBoardModel("tdo", [row({ campaign_send_date: " May 31 " })]).items[0].age, "May 31");
  assert.equal(sourceBoardModel("tdo", [row({ campaign_send_date: "2025-11-22T10:00:00Z" })]).items[0].age, "Nov 22");
});

test("message card fallbacks", () => {
  const m = sourceBoardModel("klaviyo", [row({
    source: "Klaviyo API", message_type: undefined, status: null, campaign_send_date: null, scheduled_date: null, last_date: undefined,
    delivered: 0, opened: 0, clicked: 0, revenue_generated: 0, open_rate_pct: null, click_rate_pct: null, bounced: 0,
  })]);
  const c = m.items[0];
  assert.equal(c.what, "Message · —");
  assert.equal(c.age, "");
  assert.deepEqual(c.tags, []);
  assert.equal(sourceBoardModel("kos", [row({ last_date: "2025-03-05", campaign_send_date: null })]).items.length, 0);
  assert.equal(sourceBoardModel("tdo", [row({ last_date: "2025-03-05", campaign_send_date: null })]).items[0].age, "Mar 5");
});

test("mergeSourceBoards orders source columns, audit statuses, then groups", () => {
  const audit = (s) => ({ ...col(`audit:${s}`), auditStatus: s });
  const mk = (key, label, groups) => ({
    key, label,
    model: { ...model([col(`src_${key}`), audit("open"), audit("error"), ...groups.map(g => col(g))], []), nativeColumnCount: 1 },
  });
  const { model: m } = mergeSourceBoards([mk("wdo", "WDO", ["g:b"]), mk("tdo", "TDO", ["g:a", "g:b"])]);
  assert.deepEqual(m.columns.map(c => c.key), ["src_tdo", "src_wdo", "audit:error", "audit:open", "g:b", "g:a"]);
  assert.equal(m.nativeColumnCount, 2);
  assert.equal(m.overall, "OK");
});

test("each store column has its own colour, kept through mergeSourceBoards", () => {
  assert.deepEqual(EMAIL_SOURCES.map(s => s.color), ["#10B981", "#06B6D4", "#F59E0B", "#8B5CF6", "#6366F1"]);
  assert.equal(sourceBoardModel("tdo", []).columns[0].color, "#10B981");
  const { model: m } = mergeSourceBoards(EMAIL_SOURCES.map(s => ({ key: s.key, label: s.label, model: sourceBoardModel(s.key, []) })));
  assert.deepEqual(m.columns.map(c => [c.key, c.color]), EMAIL_SOURCES.map(s => [`src_${s.key}`, s.color]));
});

const sigStore = (name, calls, over = {}) => ({
  ready: true, canEdit: true,
  get: key => ({ light: "green", flags: [], stage: name + key, tags: [] }),
  change: async (key, next) => { calls.push([name, key, next]); return null; },
  ...over,
});

test("routeSignals routes to the owner's store and handles unknown keys", async () => {
  const calls = [];
  const by = {};
  for (const s of EMAIL_SOURCES) by[s.key] = sigStore(s.key, calls);
  const r = routeSignals(new Map([["msg:tdo:1", "tdo"], ["x", "kos"]]), by);
  assert.equal(r.ready, true);
  assert.equal(r.canEdit, true);
  assert.equal(r.get("x").stage, "kosx");
  assert.equal(await r.change("msg:tdo:1", { light: "red", flags: [], stage: "", tags: [] }), null);
  assert.equal(calls[0][0], "tdo");
  assert.equal(await r.change("nope", { light: "", flags: [], stage: "", tags: [] }), "Refresh and try again.");
  assert.equal(calls.length, 1);
  assert.deepEqual(r.get("nope"), { light: "", flags: [], stage: "", tags: [] });
  by.im = sigStore("im", calls, { canEdit: false });
  assert.equal(routeSignals(new Map(), by).canEdit, false);
  by.im = sigStore("im", calls, { ready: false });
  assert.equal(routeSignals(new Map(), by).ready, false);
});

test("checksInSourceColumns makes '+' on a store column add an open check", async () => {
  const calls = [];
  const base = { ...stub("tdo", calls), onAdd: async (c, t) => { calls.push([c, t]); return null; } };
  const w = checksInSourceColumns(base);
  assert.equal(w.canEdit, true);
  assert.equal(w.onChange, base.onChange);
  assert.equal(await w.onAdd(col("src_tdo"), "x"), null);
  const g = { ...col("grp:a"), auditGroup: "a" };
  await w.onAdd(g, "y");
  assert.deepEqual(calls[0], [{ ...col("src_tdo"), auditStatus: "open" }, "x"]);
  assert.equal(calls[1][0], g);
  assert.equal(checksInSourceColumns(undefined), undefined);
});

test("All: copies of one check in one column collapse to one card, and its actions reach every copy", async () => {
  const chk = (id, column, title, tag) => ({ ...item(id, `audit:${id}`, column), title, tag, audit: { id } });
  const m = model([col("audit:error")], [
    chk("1", "audit:error", "Unsub over 1%", "TDO"), chk("2", "audit:error", "unsub  over 1%", "WDO"),
    chk("3", "audit:error", "Unsub over 1%", "KOS"), chk("9", "audit:error", "Other check", "TDO"),
    item("m1", "msg:tdo:1", "src_tdo"),
  ]);
  const { model: out, members } = collapseSharedChecks(m);
  assert.deepEqual(out.items.map(i => i.id), ["1", "9", "m1"]);
  assert.equal(out.items[0].tag, null);
  assert.deepEqual(members.get("audit:1"), ["audit:1", "audit:2", "audit:3"]);
  const calls = [];
  const s = fanOutShared({ lists: {}, canEdit: true, onChange: async () => null, onAuditStatus: async (id, st) => { calls.push([id, st]); return null; } }, members);
  assert.equal(await s.onAuditStatus(1, "passed"), null);
  assert.deepEqual(calls, [[1, "passed"], [2, "passed"], [3, "passed"]]);
});
