/*
 * Report tab: the person who did the work says what they did on a given day,
 * how many, with a proof link and anything that held them up (Loom review:
 * "on Sunday I did this task, this many times"). Bot run results stay in Bot runs.
 */
import { useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, CalendarDays, ClipboardList, ExternalLink, Hash, Link2, Send, Trash2, UserRound } from "lucide-react";
import { errorMessage, useAddWorkReportMutation, useDeleteWorkReportMutation, useGetWorkReportsQuery, type WorkReport } from "../../store/taskManagementApi";
import { Avatar } from "./ui";

const localToday = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const WORK_MAX = 2000;

export default function WorkReports({ taskId, notify }: { taskId: number; notify: (text: string, tone?: "ok" | "error") => void }) {
  const { data, isLoading, isError, refetch } = useGetWorkReportsQuery(taskId, { refetchOnFocus: true });
  const [addReport, { isLoading: saving }] = useAddWorkReportMutation();
  const [deleteReport] = useDeleteWorkReportMutation();
  const [date, setDate] = useState(localToday);
  const [work, setWork] = useState("");
  const [quantity, setQuantity] = useState("");
  const [proof, setProof] = useState("");
  const [blockers, setBlockers] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reports = data?.reports ?? [];
  const totals = useMemo(() => ({
    count: reports.length,
    quantity: reports.reduce((sum, r) => sum + (r.quantity ?? 0), 0),
    people: new Set(reports.map((r) => r.actor_name)).size,
    last: reports[0]?.report_date ?? null,
  }), [reports]);
  const byDay = useMemo(() => {
    const days = new Map<string, WorkReport[]>();
    for (const r of reports) days.set(r.report_date, [...(days.get(r.report_date) ?? []), r]);
    return [...days.entries()];
  }, [reports]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = work.trim();
    const link = proof.trim();
    if (!text) { setError("Say what was done"); return; }
    if (date > localToday()) { setError("The date can't be in the future"); return; }
    if (link && !/^https?:\/\//i.test(link)) { setError("The proof link must start with http:// or https://"); return; }
    const qty = quantity.trim() === "" ? null : Number(quantity);
    if (qty !== null && (!Number.isInteger(qty) || qty < 0)) { setError("Quantity must be a whole number"); return; }
    setError(null);
    try {
      await addReport({ id: taskId, report: { report_date: date, work_done: text, quantity: qty, proof_url: link || null, blockers: blockers.trim() || null } }).unwrap();
      setWork(""); setQuantity(""); setProof(""); setBlockers("");
      notify("Report added");
    } catch (err) {
      setError(errorMessage(err, "Couldn't save the report. Please try again."));
    }
  };

  const remove = (report: WorkReport) => {
    void deleteReport({ id: taskId, reportId: report.id }).unwrap().then(() => notify("Report deleted"), (err) => notify(errorMessage(err), "error"));
  };

  const field = "h-9 w-full rounded-md border border-dark-border bg-dark-bg px-3 text-[13px] text-dark-text outline-none transition-colors duration-150 placeholder:text-dark-text3 focus:border-dark-accent";
  const label = "mb-1 flex items-center gap-1.5 text-[12px] font-medium text-dark-text2";

  return (
    <div className="flex flex-col gap-5">
      <form onSubmit={(e) => void submit(e)} className="rounded-md border border-dark-border bg-dark-bg2 p-4" aria-label="Report your work">
        <div className="mb-3 flex items-center gap-2">
          <ClipboardList size={16} className="text-dark-accent" aria-hidden />
          <h3 className="text-xs font-semibold text-dark-text">Report your work</h3>
          <span className="text-[12px] text-dark-text3">Saved under your name</span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[160px_120px_1fr]">
          <label className="block"><span className={label}><CalendarDays size={13} aria-hidden />Date</span>
            <input type="date" required value={date} max={localToday()} onChange={(e) => setDate(e.target.value)} className={`${field} cursor-pointer`} /></label>
          <label className="block"><span className={label}><Hash size={13} aria-hidden />Quantity</span>
            <input type="number" inputMode="numeric" min={0} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="e.g. 12" className={field} /></label>
          <label className="block"><span className={label}><Link2 size={13} aria-hidden />Proof link <span className="font-normal text-dark-text3">(optional)</span></span>
            <input type="url" value={proof} onChange={(e) => setProof(e.target.value)} placeholder="https://… sheet, screenshot or listing" maxLength={1000} className={field} /></label>
        </div>
        <label className="mt-3 block"><span className={label}>What was done</span>
          <textarea required value={work} onChange={(e) => setWork(e.target.value)} maxLength={WORK_MAX} rows={3}
            placeholder="e.g. Called customers who ordered 1–5 times and logged replies in the sheet"
            className={`${field} h-auto resize-y py-2 leading-relaxed`} /></label>
        <label className="mt-3 block"><span className={label}><AlertTriangle size={13} aria-hidden />Blockers <span className="font-normal text-dark-text3">(optional)</span></span>
          <input value={blockers} onChange={(e) => setBlockers(e.target.value)} maxLength={1000} placeholder="Anything that stopped or slowed the work" className={field} /></label>
        {error && <p role="alert" className="tm-fielderr mt-3">{error}</p>}
        <div className="mt-3 flex items-center justify-end gap-3">
          {work.length > WORK_MAX - 200 && <span className="text-[12px] text-dark-text3">{work.length}/{WORK_MAX}</span>}
          <button type="submit" className="tm-btn" disabled={saving || !work.trim()}><Send size={14} aria-hidden />{saving ? "Saving…" : "Submit report"}</button>
        </div>
      </form>

      {reports.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Report summary">
          {[["Reports", totals.count], ["Total quantity", totals.quantity], ["People", totals.people], ["Last report", totals.last ? dayLabel(totals.last) : "—"]].map(([k, v]) => (
            <div key={k} className="rounded-md border border-dark-border bg-dark-bg2 px-3 py-2.5">
              <div className="text-[11px] font-medium text-dark-text2">{k}</div>
              <div className="mt-0.5 truncate text-xs font-semibold text-dark-text">{v}</div>
            </div>
          ))}
        </div>
      )}

      {isLoading && <div className="tm-empty" aria-busy="true">Loading reports…</div>}
      {isError && <div className="tm-empty" role="alert">Couldn't load reports. <button type="button" className="tm-link" onClick={() => void refetch()}>Try again</button></div>}
      {!isLoading && !isError && !reports.length && <div className="tm-empty">No reports yet. When someone does this work, they report it here: date, what was done and how many.</div>}

      {byDay.map(([day, items]) => (
        <section key={day} aria-label={dayLabel(day)}>
          <h4 className="mb-2 flex items-center gap-2 text-xs font-semibold text-dark-text2">
            <CalendarDays size={14} aria-hidden />{dayLabel(day)}
            <span className="rounded-full border border-dark-border px-2 py-px text-[11px] font-medium text-dark-text3">{items.length}</span>
          </h4>
          <div className="flex flex-col gap-2">
            {items.map((r) => (
              <article key={r.id} className="group rounded-md border border-dark-border bg-dark-bg px-4 py-3 transition-colors duration-150 hover:border-dark-border2">
                <div className="flex items-start gap-3">
                  <Avatar name={r.actor_name} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-xs font-semibold text-dark-text">{r.actor_name}</span>
                      {r.quantity != null && <span className="rounded-full bg-dark-bg3 px-2 py-0.5 font-mono text-[11px] font-medium text-dark-text">× {r.quantity}</span>}
                      {r.created_at && <span className="text-[11px] text-dark-text3">{new Date(r.created_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-dark-text">{r.work_done}</p>
                    {r.blockers && <p className="mt-1.5 flex items-start gap-1.5 text-xs text-dark-text2"><AlertTriangle size={13} className="mt-0.5 shrink-0 text-[#E5484D]" aria-label="Blocker" />{r.blockers}</p>}
                    {r.proof_url && /^https?:\/\//i.test(r.proof_url) && (
                      <a href={r.proof_url} target="_blank" rel="noreferrer" className="tm-link mt-1.5 inline-flex max-w-full items-center gap-1.5 break-all text-xs"><ExternalLink size={13} aria-hidden />Proof of work</a>
                    )}
                  </div>
                  {(r.mine || data?.can_manage) && (
                    <button type="button" className="tm-ibtn sm opacity-0 transition-opacity duration-150 focus:opacity-100 group-hover:opacity-100" aria-label={`Delete report from ${r.actor_name}`} title="Delete report"
                      onClick={() => remove(r)}><Trash2 size={14} /></button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}
      {reports.length > 0 && <p className="flex items-center gap-1.5 text-[11px] text-dark-text3"><UserRound size={12} aria-hidden />Anyone on the task can report; you can delete your own reports.</p>}
    </div>
  );
}
