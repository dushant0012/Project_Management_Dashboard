import type { HubColumn, HubItem, HubModel, HubSubtasks } from "../ops_health/HealthHub";
import type { EmailAuditPage } from "../../store/merchandisingApi";
import type { HealthAuditStatus, HealthDetail } from "../../types/opsHealth";
import type { Signals, SignalStore } from "../task_template/views/signals";
import type { DetailRow } from "./MessageDetailModal";

export type EmailSourceKey = "tdo" | "wdo" | "kos" | "im" | "klaviyo";

export const EMAIL_SOURCES: readonly { key: EmailSourceKey; label: string; page: EmailAuditPage; color: string }[] = [
  { key: "tdo", label: "TDO", page: "email-tdo", color: "#10B981" },
  { key: "wdo", label: "WDO", page: "email-wdo", color: "#06B6D4" },
  { key: "kos", label: "KOS", page: "email-kos", color: "#F59E0B" },
  { key: "im", label: "IM", page: "email-im", color: "#8B5CF6" },
  { key: "klaviyo", label: "Klaviyo", page: "email-klaviyo", color: "#6366F1" },
];

export function emailSourceOf(value: string): EmailSourceKey | null {
  return EMAIL_SOURCES.find(s => s.key === value)?.key ?? null;
}

const AUDIT_ORDER: HealthAuditStatus[] = ["error", "warning", "passed", "open"];

export function emptyEmailModel(): HubModel {
  return {
    overall: "OK", headline: "", checksNote: "",
    summary: "No messages or checks yet. Checks you add in Audit Template appear here.",
    nums: [], bots: [], columns: [], items: [], checks: [], sections: [],
  };
}

type ColumnOwner = Map<string, Partial<Record<EmailSourceKey, HubColumn>>>;

const titleNorm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

export function mergeSourceBoards(
  boards: { key: EmailSourceKey; label: string; model: HubModel }[],
): { model: HubModel; owner: Map<string, EmailSourceKey>; columnOwner: ColumnOwner } {
  const seen = new Map<string, HubColumn>();
  const groupKey = new Map<string, string>();
  const items: HubItem[] = [];
  const owner = new Map<string, EmailSourceKey>();
  const columnOwner: ColumnOwner = new Map();
  for (const b of boards) {
    // Status and source columns share a key across sources; group columns made per board merge by title.
    const remap = new Map<string, string>();
    for (const c of b.model.columns) {
      let key = c.key;
      // Store columns (src_*) are never title-merged, even when a list is titled like a store.
      if (c.auditGroup && !c.auditStatus && !c.key.startsWith("src_")) {
        const t = titleNorm(c.title);
        key = groupKey.get(t) ?? c.key;
        groupKey.set(t, key);
      }
      remap.set(c.key, key);
      if (!seen.has(key)) seen.set(key, c);
      const o = columnOwner.get(key) ?? {};
      if (!o[b.key]) o[b.key] = c;
      columnOwner.set(key, o);
    }
    for (const it of b.model.items) {
      items.push({ ...it, column: remap.get(it.column) ?? it.column, tag: b.label });
      owner.set(it.key ?? it.id, b.key);
    }
  }
  // Source columns first (EMAIL_SOURCES order), then the audit's status columns, then the groups as first seen.
  const all = [...seen.values()];
  const sources = EMAIL_SOURCES.map(s => seen.get(`src_${s.key}`)).filter((c): c is HubColumn => !!c);
  const audit = AUDIT_ORDER.flatMap(st => all.filter(c => c.auditStatus === st && !sources.includes(c)));
  const rest = all.filter(c => !sources.includes(c) && !audit.includes(c));
  const columns = [...sources, ...audit, ...rest];
  const model: HubModel = { ...emptyEmailModel(), columns, items, nativeColumnCount: sources.length };
  return { model, owner, columnOwner };
}

const STALE = "Refresh and try again.";

