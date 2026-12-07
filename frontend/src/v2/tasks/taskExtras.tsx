/**
 * Extras for a page's task views:
 * - StatusLookDialog: rename the status columns for this page only, with a
 *   colour and an emoji ("this doesn't have to be standard all the time").
 * - WorkDoneView: what people and bots reported doing on the page's tasks
 *   (the task pop-up's Report tab), per person per day, plus the latest reports.
 */
import { ExternalLink, X } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useGetWorkDoneQuery } from "../api/v2Api";
import type { TaskStatusLook } from "../types";
import { SWATCHES } from "../ui/look";

const EMOJIS = ["", "📝", "⏳", "🚧", "👀", "⛔", "✅", "🔥", "⭐", "💬", "📦", "🤖"];

export function StatusLookDialog({ columns, value, onSave, onClose }: {
  columns: { key: string; label: string; color: string }[];
  value: Record<string, TaskStatusLook>;
  onSave: (next: Record<string, TaskStatusLook>) => Promise<unknown>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, TaskStatusLook>>(() => ({ ...value }));
  const [saving, setSaving] = useState(false);
  const set = (k: string, patch: TaskStatusLook) => setDraft({ ...draft, [k]: { ...draft[k], ...patch } });
  return createPortal(
    <div className="fixed inset-0 z-[10050] grid place-items-center bg-black/30 p-4" onMouseDown={onClose}>
      <div className="w-[min(520px,96vw)] rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Edit statuses">
        <header className="flex items-center border-b border-dark-border px-5 py-3">
          <div className="flex-1">
            <h2 className="text-[17px] font-semibold text-dark-text">Edit statuses</h2>
            <p className="text-[15px] text-dark-text3">Name, colour and emoji for this page only.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1.5 text-dark-text3 hover:bg-dark-bg3" aria-label="Close"><X size={16} /></button>
        </header>
        <ul className="max-h-[60vh] space-y-3 overflow-y-auto p-5">
          {columns.map((c) => {
            const d = draft[c.key] ?? {};
            return (
              <li key={c.key} className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <select value={d.emoji ?? ""} onChange={(e) => set(c.key, { emoji: e.target.value })} className="input-field h-8 w-14 px-1 text-center" aria-label="Emoji">
                    {EMOJIS.map((x) => <option key={x} value={x}>{x || "–"}</option>)}
                  </select>
                  <input value={d.label ?? ""} onChange={(e) => set(c.key, { label: e.target.value })} placeholder={c.label} className="input-field h-8 min-w-0 flex-1 text-[15px]" />
                  <span className="h-6 w-6 shrink-0 rounded-full" style={{ background: d.color || c.color }} />
                </div>
                <div className="flex flex-wrap gap-1 pl-16">
                  {SWATCHES.map((s) => (
                    <button key={s.value} type="button" onClick={() => set(c.key, { color: s.value })} className={`h-5 w-5 rounded-full ${d.color === s.value ? "ring-2 ring-dark-text ring-offset-1" : ""}`} style={{ background: s.value }} title={s.label} aria-label={s.label} />
                  ))}
                  <button type="button" onClick={() => set(c.key, { color: "" })} className="h-5 rounded-full border border-dashed border-dark-border px-1.5 text-[13px] text-dark-text3">default</button>
                </div>
              </li>
            );
          })}
        </ul>
        <footer className="flex justify-end gap-2 border-t border-dark-border px-5 py-3">
          <button type="button" onClick={() => setDraft({})} className="btn-secondary mr-auto h-9">Reset</button>
          <button type="button" onClick={onClose} className="btn-secondary h-9">Cancel</button>
          <button type="button" disabled={saving} onClick={() => { setSaving(true); void onSave(draft).then(onClose, () => setSaving(false)); }} className="btn-primary h-9">{saving ? "Saving…" : "Save"}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", day: "numeric" });

export function WorkDoneView({ page }: { page: string }) {
  const [days, setDays] = useState(7);
  const { data, isLoading } = useGetWorkDoneQuery({ page, days }, { refetchOnMountOrArgChange: 60 });
  if (isLoading || !data) return <p className="p-6 text-[15px] text-dark-text3">Loading…</p>;
  const total = data.people.reduce((a, p) => a + p.total, 0);
  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[15px] font-semibold text-dark-text">How much got done</h3>
        <span className="text-[15px] text-dark-text3">From the Report tab of each task. People and bots report what they did and how many.</span>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="ml-auto h-8 rounded-lg border border-dark-border bg-dark-bg px-2 text-[15px] text-dark-text2">
          <option value={7}>Last 7 days</option>
          <option value={14}>Last 14 days</option>
          <option value={30}>Last 30 days</option>
        </select>
      </div>
      {data.people.length === 0 ? (
        <p className="rounded-xl bg-dark-bg px-4 py-8 text-center text-[15px] text-dark-text3">Nothing reported yet. Open a task → Report, and say what was done and how many (for example, 3 blogs).</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border border-dark-border">
            <table className="w-full text-[15px] tabular-nums">
              <thead className="bg-dark-bg text-[13px] text-dark-text3">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">Who</th>
                  {data.days.map((d) => <th key={d} className="px-2 py-2 text-center font-normal">{day(d)}</th>)}
                  <th className="border-l border-dark-border px-3 py-2 text-right font-semibold">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((p) => (
                  <tr key={p.name} className="border-t border-dark-border">
                    <td className="px-3 py-2 font-medium text-dark-text">{p.name}</td>
                    {data.days.map((d) => {
                      const n = p.by_day[d] ?? 0;
                      return <td key={d} className="px-2 py-2 text-center">{n ? <span className="inline-block min-w-[24px] rounded-md bg-indigo-500/10 px-1.5 font-semibold text-indigo-700 dark:text-indigo-300">{n}</span> : <span className="text-dark-text3">·</span>}</td>;
                    })}
                    <td className="border-l border-dark-border px-3 py-2 text-right font-bold text-dark-text">{p.total}</td>
                  </tr>
                ))}
                <tr className="border-t border-dark-border bg-dark-bg font-semibold text-dark-text">
                  <td className="px-3 py-2">Everyone</td>
                  {data.days.map((d) => <td key={d} className="px-2 py-2 text-center">{data.people.reduce((a, p) => a + (p.by_day[d] ?? 0), 0) || ""}</td>)}
                  <td className="border-l border-dark-border px-3 py-2 text-right">{total}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div>
            <div className="mb-1 text-[13px] font-bold uppercase tracking-wide text-dark-text3">Latest reports</div>
            <ul className="divide-y divide-dark-border rounded-xl border border-dark-border">
              {data.reports.slice(0, 30).map((r) => (
                <li key={r.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2 text-[15px]">
                  <span className="w-20 shrink-0 text-dark-text3">{day(r.report_date)}</span>
                  <span className="w-28 shrink-0 font-medium text-dark-text">{r.actor_name}</span>
                  <span className="min-w-0 flex-1 text-dark-text2">
                    {r.work_done}
                    {r.quantity ? <b className="ml-1 text-dark-text">× {r.quantity}</b> : null}
                    <span className="block text-[13px] text-dark-text3">{r.task}{r.blockers ? ` · Held up: ${r.blockers}` : ""}</span>
                  </span>
                  {r.proof_url && <a href={r.proof_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[15px] text-dark-accent">Proof <ExternalLink size={11} /></a>}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
