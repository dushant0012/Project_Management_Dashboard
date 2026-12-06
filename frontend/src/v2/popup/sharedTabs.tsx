/**
 * Two tabs every v2 pop-up gets (a page can bring its own instead):
 * - Work: who did what on this record, when, how, what happened and how many.
 *   It also feeds the page's "Work done" view.
 * - Analytics: each number against the previous period and against the other
 *   records on the page (median, rank, where it sits from lowest to highest).
 */
import { ClipboardList, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useAddWorkMutation, useDeleteWorkMutation, useGetSeriesQuery, useGetWorkQuery } from "../api/v2Api";
import type { FieldDef, SeriesData, TreeRow } from "../types";
import { formatDate, formatValue } from "../ui/format";
import type { PopupContext, PopupTab } from "./Popup";
import { OverviewSwitches } from "../ui/columnTools";
import { Segmented } from "../ui/Controls";
import { CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const HOW = ["Email", "Phone", "WhatsApp", "Instagram", "SMS", "In person", "In the store admin", "Bot"];
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

/** The work log. part="form": one line to log work. part="log": the list (lives in Activity). */
export function WorkLog({ page, row, part }: PopupContext & { part?: "form" | "log" }) {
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

  const input = "h-9 rounded-lg border border-dark-border bg-dark-bg px-2.5 text-[15px] text-dark-text outline-none focus:border-dark-accent/60";
  return (
    <div className="space-y-3">
      {part !== "log" && (
        <div>
          {/* Log work: everything on one line. */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex shrink-0 items-center gap-1.5 text-[13px] font-bold text-dark-text"><ClipboardList size={14} className="text-dark-text3" /> Log work</span>
            <input value={what} onChange={(e) => setWhat(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} placeholder="What was done" className={`${input} min-w-[200px] flex-[3]`} maxLength={1000} />
            <select value={how} onChange={(e) => setHow(e.target.value)} className={`${input} w-[120px]`} aria-label="How">
              <option value="">How?</option>
              {HOW.map((h) => <option key={h}>{h}</option>)}
            </select>
            <input value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="What happened" className={`${input} min-w-[140px] flex-[2]`} />
            <input value={qty} onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ""))} placeholder="#" inputMode="numeric" className={`${input} w-16`} aria-label="How many" />
            <input type="date" value={on} onChange={(e) => setOn(e.target.value)} className={`${input} w-[140px]`} aria-label="Date" />
            <button type="button" disabled={saving} onClick={() => void save()} className="btn-primary h-9 shrink-0">{saving ? "Saving…" : "Add"}</button>
          </div>
          {error && <p className="mt-1 text-[15px] text-red-600 dark:text-red-300">{error}</p>}
        </div>
      )}
      {part !== "form" && <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
        <div className="border-b border-dark-border px-4 py-2.5 text-[13px] font-bold text-dark-text">Work log{list.length ? ` · ${list.length} entries · ${total} done` : ""}</div>
        {isLoading ? (
          <p className="p-4 text-[15px] text-dark-text3">Loading…</p>
        ) : list.length === 0 ? (
          <p className="p-4 text-[15px] text-dark-text3">Nothing logged yet. Bots log here too when they work on it.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[15px]">
              <thead className="text-left text-[13px] uppercase tracking-wide text-dark-text3">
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
      </div>}
    </div>
  );
}

const NUMERIC = new Set(["number", "percent", "currency"]);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

type Stat = { f: FieldDef; v: number; prev: number | null; change: number | null; median: number | null; pct: number | null; pos: number; medPos: number | null; total: number; share: number | null; ranked: number[] };
type AnalyticsView = "list" | "lines" | "all-lines" | "pie" | "cards";
const VIEW_KEY = "v2:popup-analytics-view";
const PIE_THIS = "#6366f1";
const PIE_REST = "#e2e8f0";

function stats(row: TreeRow, fields: FieldDef[], rows: TreeRow[]): Stat[] {
  return fields
    .filter((f: FieldDef) => NUMERIC.has(f.type) && num(row.fields[f.key]) !== null)
    .slice(0, 12)
    .map((f) => {
      const v = num(row.fields[f.key])!;
      const prev = num(row.prev?.[f.key]);
      const others = rows.map((r) => num(r.fields[f.key])).filter((x): x is number => x !== null).sort((a, b) => a - b);
      const median = others.length ? others[Math.floor(others.length / 2)] : null;
      const pct = others.length ? Math.round((others.filter((x) => x < v).length / others.length) * 100) : null;
      const lo = others.length ? Math.min(others[0], v) : v;
      const hi = others.length ? Math.max(others[others.length - 1], v) : v;
      const total = others.reduce((a, x) => a + x, 0) + v;
      return {
        f, v, prev, median, pct, total,
        change: prev !== null && prev !== 0 ? ((v - prev) / Math.abs(prev)) * 100 : null,
        pos: hi > lo ? ((v - lo) / (hi - lo)) * 100 : 50,
        medPos: median !== null && hi > lo ? ((median - lo) / (hi - lo)) * 100 : null,
        share: f.type !== "percent" && total > 0 && v >= 0 ? (v / total) * 100 : null,
        ranked: [...others, v].sort((x, y) => y - x),
      };
    });
}

function ChangeText({ s }: { s: Stat }) {
  return s.change !== null ? (
    <span className={s.change >= 0 ? "text-emerald-600 dark:text-emerald-300" : "text-red-600 dark:text-red-300"}>{s.change >= 0 ? "▲" : "▼"} {Math.abs(s.change).toFixed(0)}%</span>
  ) : <span className="text-dark-text3">–</span>;
}

function ListView({ list, page }: { list: Stat[]; page: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
      {list.map((s) => (
        <div key={s.f.key} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-3 border-t border-dark-border px-4 py-2.5 first:border-0">
          <div className="min-w-0">
            <div className="truncate text-[15px] text-dark-text3" title={s.f.description}>{s.f.label}</div>
            <div className="text-[17px] font-bold tabular-nums text-dark-text">{formatValue(s.f.type, s.v)}</div>
          </div>
          <div className="text-[15px] tabular-nums">
            <ChangeText s={s} />
            <div className="text-[13px] text-dark-text3">{s.prev !== null ? `was ${formatValue(s.f.type, s.prev)}` : "no last period"}</div>
          </div>
          <div>
            <div className="relative h-2 rounded-full bg-dark-bg3">
              {s.medPos !== null && <span className="absolute top-[-3px] h-[14px] w-px bg-dark-text3" style={{ left: `${s.medPos}%` }} title="Median" />}
              <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-indigo-500 shadow" style={{ left: `${s.pos}%` }} />
            </div>
            <div className="mt-1 flex justify-between text-[13px] text-dark-text3">
              <span>{s.median !== null ? `median ${formatValue(s.f.type, s.median, { compact: true })}` : ""}</span>
              <span>{s.pct !== null ? `higher than ${s.pct}%` : ""}</span>
            </div>
          </div>
          <OverviewSwitches page={page} fieldKey={s.f.key} />
        </div>
      ))}
    </div>
  );
}

type Against = "average" | "last";
/** Numbers where less is better (unsubscribes, bounces, returns…). */
const lowerIsBetter = (f: FieldDef) => /unsub|bounce|return|spam|complain|cost|refund|cancel/i.test(`${f.key} ${f.label}`);

/** Live day-by-day numbers from the page's own series, shaped like a row's trend. */
function trendFrom(cur: SeriesData, prev?: SeriesData): NonNullable<TreeRow["trend"]> {
  const pick = (d: SeriesData) => Object.fromEntries(d.metrics.map((m) => [m.key, d.points.map((p) => Number(p[m.key]) || 0)]));
  return { labels: cur.points.map((p) => formatDate(String(p.date))), series: pick(cur), prev: prev?.points.length ? pick(prev) : undefined };
}
const THIS_COLOR = "#6366f1";
const OTHER_COLOR = "#f59e0b";

/** The line to beat: the page average week by week, or this one's own last period. */
function against(row: TreeRow, rows: TreeRow[], key: string, mode: Against): number[] | null {
  if (mode === "last") return row.trend?.prev?.[key] ?? null;
  const all = rows.map((r) => r.trend?.series[key]).filter((x): x is number[] => Array.isArray(x));
  if (!all.length) return null;
  const n = row.trend?.series[key]?.length ?? 0;
  return Array.from({ length: n }, (_, i) => {
    const vals = all.map((x) => x[i]).filter((x) => typeof x === "number");
    return vals.length ? Math.round((vals.reduce((a, x) => a + x, 0) / vals.length) * 100) / 100 : 0;
  });
}

function lineData(row: TreeRow, other: number[] | null, key: string) {
  const mine = row.trend?.series[key] ?? [];
  return mine.map((v, i) => ({ week: row.trend!.labels[i] ?? String(i + 1), mine: v, other: other?.[i] ?? null }));
}

function Winner({ data, f, otherName }: { data: { mine: number; other: number | null }[]; f: FieldDef; otherName: string }) {
  const weeks = data.filter((d) => d.other !== null);
  if (!weeks.length) return null;
  const low = lowerIsBetter(f);
  const ahead = weeks.filter((d) => (low ? d.mine < d.other! : d.mine > d.other!)).length;
  const win = ahead * 2 >= weeks.length;
  return (
    <span className={`rounded-full px-2 py-0.5 text-[13px] font-bold ${win ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-red-500/10 text-red-700 dark:text-red-300"}`}>
      {win ? "Winning" : "Behind"} · ahead of {otherName} {ahead} of {weeks.length}
    </span>
  );
}

function AgainstSwitch({ value, onChange, canAverage }: { value: Against; onChange: (v: Against) => void; canAverage: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 text-[15px] text-dark-text3">
      Against
      <Segmented options={[...(canAverage ? [{ key: "average" as const, label: "Page average" }] : []), { key: "last" as const, label: "Last period" }]} value={canAverage ? value : "last"} onChange={onChange} />
    </span>
  );
}

const noTrend = <p className="rounded-xl border border-dashed border-dark-border p-6 text-center text-[15px] text-dark-text3">This page has no week-by-week numbers yet, so there are no lines to draw.</p>;

/** One big line chart: pick a number, see this one against the page average or its last period. */
function LinesView({ list, row, rows, page }: { list: Stat[]; row: TreeRow; rows: TreeRow[]; page: string }) {
  const canAverage = rows.some((r) => r.trend?.series);
  const withTrend = list.filter((s) => row.trend?.series[s.f.key]?.length);
  const [key, setKey] = useState(withTrend[0]?.f.key ?? "");
  const [modeState, setMode] = useState<Against>("average");
  const mode: Against = canAverage ? modeState : "last";
  if (!withTrend.length) return noTrend;
  const s = withTrend.find((x) => x.f.key === key) ?? withTrend[0];
  const otherName = mode === "average" ? "page average" : "last period";
  const data = lineData(row, against(row, rows, s.f.key, mode), s.f.key);
  return (
    <div className="space-y-3 rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        {withTrend.map((x) => (
          <button key={x.f.key} type="button" onClick={() => setKey(x.f.key)} className={`rounded-full px-3 py-1 text-[15px] font-semibold ${x.f.key === s.f.key ? "bg-indigo-500 text-white" : "bg-dark-bg3 text-dark-text2 hover:text-dark-text"}`}>{x.f.label}</button>
        ))}
        <span className="ml-auto"><AgainstSwitch value={mode} onChange={setMode} canAverage={canAverage} /></span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-[22px] font-bold tabular-nums text-dark-text">{formatValue(s.f.type, s.v)}</span>{" "}
          <span className="text-[15px] tabular-nums"><ChangeText s={s} /></span>
        </div>
        <Winner data={data} f={s.f} otherName={otherName} />
      </div>
      <div className="h-[260px]">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ left: 4, right: 12, top: 8, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#94a3b833" vertical={false} />
            <XAxis dataKey="week" fontSize={11} stroke="#94a3b8" tickLine={false} />
            <YAxis fontSize={11} stroke="#94a3b8" tickLine={false} width={56} tickFormatter={(x: number) => formatValue(s.f.type, x, { compact: true })} />
            <Tooltip formatter={(x: number, name: string) => [formatValue(s.f.type, x), name === "mine" ? "This one" : otherName]} />
            <Legend formatter={(name: string) => (name === "mine" ? "This one" : otherName.replace(/^./, (c) => c.toUpperCase()))} />
            <Line type="monotone" dataKey="mine" stroke={THIS_COLOR} strokeWidth={3} dot={{ r: 3 }} activeDot={{ r: 5 }} />
            <Line type="monotone" dataKey="other" stroke={OTHER_COLOR} strokeWidth={2} strokeDasharray="5 4" dot={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="flex justify-end"><OverviewSwitches page={page} fieldKey={s.f.key} /></div>
    </div>
  );
}