export function routeSubtasks(
  owner: Map<string, EmailSourceKey>,
  bySource: Partial<Record<EmailSourceKey, HubSubtasks>>,
  columnOwner: ColumnOwner,
): HubSubtasks | undefined {
  if (!EMAIL_SOURCES.every(s => bySource[s.key])) return undefined;
  const to = (key: string) => { const s = owner.get(key); return s ? bySource[s] : undefined; };
  // An unknown owner is an error text; a handler's own null means success and must pass through.
  const run = (key: string, call: (h: HubSubtasks) => Promise<string | null> | undefined): Promise<string | null> => {
    const h = to(key);
    return (h && call(h)) || Promise.resolve(STALE);
  };
  const all = EMAIL_SOURCES.map(s => bySource[s.key]!);
  // Calls each source that owns this column, one after another, with that source's own column; the first error wins.
  const fan = async (column: HubColumn, call: (h: HubSubtasks, own: HubColumn) => Promise<string | null> | undefined): Promise<string | null> => {
    const mapped = columnOwner.get(column.key);
    const targets = EMAIL_SOURCES.filter(s => mapped?.[s.key]);
    if (!targets.length) return STALE;
    let first: string | null = null;
    for (const s of targets) {
      // A missing handler is an error text; a handler's own null means success.
      const r = await call(bySource[s.key]!, mapped![s.key]!);
      const err = r === undefined ? STALE : r;
      if (err && first === null) first = err;
    }
    return first;
  };
  return {
    lists: Object.assign({}, ...all.map(a => a.lists)),
    canEdit: all.every(a => a.canEdit),
    onChange: (key, next) => run(key, h => h.onChange(key, next)),
    onRename: (key, title) => run(key, h => h.onRename?.(key, title)),
    onLevel: (key, level) => run(key, h => h.onLevel?.(key, level)),
    onRemove: item => run(item.key ?? item.id, h => h.onRemove?.(item)),
    onAuditStatus: (id, status) => run(`audit:${id}`, h => h.onAuditStatus?.(id, status)),
    onAuditSignals: (id, next, previous) => run(`audit:${id}`, h => h.onAuditSignals?.(id, next, previous)),
    onAdd: (column, title) => fan(column, (h, own) => h.onAdd?.(own, title)),
    onAddGroup: async (name, color) => {
      let first: Awaited<ReturnType<NonNullable<HubSubtasks["onAddGroup"]>>> | undefined;
      for (const h of all) {
        const g = await h.onAddGroup?.(name, color);
        if (g && !first) first = g;
      }
      if (!first) throw new Error(STALE);
      return first;
    },
    onRemoveColumn: column => fan(column, (h, own) => h.onRemoveColumn?.(own)),
  };
}

const EMPTY_SIGNALS: Signals = { light: "", flags: [], stage: "", tags: [] };

/** The Email page's signals as one store: each key goes to the source board that owns it. */
export function routeSignals(owner: Map<string, EmailSourceKey>, bySource: Record<EmailSourceKey, SignalStore>): SignalStore {
  const all = EMAIL_SOURCES.map(s => bySource[s.key]);
  return {
    ready: all.every(a => a.ready),
    canEdit: all.every(a => a.canEdit),
    get: key => { const s = owner.get(key); return s ? bySource[s].get(key) : EMPTY_SIGNALS; },
    change: (key, next) => { const s = owner.get(key); return s ? bySource[s].change(key, next) : Promise.resolve(STALE); },
  };
}

// ---------------------------------------------------------------- the message board

/** Which source a row belongs to: Klaviyo API rows are Klaviyo, store-sheet rows carry their store key. */
export function emailSourceOfRow(row: DetailRow): EmailSourceKey | null {
  const src = (row.source || "").trim().toLowerCase();
  return src === "klaviyo api" ? "klaviyo" : src === "klaviyo" ? null : emailSourceOf(src);
}

// Same formula as messageDetailKey in MessageDetailModal.tsx (the source of truth; a .tsx value can't be loaded by node --test).
const detailKey = (row: DetailRow) =>
  JSON.stringify([row.source || "", row.attribute_name || "", row.message_name || row.title, row.message_type || "", row.campaign_send_date || row.scheduled_date || ""]);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// Group rows' type, dates and title follow the date window, so they are keyed by their normalized name alone.
const keyJson = (source: EmailSourceKey, row: DetailRow) =>
  Array.isArray(row.children) ? JSON.stringify([source, "group", norm(row.attribute_name || row.title || "")]) : detailKey(row);

