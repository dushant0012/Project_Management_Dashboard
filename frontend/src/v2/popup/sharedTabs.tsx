/**
 * Two tabs every v2 pop-up gets (a page can bring its own instead):
 * - Work: who did what on this record, when, how, what happened and how many.
 *   It also feeds the page's "Work done" view.
 * - Analytics: each number against the previous period and against the other
 *   records on the page (median, rank, where it sits from lowest to highest).
 */
import { BarChart3, ClipboardList, Trash2 } from "lucide-react";
import { useState } from "react";
import { useAddWorkMutation, useDeleteWorkMutation, useGetWorkQuery } from "../api/v2Api";
import type { FieldDef, TreeRow } from "../types";
import { formatValue } from "../ui/format";
import type { PopupContext, PopupTab } from "./Popup";

const HOW = ["Email", "Phone", "WhatsApp", "Instagram", "SMS", "In person", "In the store admin", "Bot"];
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

function WorkLog({ page, row }: PopupContext) {
  const { data, isLoading } = useGetWorkQuery({ page, row: row.id });
  const [add, { isLoading: saving }] = useAddWorkMutation();
  const [remove] = useDeleteWorkMutation();
  const [what, setWhat] = useState("");
  const [how, setHow] = useState("");
  const [outcome, setOutcome] = useState("");
  const [qty, setQty] = useState("");
  const [on, setOn] = useState(today);
  const [error, setError] = useState("");
  const list = data?.work ?? [];
  const total = list.reduce((a, w) => a + (w.qty ?? 1), 0);

  const save = async () => {
    if (!what.trim()) return setError("Say what was done.");
    setError("");
    try {
      await add({ page, row: row.id, data: { what, how, outcome, qty: qty ? Number(qty) : null, occurred_on: on, row_title: row.title } }).unwrap();
      setWhat("");
      setOutcome("");
      setQty("");
    } catch (e) {
      setError((e as { data?: { detail?: string } })?.data?.detail || "Couldn't save.");
    }
  };

  const input = "h-9 rounded-lg border border-dark-border bg-dark-bg px-2.5 text-[13px] text-dark-text outline-none focus:border-dark-accent/60";
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
        <div className="mb-2 flex items-center gap-2 text-xs font-bold text-dark-text"><ClipboardList size={14} className="text-dark-text3" /> Log work on this</div>
        <input value={what} onChange={(e) => setWhat(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} placeholder="What was done (e.g. called the vendor, rewrote the title, sent 6 styles)" className={`${input} w-full`} maxLength={1000} />
        <div className="mt-2 grid gap-2 sm:grid-cols-4">
          <select value={how} onChange={(e) => setHow(e.target.value)} className={input} aria-label="How">
            <option value="">How?</option>
            {HOW.map((h) => <option key={h}>{h}</option>)}
          </select>
          <input value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="What happened" className={input} />
          <input value={qty} onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ""))} placeholder="How many" inputMode="numeric" className={input} />
          <input type="date" value={on} onChange={(e) => setOn(e.target.value)} className={input} aria-label="Date" />
        </div>
        {error && <p className="mt-1 text-[12px] text-red-600 dark:text-red-300">{error}</p>}
        <div className="mt-2 flex justify-end">
          <button type="button" disabled={saving} onClick={() => void save()} className="btn-primary h-8">{saving ? "Saving…" : "Add to work log"}</button>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
        <div className="border-b border-dark-border px-4 py-2.5 text-xs font-bold text-dark-text">Work log{list.length ? ` · ${list.length} entries · ${total} done` : ""}</div>
        {isLoading ? (
          <p className="p-4 text-sm text-dark-text3">Loading…</p>
        ) : list.length === 0 ? (
          <p className="p-4 text-[13px] text-dark-text3">Nothing logged yet. Bots log here too when they work on it.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-left text-[11px] uppercase tracking-wide text-dark-text3">
                <tr><th className="px-4 py-2 font-semibold">When</th><th className="px-2 font-semibold">Who</th><th className="px-2 font-semibold">How</th><th className="px-2 font-semibold">What</th><th className="px-2 font-semibold">Result</th><th className="px-2 text-right font-semibold">#</th><th /></tr>
              </thead>
              <tbody>
                {list.map((w) => (
                  <tr key={w.id} className="border-t border-dark-border align-top">
                    <td className="whitespace-nowrap px-4 py-2 text-dark-text2">{w.occurred_on}</td>
                    <td className="px-2 py-2 text-dark-text">{w.who}</td>
                    <td className="px-2 py-2 text-dark-text2">{w.how || "–"}</td>
                    <td className="px-2 py-2 text-dark-text">{w.what}</td>
                    <td className="px-2 py-2 text-dark-text2">{w.outcome || "–"}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-dark-text">{w.qty ?? ""}</td>
                    <td className="px-2 py-2"><button type="button" onClick={() => void remove({ page, row: row.id, id: w.id })} className="text-dark-text3 hover:text-red-600" title="Remove (only who logged it, or an admin)"><Trash2 size={13} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

const NUMERIC = new Set(["number", "percent", "currency"]);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function Compare({ row, fields, extras }: PopupContext) {
  // Compare like with like: rows in the same group (e.g. flows with flows), not the page as a whole.
  const rows = ((extras.rows as TreeRow[] | undefined) ?? []).filter((r) => r.id !== row.id && (!row.group || r.group === row.group) && !r.parent_id === !row.parent_id);
  const list = fields.filter((f: FieldDef) => NUMERIC.has(f.type) && num(row.fields[f.key]) !== null).slice(0, 12);
  if (!list.length) return <p className="text-sm text-dark-text3">No numbers to compare for this one.</p>;
  return (
    <div className="space-y-3">
      <p className="flex items-center gap-1.5 text-[12px] text-dark-text3"><BarChart3 size={13} /> Each number against last period and against the other {rows.length.toLocaleString()} on this page.</p>
      <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
        {list.map((f) => {
          const v = num(row.fields[f.key])!;
          const prev = num(row.prev?.[f.key]);
          const others = rows.map((r) => num(r.fields[f.key])).filter((x): x is number => x !== null).sort((a, b) => a - b);
          const median = others.length ? others[Math.floor(others.length / 2)] : null;
          const below = others.filter((x) => x < v).length;
          const pct = others.length ? Math.round((below / others.length) * 100) : null;
          const lo = others.length ? Math.min(others[0], v) : v;
          const hi = others.length ? Math.max(others[others.length - 1], v) : v;
          const pos = hi > lo ? ((v - lo) / (hi - lo)) * 100 : 50;
          const medPos = median !== null && hi > lo ? ((median - lo) / (hi - lo)) * 100 : null;
          const change = prev !== null && prev !== 0 ? ((v - prev) / Math.abs(prev)) * 100 : null;
          return (
            <div key={f.key} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-3 border-t border-dark-border px-4 py-2.5 first:border-0">
              <div className="min-w-0">
                <div className="truncate text-[12px] text-dark-text3" title={f.description}>{f.label}</div>
                <div className="text-[15px] font-bold tabular-nums text-dark-text">{formatValue(f.type, v)}</div>
              </div>
              <div className="text-[12px] tabular-nums">
                {change !== null ? (
                  <span className={change >= 0 ? "text-emerald-600 dark:text-emerald-300" : "text-red-600 dark:text-red-300"}>{change >= 0 ? "▲" : "▼"} {Math.abs(change).toFixed(0)}%</span>
                ) : <span className="text-dark-text3">–</span>}
                <div className="text-[11px] text-dark-text3">{prev !== null ? `was ${formatValue(f.type, prev)}` : "no last period"}</div>
              </div>
              <div>
                <div className="relative h-2 rounded-full bg-dark-bg3">
                  {medPos !== null && <span className="absolute top-[-3px] h-[14px] w-px bg-dark-text3" style={{ left: `${medPos}%` }} title="Median" />}
                  <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-indigo-500 shadow" style={{ left: `${pos}%` }} />
                </div>
                <div className="mt-1 flex justify-between text-[11px] text-dark-text3">
                  <span>{median !== null ? `median ${formatValue(f.type, median, { compact: true })}` : ""}</span>
                  <span>{pct !== null ? `higher than ${pct}%` : ""}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const workLogTab: PopupTab = { key: "work", label: "Work", render: (ctx) => <WorkLog {...ctx} /> };
export const compareTab: PopupTab = { key: "analytics", label: "Analytics", render: (ctx) => <Compare {...ctx} /> };

/** A page's own tabs plus Analytics and Work, unless it brings its own. */
export function withSharedTabs(tabs: PopupTab[]): PopupTab[] {
  const has = (k: string) => tabs.some((t) => t.key === k);
  return [...tabs, ...(has("analytics") ? [] : [compareTab]), ...(has("work") ? [] : [workLogTab])];
}
