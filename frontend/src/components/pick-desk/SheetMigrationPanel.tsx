import { useEffect, useState } from "react";
import { AlertTriangle, Download, FileSpreadsheet } from "lucide-react";
import {
  downloadMigrationReport, fileToBase64, migrationRowsToCsv, pickDeskApi, PickDeskError, saveTextFile,
  type MigrationLoad, type MigrationPlan, type MigrationSource, type MigrationStatus,
} from "../../lib/pickDeskApi";
import { SECTION_META, SECTION_ORDER } from "../../lib/pickDeskModel";
import { BUTTON, BUTTON_PRIMARY, FIELD, MONO, PILL } from "./ui";

type Props = { notify: (text: string, tone?: "info" | "error") => void; onLoaded: () => void; onBusyChange: (busy: boolean) => void };
type Mode = "link" | "file";
type Operation = "file" | "check" | "load" | "undo";

const LABEL = "mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3";
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };

/** One-time load from the old Orders sheet (Owner). Check first; nothing is written until Load, and the sheet itself is only ever read. */
export default function SheetMigrationPanel({ notify, onLoaded, onBusyChange }: Props) {
  const [mode, setMode] = useState<Mode>("link");
  const [url, setUrl] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [status, setStatus] = useState<MigrationStatus | null>(null);
  const [plan, setPlan] = useState<MigrationPlan | null>(null);
  const [done, setDone] = useState<MigrationLoad | null>(null);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [allowIncomplete, setAllowIncomplete] = useState(false); // load rows missing a SKU or order number too (shown as "-")

  useEffect(() => {
    pickDeskApi.migrationStatus().then(setStatus).catch(() => undefined);
  }, []);

  const sheetUrl = url ?? status?.sheet_url ?? "";
  const source = (): MigrationSource | null => mode === "link" ? (sheetUrl.trim() ? { sheet_url: sheetUrl.trim() } : null) : file ? { xlsx_b64: file.b64 } : null;
  const reset = () => { setPlan(null); setDone(null); setConfirming(false); setError(null); setAllowIncomplete(false); };
  function setOperation(operation: Operation | null) {
    setBusy(operation);
    onBusyChange(operation !== null);
  }

  async function chooseFile(f: File | undefined) {
    if (!f || busy) return;
    if (!/\.xlsx$/i.test(f.name)) { setError("Choose the Orders workbook as an .xlsx file (File > Download > Microsoft Excel)."); return; }
    if (f.size > 20 * 1024 * 1024) { setError("The workbook is over 20 MB."); return; }
    setOperation("file");
    try { reset(); setFile({ name: f.name, b64: await fileToBase64(f) }); }
    catch (e) { setError((e as Error).message); }
    finally { setOperation(null); }
  }

  async function check() {
    if (busy) return;
    const src = source();
    if (!src) { setError(mode === "link" ? "Paste the Google Sheets link first." : "Choose the Orders .xlsx file first."); return; }
    setOperation("check"); reset();
    try { setPlan(await pickDeskApi.planSheet(src)); }
    catch (e) { setError((e as Error).message); }
    finally { setOperation(null); }
  }

  async function load() {
    const src = source();
    if (busy || !src || !plan) return;
    setOperation("load");
    const c = plan.counts;
    try {
      const out = await pickDeskApi.loadSheet(src, { closeout_styles: c.closeout_styles, rack_memory_styles: c.rack_memory_styles, lines_to_create: c.lines_to_create, by_section: c.by_section, unmatched: c.unmatched }, allowIncomplete);
      setDone(out); setPlan(null); setConfirming(false);
      onLoaded();
      notify(`Loaded ${plural(out.batch.rows_added, "line")}, ${plural(out.closeouts.added + out.closeouts.updated, "closeout style")} and ${plural(out.rack_memory.styles, "remembered rack")}.`);
    } catch (e) {
      const err = e as PickDeskError;
      setConfirming(false);
      if (err.code === "preview_mismatch") {
        setError(`The sheet changed since the check. You saw ${plural(err.body.preview.lines_to_create, "line")}; it now reads ${plural(err.body.server.lines_to_create, "line")}. Nothing was loaded. Check again.`);
        setPlan(null);
      } else setError(err.message);
    } finally { setOperation(null); }
  }

  async function undo() {
    if (busy || !done) return;
    setOperation("undo");
    try {
      const r = await pickDeskApi.undoImport(done.batch.id);
      notify(`Load undone: ${plural(r.lines_removed, "line")} removed. Closeout styles and remembered racks stay.`);
      onLoaded(); setDone(null);
    } catch (e) { notify((e as Error).message, "error"); }
    finally { setOperation(null); }
  }

  const view = done ?? plan;
  const c = view?.counts;
  // Rows that only lack a SKU or an order number can load if the person allows it; any other unmatched row still blocks.
  const fixable = !!c && c.unmatched > 0 && c.incomplete_loadable === c.unmatched;
  const incompleteOk = fixable && allowIncomplete;
  const blocked = !c || (c.unmatched > 0 && !incompleteOk) || (c.lines_to_create === 0 && !incompleteOk && c.closeout_styles === 0 && c.rack_memory_styles === 0);
  const rep = view?.report;
  return <section aria-labelledby="pd-mig-title" className="space-y-3 rounded-md border border-dark-border bg-dark-bg p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 id="pd-mig-title" className="text-xs font-bold">Load from the old Orders sheet</h3>
        <p className="text-[11px] text-dark-text3">One-time import of the Closeouts, Pick List and Pickups tabs.</p></div>
      <div role="tablist" aria-label="Where to read the sheet from" className="inline-flex rounded-md border border-dark-border bg-dark-bg3 p-0.5">
        {([["link", "Google Sheet link"], ["file", "Upload .xlsx"]] as const).map(([id, label]) => <button key={id} role="tab" type="button" aria-selected={mode === id} disabled={!!busy} onClick={() => { setMode(id); reset(); }}
          className={`cursor-pointer rounded px-3 py-1 text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${mode === id ? "bg-dark-bg2 text-dark-text shadow-sm" : "text-dark-text3 hover:text-dark-text"}`}>{label}</button>)}
      </div>
    </div>
    <form onSubmit={e => { e.preventDefault(); void check(); }}>
      <div className="flex flex-wrap items-end gap-2">
        {mode === "link"
          ? <div className="min-w-0 flex-1 basis-64"><label className={LABEL} htmlFor="pd-mig-url">Google Sheets URL</label>
            <input id="pd-mig-url" inputMode="url" value={sheetUrl} disabled={!!busy} onChange={e => { setUrl(e.target.value); reset(); }} placeholder="https://docs.google.com/spreadsheets/d/…" className={`${FIELD} w-full`} /></div>
          : <div className="min-w-0 flex-1 basis-64"><label className={LABEL} htmlFor="pd-mig-file">Orders workbook (.xlsx)</label>
            <input id="pd-mig-file" type="file" accept=".xlsx" disabled={!!busy} onChange={e => { void chooseFile(e.target.files?.[0]); e.target.value = ""; }} className={`${FIELD} w-full cursor-pointer py-1.5`} /></div>}
        <button type="submit" disabled={!!busy} className={BUTTON}><FileSpreadsheet size={14} aria-hidden />{busy === "check" ? "Reading the sheet…" : "Check sheet"}</button>
      </div>
      {mode === "link" && <p className="mt-1 text-[11px] text-dark-text3">Share the sheet with the dashboard’s Google account so it can read the tabs.</p>}
      {mode === "file" && file && <p className="mt-1 text-[11px] text-dark-text2">Using <strong>{file.name}</strong></p>}
    </form>
    {status && status.loads.length > 0 && <p className="text-[11px] text-dark-text3">Earlier load: {when(status.loads[0].created_at)}, {plural(status.loads[0].rows_added, "line")}{status.loads[0].undone_at ? " (undone)" : ""}</p>}
	        {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{error}</p>}
	
	        {view && c && rep && <div className="space-y-3 border-t border-dark-border pt-3">
	          {done && <p role="status" className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
	            Loaded. {plural(done.batch.rows_added, "line")} are on the board. Download the parity report and sign it off.</p>}
	          <div className="grid gap-2 sm:grid-cols-3">
	            <div className="rounded-md border border-dark-border bg-dark-bg p-3"><p className="text-[10px] uppercase tracking-wide text-dark-text3">Closeouts tab</p>
	              <p className="text-lg font-bold tabular-nums">{c.closeout_styles}</p><p className="text-[11px] text-dark-text2">styles, from {c.closeout_rows} rows ({rep.closeouts.colors_merged} extra colours merged)</p></div>
	            <div className="rounded-md border border-dark-border bg-dark-bg p-3"><p className="text-[10px] uppercase tracking-wide text-dark-text3">Remembered racks</p>
	              <p className="text-lg font-bold tabular-nums">{c.rack_memory_styles}</p><p className="text-[11px] text-dark-text2">styles, from {c.rack_rows} racks on the Pick List (latest wins)</p></div>
	            <div className="rounded-md border border-dark-border bg-dark-bg p-3"><p className="text-[10px] uppercase tracking-wide text-dark-text3">Open lines</p>
	              <p className="text-lg font-bold tabular-nums">{c.lines_to_create}</p>
	              <p className="flex flex-wrap gap-1 pt-1">{SECTION_ORDER.map(s => <span key={s} className={`${PILL} ${SECTION_META[s].chip}`}>{SECTION_META[s].label} {c.by_section[s]}</span>)}</p></div>
	          </div>
	          <p className="text-xs text-dark-text2">
	            Skipped on purpose: {plural(c.done_skipped, "DONE row")}, {plural(c.dividers, "NEXT DAY divider")}, {plural(c.blank_rows, "blank row")}.
	            {c.combined > 0 && ` ${plural(c.combined, "identical row")} combined into a bigger quantity.`}
	            {c.already_loaded > 0 && ` ${plural(c.already_loaded, "row")} already on the board.`}
	            {rep.sheet_date && ` Lines without a date get the sheet's date, ${rep.sheet_date}.`}
	          </p>
	          {c.unmatched > 0 && (fixable
	            ? <div role="alert" className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
	              <span className="flex items-start gap-2"><AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" /><span>{plural(c.unmatched, "sheet row")} {c.unmatched === 1 ? "is" : "are"} missing a SKU or an order number (see UNMATCHED below). You can fix {c.unmatched === 1 ? "it" : "them"} on the sheet and check again, or load {c.unmatched === 1 ? "it" : "them"} anyway: the missing value shows as - on the board.</span></span>
	            </div>
	            : <p role="alert" className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
	              <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" /><span>{plural(c.unmatched, "sheet row")} cannot become a line (see UNMATCHED below). Fix them on the sheet and check again; nothing can be loaded until there are none.</span></p>)}
	          {[...rep.warnings, ...(rep.closeouts.conflicting_prices.length ? (() => {
	            const styles = [...new Set(rep.closeouts.conflicting_prices.map(p => p.style))];
	            return [`${plural(styles.length, "closeout style")} (${styles.slice(0, 4).join(", ")}${styles.length > 4 ? ", …" : ""}) have different prices for different colours. Those prices are left empty; the closeout flag only needs the style.`];
	          })() : []),
	            ...(rep.unknown_pickup_statuses.length ? [`${rep.unknown_pickup_statuses.length} Pickups rows have a status the dashboard does not know (${rep.unknown_pickup_statuses.slice(0, 3).map(u => `${u.sku}: ${u.status}`).join("; ")}). The text is kept in the notes.`] : []),
	            ...(rep.racks_skipped_not_a_number ? [`${rep.racks_skipped_not_a_number} racks are not a number and are not remembered.`] : [])]
	            .map(w => <p key={w} className="text-xs text-amber-700 dark:text-amber-300">{w}</p>)}
	
	          <div className="overflow-x-auto rounded-md border border-dark-border">
	            <table className="w-full min-w-[720px] text-xs">
	              <caption className="sr-only">Parity report: every sheet row and what became of it</caption>
	              <thead className="bg-dark-bg3 text-left text-[10px] uppercase tracking-wide text-dark-text3"><tr>
	                {["Tab", "Block", "Row", "SKU", "Order #", "Rack", "Result"].map(h => <th key={h} className="px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
	              <tbody>{view.rows.slice(0, 14).map(r => <tr key={`${r.tab}-${r.block}-${r.sheet_row}`} className="border-t border-dark-border/60">
	                <td className="px-2 py-1.5">{r.tab}</td><td className="px-2 py-1.5">{r.block}</td><td className="px-2 py-1.5 tabular-nums">{r.sheet_row}</td>
	                <td className={`px-2 py-1.5 ${MONO}`}>{r.sku || "—"}</td><td className={`px-2 py-1.5 ${MONO}`}>{r.order || "—"}</td><td className={`px-2 py-1.5 ${MONO}`}>{r.rack || "—"}</td>
	                <td className={`px-2 py-1.5 ${r.result.startsWith("UNMATCHED") ? "font-bold text-red-700 dark:text-red-300" : r.result.startsWith("skipped") ? "text-dark-text3" : ""}`}>{r.result}</td></tr>)}</tbody>
	            </table>
	          </div>
	          {view.rows.length > 14 && <p className="text-[11px] text-dark-text3">Showing the first 14 of {view.rows.length} sheet rows. The report has all of them.</p>}
	
	          <div className="flex flex-wrap items-center gap-2">
	            <button type="button" onClick={() => done ? void downloadMigrationReport(done.batch.id).catch(e => notify((e as Error).message, "error"))
	              : saveTextFile("pick-desk-parity-check.csv", migrationRowsToCsv(view.rows))} className={BUTTON}><Download size={14} aria-hidden />Download parity report (CSV)</button>
	            {done
	              ? <button type="button" disabled={!!busy} onClick={() => void undo()} className={BUTTON} title="Removes the loaded lines while none has been changed">{busy === "undo" ? "Undoing…" : "Undo this load"}</button>
	              : confirming
	                ? <span className="inline-flex flex-wrap items-center gap-2 text-xs">
	                  <span>Load {plural(c.lines_to_create + (incompleteOk ? c.unmatched : 0), "line")}{incompleteOk ? ` (${plural(c.unmatched, "row")} with a missing value, shown as -)` : ""}, {plural(c.closeout_styles, "closeout style")} and {plural(c.rack_memory_styles, "remembered rack")}? The sheet is read again; if it changed, nothing is loaded.</span>
	                  <button type="button" disabled={!!busy} onClick={() => void load()} className={BUTTON_PRIMARY}>{busy === "load" ? "Loading…" : "Yes, load"}</button>
	                  <button type="button" onClick={() => setConfirming(false)} className={BUTTON}>Cancel</button></span>
	                : <>
                  {fixable && <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-200"><input type="checkbox" checked={allowIncomplete} disabled={!!busy} onChange={e => setAllowIncomplete(e.target.checked)} />Load {c.unmatched === 1 ? "it" : "them"} anyway ({plural(c.unmatched, "row")} with missing values show -)</label>}
                  <button type="button" disabled={blocked || !!busy} onClick={() => setConfirming(true)} className={BUTTON_PRIMARY}>Load into Pick Desk</button></>}
	          </div>
	        </div>}
  </section>;
}