/** msg:<source>:<8 hex digits of the 32-bit FNV-1a of the message's key>. */
export function messageItemKey(source: EmailSourceKey, row: DetailRow): string {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(keyJson(source, row))) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return `msg:${source}:${h.toString(16).padStart(8, "0")}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (value?: string | null): string => {
  const text = (value || "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  return m && MONTHS[Number(m[2]) - 1] ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : text;
};
const has = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);
const num = (n: number) => n.toLocaleString("en-US");
const money = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const pct = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;

function messageCard(source: { key: EmailSourceKey; label: string }, row: DetailRow, id: string, onOpen?: (row: DetailRow) => void): HubItem {
  const type = row.message_type || "Message";
  const status = row.status || "\u2014";
  const chips: [number | null | undefined, (n: number) => string][] = [
    [row.delivered, n => `${num(n)} delivered`], [row.open_rate_pct, n => `${pct(n)} open`],
    [row.click_rate_pct, n => `${pct(n)} click`], [row.unsubscribe_rate_pct, n => `${pct(n)} unsub`],
    [row.revenue_generated, n => `$${money(n)} revenue`], [row.bounced, n => `${num(n)} bounced`],
    [row.spam_complaints, n => `${num(n)} spam`], [row.skipped_sends, n => `${num(n)} skipped`],
  ];
  const metrics: [string, number | null | undefined, (n: number) => string][] = [
    ["Delivered", row.delivered, num], ["Opened", row.opened, num], ["Clicked", row.clicked, num],
    ["Open rate", row.open_rate_pct, pct], ["Click rate", row.click_rate_pct, pct],
    ["Unsubscribed", row.unsubscribed, num], ["Unsubscribe rate", row.unsubscribe_rate_pct, pct],
    ["Revenue", row.revenue_generated, n => `$${money(n)}`], ["Orders", row.orders_driven, num], ["AOV", row.aov, n => `$${money(n)}`],
    ["Bounced", row.bounced, num], ["Spam complaints", row.spam_complaints, num], ["Skipped sends", row.skipped_sends, num],
  ];
  const detail: HealthDetail = {
    title: row.title, subtitle: `${source.label} \u00b7 ${type} \u00b7 ${status}`, status: null,
    fields: metrics.filter(([, v]) => has(v)).map(([label, v, f]) => ({ label, value: f(v as number), note: null, url: null })),
    more: 0, note: null, table: null, link: null,
  };
  return {
    id, key: id, level: "OK", column: `src_${source.key}`, title: row.title, tag: null,
    age: shortDate(row.campaign_send_date || row.scheduled_date || row.last_date),
    what: `${type} \u00b7 ${status}`,
    tags: chips.filter(([v]) => has(v) && v > 0).map(([v, f]) => ({ text: f(v as number), tone: "neutral" as const })),
    detail,
    ignoreNameClash: true,
    ...(onOpen ? { openProduct: () => onOpen(row), openLabel: "Open message" } : {}),
  };
}

/** One source's message board: a single column holding a card per message of that source. */
export function sourceBoardModel(source: EmailSourceKey, rows: DetailRow[], onOpen?: (row: DetailRow) => void): HubModel {
  const src = EMAIL_SOURCES.find(s => s.key === source)!;
  const used = new Map<string, number>();
  const unique = (base: string) => { const n = (used.get(base) ?? 0) + 1; used.set(base, n); return n === 1 ? base : `${base}-${n}`; };
  return {
    ...emptyEmailModel(),
    columns: [{ key: `src_${source}`, title: src.label, hint: `Messages from ${src.label}`, ok: "No messages", tone: "info", color: src.color }],
    items: rows.filter(r => emailSourceOfRow(r) === source).map(r => messageCard(src, r, unique(messageItemKey(source, r)), onOpen)),
    nativeColumnCount: 1,
  };
}

// ---------------------------------------------------------------- "+" on a store column

/** "+" on a store column adds an open check; every other column behaves as before. */
export function checksInSourceColumns(subtasks: HubSubtasks | undefined): HubSubtasks | undefined {
  if (!subtasks) return undefined;
  const onAdd = subtasks.onAdd;
  return {
    ...subtasks,
    onAdd: onAdd && ((column, title) => onAdd(column.key.startsWith("src_") ? { ...column, auditStatus: "open" } : column, title)),
  };
}

// ---------------------------------------------------------------- "All": one card per shared check

const sharedKey = (it: HubItem) => `${it.column}\u0000${it.title.trim().toLowerCase().replace(/\s+/g, " ")}`;

/** In "All", the five stores' copies of one check in one column show as a single card; `members` lists every copy's key. */
export function collapseSharedChecks(model: HubModel): { model: HubModel; members: Map<string, string[]> } {
  const firstOf = new Map<string, HubItem>();
  const members = new Map<string, string[]>();
  const items: HubItem[] = [];
  for (const it of model.items) {
    const key = it.key ?? it.id;
    if (!it.audit) { items.push(it); continue; }
    const k = sharedKey(it);
    const first = firstOf.get(k);
    if (first) { members.get(first.key ?? first.id)!.push(key); continue; }
    const card = { ...it, tag: null };
    firstOf.set(k, card);
    members.set(key, [key]);
    items.push(card);
  }
  return { model: { ...model, items }, members };
}

/** Runs a shared card's action on every store's copy; the first error wins. */
export function fanOutShared(subtasks: HubSubtasks | undefined, members: Map<string, string[]>): HubSubtasks | undefined {
  if (!subtasks) return undefined;
  const keys = (key: string) => members.get(key) ?? [key];
  const id = (key: string) => Number(key.replace(/^audit:/, ""));
  const each = async (key: string, call: (k: string) => Promise<string | null> | undefined) => {
    let first: string | null = null;
    for (const k of keys(key)) { const r = (await call(k)) ?? null; if (r && first === null) first = r; }
    return first;
  };
  const s = subtasks;
  return {
    ...s,
    onChange: (key, next) => each(key, k => s.onChange(k, next)),
    onRename: s.onRename && ((key, title) => each(key, k => s.onRename!(k, title))),
    onRemove: s.onRemove && (item => each(item.key ?? item.id, k => s.onRemove!({ ...item, id: k, key: k, audit: item.audit && { ...item.audit, id: id(k) } }))),
    onAuditStatus: s.onAuditStatus && ((aid, status) => each(`audit:${aid}`, k => s.onAuditStatus!(id(k), status))),
    onAuditSignals: s.onAuditSignals && ((aid, next, prev) => each(`audit:${aid}`, k => s.onAuditSignals!(id(k), next, prev))),
  };
}