/** A small line chart for every number at once, each with who is winning. */
function AllLinesView({ list, row, rows, page }: { list: Stat[]; row: TreeRow; rows: TreeRow[]; page: string }) {
  const canAverage = rows.some((r) => r.trend?.series);
  const [modeState, setMode] = useState<Against>("average");
  const mode: Against = canAverage ? modeState : "last";
  const withTrend = list.filter((s) => row.trend?.series[s.f.key]?.length);
  if (!withTrend.length) return noTrend;
  const otherName = mode === "average" ? "page average" : "last period";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[15px] text-dark-text3">
        <span><span className="mr-1 inline-block h-0.5 w-4 align-middle" style={{ background: THIS_COLOR }} /> This one <span className="ml-3 mr-1 inline-block h-0.5 w-4 border-t-2 border-dashed align-middle" style={{ borderColor: OTHER_COLOR }} /> {otherName.replace(/^./, (c) => c.toUpperCase())}</span>
        <AgainstSwitch value={mode} onChange={setMode} canAverage={canAverage} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {withTrend.map((s) => {
          const data = lineData(row, against(row, rows, s.f.key, mode), s.f.key);
          return (
            <div key={s.f.key} className="rounded-xl border border-dark-border bg-dark-bg2 p-3 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <span className="truncate text-[15px] text-dark-text3">{s.f.label}</span>
                <span className="text-[15px] tabular-nums"><ChangeText s={s} /></span>
              </div>
              <div className="text-[20px] font-bold tabular-nums text-dark-text">{formatValue(s.f.type, s.v)}</div>
              <div className="h-[90px]">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data} margin={{ left: 0, right: 0, top: 6, bottom: 0 }}>
                    <Tooltip formatter={(x: number, name: string) => [formatValue(s.f.type, x), name === "mine" ? "This one" : otherName]} labelFormatter={(l) => String(l)} />
                    <XAxis dataKey="week" hide />
                    <YAxis hide domain={["auto", "auto"]} />
                    <Line type="monotone" dataKey="mine" stroke={THIS_COLOR} strokeWidth={2.5} dot={false} />
                    <Line type="monotone" dataKey="other" stroke={OTHER_COLOR} strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <Winner data={data} f={s.f} otherName={otherName} />
                <OverviewSwitches page={page} fieldKey={s.f.key} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Pie chart: this one's share of the page total (rates show how many it beats instead). */
function PieView({ list, page }: { list: Stat[]; page: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((s) => {
        const isShare = s.share !== null;
        const part = isShare ? s.share! : s.pct ?? 0;
        const data = [{ name: "this", value: part }, { name: "rest", value: Math.max(0, 100 - part) }];
        return (
          <div key={s.f.key} className="rounded-xl border border-dark-border bg-dark-bg2 p-3 shadow-sm">
            <div className="truncate text-[15px] font-semibold text-dark-text2">{s.f.label}</div>
            <div className="relative mx-auto h-[130px] w-[130px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={data} dataKey="value" innerRadius={42} outerRadius={60} startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false}>
                    <Cell fill={PIE_THIS} />
                    <Cell fill={PIE_REST} />
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-[17px] font-bold tabular-nums text-dark-text">{part < 1 && part > 0 ? part.toFixed(1) : Math.round(part)}%</span>
              </div>
            </div>
            <div className="text-center text-[13px] text-dark-text3">
              {isShare ? `of all ${s.f.label.toLowerCase()} on this page` : `higher than ${s.pct ?? 0}% of the others`}
            </div>
            <div className="mt-1 text-center text-[15px] font-semibold tabular-nums text-dark-text">
              {formatValue(s.f.type, s.v)}{isShare && <span className="font-normal text-dark-text3"> of {formatValue(s.f.type, s.total, { compact: true })}</span>}
            </div>
            <div className="mt-2 flex justify-center"><OverviewSwitches page={page} fieldKey={s.f.key} /></div>
          </div>
        );
      })}
    </div>
  );
}

/** Big number cards with change, rank and where it sits among the others. */
function CardsView({ list, page }: { list: Stat[]; page: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((s) => {
        const rank = s.ranked.indexOf(s.v) + 1;
        const better = s.pct === null ? null : lowerIsBetter(s.f) ? 100 - s.pct : s.pct;
        const top = better !== null && better >= 75;
        const low = better !== null && better < 25;
        return (
          <div key={s.f.key} className={`rounded-xl border bg-dark-bg2 p-4 shadow-sm ${top ? "border-emerald-400/60" : low ? "border-red-400/60" : "border-dark-border"}`}>
            <div className="flex items-start justify-between gap-2">
              <span className="truncate text-[15px] text-dark-text3">{s.f.label}</span>
              {top && <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[13px] font-bold text-emerald-700 dark:text-emerald-300">TOP</span>}
              {low && <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[13px] font-bold text-red-700 dark:text-red-300">LOW</span>}
            </div>
            <div className="mt-1 text-[24px] font-bold tabular-nums text-dark-text">{formatValue(s.f.type, s.v)}</div>
            <div className="mt-0.5 text-[15px] tabular-nums"><ChangeText s={s} /> <span className="text-dark-text3">{s.prev !== null ? `from ${formatValue(s.f.type, s.prev, { compact: true })}` : "no last period"}</span></div>
            <div className="mt-3 flex items-end gap-[2px]" title="Every record on this page, highest first; this one in colour">
              {s.ranked.slice(0, 40).map((x, i) => {
                const h = s.ranked[0] > 0 ? Math.max(3, (Math.max(0, x) / s.ranked[0]) * 28) : 3;
                return <span key={i} className={`w-full rounded-sm ${i === rank - 1 ? "bg-indigo-500" : "bg-dark-bg3"}`} style={{ height: h }} />;
              })}
            </div>
            <div className="mt-1 flex justify-between text-[13px] text-dark-text3">
              <span>#{rank} of {s.ranked.length}</span>
              <span>{s.median !== null ? `median ${formatValue(s.f.type, s.median, { compact: true })}` : ""}</span>
            </div>
            <div className="mt-2 flex justify-end"><OverviewSwitches page={page} fieldKey={s.f.key} /></div>
          </div>
        );
      })}
    </div>
  );
}

function Compare({ row: baseRow, fields, extras, page, range }: PopupContext) {
  // Rows without their own week-by-week numbers use the page's live day-by-day series: this period and the one before.
  const previous = extras.previous as { start: string; end: string } | undefined;
  const live = !baseRow.trend;
  const cur = useGetSeriesQuery({ page, row: baseRow.id, start: range.start || undefined, end: range.end || undefined }, { skip: !live });
  const prv = useGetSeriesQuery({ page, row: baseRow.id, start: previous?.start, end: previous?.end }, { skip: !live || !previous });
  const row = useMemo(() => (live && cur.data?.points.length ? { ...baseRow, trend: trendFrom(cur.data, prv.data) } : baseRow), [live, baseRow, cur.data, prv.data]);
  const [view, setView] = useState<AnalyticsView>(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      return v === "lines" || v === "all-lines" || v === "pie" || v === "cards" ? v : "lines";
    } catch {
      return "lines";
    }
  });
  const choose = (v: AnalyticsView) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  // Compare like with like: rows in the same group (e.g. flows with flows), not the page as a whole.
  const rows = ((extras.rows as TreeRow[] | undefined) ?? []).filter((r) => r.id !== row.id && (!row.group || r.group === row.group) && !r.parent_id === !row.parent_id);
  const list = stats(row, fields, rows);
  if (!list.length) return <p className="text-[15px] text-dark-text3">No numbers to compare for this one.</p>;
  // Pages without week-by-week numbers can't draw lines yet: no line views there.
  const hasTrend = list.some((x) => row.trend?.series[x.f.key]?.length);
  const shownView: AnalyticsView = !hasTrend && (view === "lines" || view === "all-lines") ? "cards" : view;
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Segmented
          options={[
            ...(hasTrend ? [{ key: "lines" as const, label: "Line chart" }, { key: "all-lines" as const, label: "All lines" }] : []),
            { key: "pie", label: "Pie chart" },
            { key: "cards", label: "Cards" },
            { key: "list", label: "List" },
          ]}
          value={shownView}
          onChange={choose}
        />
      </div>
      {shownView === "list" && <ListView list={list} page={page} />}
      {shownView === "lines" && <LinesView list={list} row={row} rows={rows} page={page} />}
      {shownView === "all-lines" && <AllLinesView list={list} row={row} rows={rows} page={page} />}
      {shownView === "pie" && <PieView list={list} page={page} />}
      {shownView === "cards" && <CardsView list={list} page={page} />}
    </div>
  );
}

export const workLogTab: PopupTab = { key: "work", label: "Work", render: (ctx) => <WorkLog {...ctx} /> };
export const compareTab: PopupTab = { key: "analytics", label: "Analytics", render: (ctx) => <Compare {...ctx} /> };

/**
 * The AI pop-up template's standard tabs after Overview: Analytics and Work
 * (a page may bring its own of either), then the page's own tabs. The pop-up
 * adds Subtasks, Checklist, Files & Sheets and Activity after these.
 */
export function withSharedTabs(tabs: PopupTab[]): PopupTab[] {
  // A page's own Analytics keeps its content, with the standard numbers (and their overview switches) under it.
  const own = tabs.find((t) => t.key === "analytics");
  const analytics: PopupTab = own
    ? { ...own, render: (ctx) => <>{own.render(ctx)}<section className="mt-6 border-t border-dark-border pt-4"><Compare {...ctx} /></section></> }
    : compareTab;
  const work = tabs.find((t) => t.key === "work") ?? workLogTab;
  return [analytics, work, ...tabs.filter((t) => t.key !== "analytics" && t.key !== "work")];
}

export const POPUP_TEMPLATE_NAME = "AI pop-up template";
