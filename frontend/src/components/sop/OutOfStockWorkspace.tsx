import { PopupHeader } from "../ui/PopupHeader";
import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { FilterDropdown } from "../custom-pages/Filters";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { request } from "../../lib/api";
import { ColumnPill } from "../ColumnPill";
import { SkBlock } from "../ui/SkeletonPrimitives";
import RetailTrackingStatus, { type OosWorkStatus } from "./RetailTrackingStatus";

export type OosRecord = {
  row: number; revision: string; date_added: string; order_date: string | null;
  order_number: string; channel: string; item: string; status: string; refund_status: string;
  follow_up: string; notes: string; amount?: number | null;
};
export type OosDay = { date: string; orders: number; emails_sent: number; follow_ups: number; pending: number; work_status: OosWorkStatus; amount?: number | null };
export type OosReport = Omit<OosDay, "date"> & { week_start: string; week_end: string; unpriced?: number; daily: OosDay[]; records: OosRecord[]; status_options: string[] };
type Surface = "overview" | "activity";
const button = "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md border border-dark-border bg-dark-bg px-3 text-xs font-semibold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50 disabled:cursor-not-allowed disabled:opacity-50";
const field = "min-h-11 w-full rounded-md border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent/50 disabled:opacity-70";
const number = new Intl.NumberFormat("en-US");
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (value?: number | null) => value == null ? "--" : currency.format(value);
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const showDate = (value: string) => dateFormat.format(new Date(value + "T00:00:00"));
function localDate(date: Date) {
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}
function monday(value?: string) {
  const date = value ? new Date(value + "T00:00:00") : new Date();
  date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  return localDate(date);
}
function shiftWeek(value: string, offset: number) {
  const date = new Date(value + "T00:00:00");
  date.setDate(date.getDate() + offset * 7);
  return localDate(date);
}

export function OutOfStockReportContent({ report, surface, onSelect }: { report: OosReport; surface: Surface; onSelect: (record: OosRecord) => void }) {
  const metrics = [{ label: "Orders added", value: number.format(report.orders) }, { label: "Emails sent", value: number.format(report.emails_sent) },
    { label: "Follow-ups sent", value: number.format(report.follow_ups) }, { label: "Pending", value: number.format(report.pending) },
    { label: "Out-of-stock value", value: money(report.amount), note: report.unpriced ? report.unpriced + " item" + (report.unpriced === 1 ? "" : "s") + " not priced" : "" }];
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs font-medium text-dark-text2">{showDate(report.week_start)} - {showDate(report.week_end)}</p>
      <RetailTrackingStatus status={report.work_status} />
    </div>
    <dl className="grid grid-cols-2 gap-3 xl:grid-cols-5">{metrics.map(metric => <div key={metric.label} className="rounded-md border border-dark-border bg-dark-bg px-3 py-3">
      <dt className="text-xs text-dark-text2">{metric.label}</dt><dd className="mt-2 font-mono text-xl font-semibold tabular-nums text-dark-text">{metric.value}</dd>
      {metric.note && <dd className="mt-1 text-[11px] text-dark-text3">{metric.note}</dd>}
    </div>)}</dl>
    {surface === "activity" && <>
      <div className="overflow-x-auto rounded-md border border-dark-border">
        <ColorableTable id="OutOfStockWorkspace-1"><table className="w-full min-w-[700px] border-collapse text-center text-xs">
          <caption className="sr-only">Out-of-stock orders by date added and recorded notification activity.</caption>
          <thead className="border-b border-dark-border bg-dark-bg2"><tr>{["Date added", "Orders", "Emails sent", "Follow-ups", "Pending", "Value", "Status"].map(label =>
            <th scope="col" key={label} className="px-2 py-2.5"><ColumnPill label={label} tone="slate" size="sm" /></th>)}</tr></thead>
          <tbody className="divide-y divide-dark-border/50">{report.daily.map(day => <tr key={day.date}>
            <th scope="row" className="whitespace-nowrap px-2 py-2.5 font-semibold text-dark-text2">{showDate(day.date)}</th>
            {[day.orders, day.emails_sent, day.follow_ups, day.pending].map((count, i) => <td key={i} className="px-2 py-2 font-mono tabular-nums text-dark-text">{number.format(count)}</td>)}
            <td className="px-2 py-2 font-mono tabular-nums text-dark-text">{money(day.amount)}</td>
            <td className="px-2 py-2"><RetailTrackingStatus status={day.work_status} /></td>
          </tr>)}</tbody>
        </table></ColorableTable>
      </div>
      {report.records.length === 0 ? <p className="text-xs text-dark-text2">No out-of-stock orders for this week.</p> : <div className="overflow-x-auto rounded-md border border-dark-border">
        <ColorableTable id="OutOfStockWorkspace-2"><table className="w-full min-w-[900px] border-collapse text-center text-xs">
          <caption className="sr-only">Select an order to view or update its notification status, follow-up and notes.</caption>
          <thead className="border-b border-dark-border bg-dark-bg2"><tr>{["Date added", "Order", "Item", "Value", "Channel", "Notification status", "Refund status"].map(label =>
            <th key={label} scope="col" className="px-2 py-2.5"><ColumnPill label={label} tone="slate" size="sm" /></th>)}</tr></thead>
          <tbody className="divide-y divide-dark-border/50">{report.records.map(record => <tr key={record.row} className="transition-colors duration-150 hover:bg-dark-bg3/40">
            <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{showDate(record.date_added)}</td>
            <th scope="row" className="px-2 py-2.5"><button type="button" className={button + " font-mono"} onClick={() => onSelect(record)}>{record.order_number}</button></th>
            <td className="max-w-[260px] break-words px-2 py-2 text-dark-text2">{record.item || "--"}</td>
            <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-dark-text">{money(record.amount)}</td>
            <td className="px-2 py-2 text-dark-text2">{record.channel || "--"}</td>
            <td className="px-2 py-2 text-dark-text">{record.status || "--"}</td>
            <td className="px-2 py-2 text-dark-text2">{record.refund_status || "--"}</td>
          </tr>)}</tbody>
        </table></ColorableTable>
      </div>}
    </>}
  </div>;
}

export function OutOfStockRecordEditor({ record, options, canEdit, saving, error, onClose, onSave }: {
  record: OosRecord; options: string[]; canEdit: boolean; saving: boolean; error: string;
  onClose: () => void; onSave: (values: { status: string; follow_up: string; notes: string }) => void;
}) {
  const [status, setStatus] = useState(record.status);
  const [followUp, setFollowUp] = useState(record.follow_up);
  const [notes, setNotes] = useState(record.notes);
  const dialog = useRef<HTMLElement>(null);
  const choices = [...new Set(["", record.status, ...options])];
  const dirty = status !== record.status || followUp !== record.follow_up || notes !== record.notes;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const workspace = previous?.closest<HTMLElement>('[aria-label="Out-of-stock tracker"]');
    const root = dialog.current;
    root?.querySelector<HTMLElement>("button:not(:disabled), select:not(:disabled)")?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !root) return;
      const controls = [...root.querySelectorAll<HTMLElement>("button:not(:disabled), select:not(:disabled), textarea:not(:disabled)")];
      if (!controls.length) { event.preventDefault(); return; }
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    root?.addEventListener("keydown", trap);
    return () => { root?.removeEventListener("keydown", trap); if (previous?.isConnected) previous.focus(); else if (workspace?.isConnected) workspace.focus(); };
  }, []);
  return <div className="fixed inset-0 z-[160] grid place-items-center bg-dark-bg/80 p-4"
    onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); if (!saving) onClose(); } }}>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="oos-order-title" className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-md border border-dark-border bg-dark-bg2 shadow-xl">
      <PopupHeader crumbs="Out-of-stock notifications" kind={<span className="tm-pillbtn">Order</span>} title={<h2 id="oos-order-title" className="tm-ttl">{record.order_number}</h2>} review={{ kind: "oos_notification", label: "Out-of-stock order" }} actions={<button type="button" aria-label="Close order" onClick={onClose} disabled={saving} className={button}><X size={16} /></button>} />
      <div className="space-y-4 overflow-y-auto p-4">
        <dl className="grid grid-cols-2 gap-3 text-xs text-dark-text2">
          <div><dt>Date added</dt><dd className="mt-1 text-dark-text">{showDate(record.date_added)}</dd></div>
          <div><dt>Order date</dt><dd className="mt-1 text-dark-text">{record.order_date ? showDate(record.order_date) : "--"}</dd></div>
          <div><dt>Channel</dt><dd className="mt-1 text-dark-text">{record.channel || "--"}</dd></div>
          <div><dt>Refund status</dt><dd className="mt-1 text-dark-text">{record.refund_status || "--"}</dd></div>
          <div><dt>Item value</dt><dd className="mt-1 font-mono text-dark-text">{money(record.amount)}</dd></div>
          <div className="col-span-2"><dt>Item</dt><dd className="mt-1 break-words text-dark-text">{record.item || "--"}</dd></div>
        </dl>
        <label className="block space-y-2 text-xs text-dark-text2">Notification status
          <FilterDropdown className={field} value={status} disabled={!canEdit || saving} onChange={event => setStatus(event.target.value)}>{choices.map(value => <option key={value} value={value}>{value || "--"}</option>)}</FilterDropdown>
        </label>
        <label className="block space-y-2 text-xs text-dark-text2">Follow-up / pending reason
          <textarea className={field} rows={2} value={followUp} maxLength={2000} disabled={!canEdit || saving} onChange={event => setFollowUp(event.target.value)} />
        </label>
        <label className="block space-y-2 text-xs text-dark-text2">Notes
          <textarea className={field} rows={3} value={notes} maxLength={5000} disabled={!canEdit || saving} onChange={event => setNotes(event.target.value)} />
        </label>
        {error && <p role="alert" className="text-xs text-dark-text">{error}</p>}
      </div>
      {canEdit && <footer className="flex justify-end border-t border-dark-border p-4"><button type="button" disabled={saving || !dirty} className={button}
        onClick={() => onSave({ status, follow_up: followUp, notes })}>{saving ? "Saving..." : "Save"}</button></footer>}
    </section>
  </div>;
}

export default function OutOfStockWorkspace({ surface, initialWeek, canEdit, canRefresh }: { surface: Surface; initialWeek?: string; canEdit: boolean; canRefresh: boolean }) {
  const [week, setWeek] = useState(() => monday(initialWeek));
  const [report, setReport] = useState<OosReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<OosRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const mounted = useRef(false), generation = useRef(0), savingRef = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const editAccess = useRef(canEdit);
  editAccess.current = canEdit;
  const load = useCallback(async (refresh = false) => {
    controller.current?.abort();
    const active = new AbortController();
    controller.current = active;
    const requestId = ++generation.current;
    setLoading(true); setError("");
    try {
      const result = await request<OosReport>("/tdo-sop/out-of-stock?week_start=" + week + "&surface=" + surface + "&refresh=" + refresh, { signal: active.signal, timeoutMs: 60000 });
      if (mounted.current && requestId === generation.current) setReport(result);
    } catch (err) {
      if (mounted.current && !active.signal.aborted && requestId === generation.current) setError(err instanceof Error ? err.message : "Could not load out-of-stock orders.");
    } finally {
      if (mounted.current && requestId === generation.current) setLoading(false);
    }
  }, [week, surface]);
  useEffect(() => {
    mounted.current = true; setReport(null); setSelected(null); void load();
    const refresh = () => { void load(); };
    window.addEventListener("sop_oos_tracking_updated", refresh);
    return () => { mounted.current = false; ++generation.current; controller.current?.abort(); window.removeEventListener("sop_oos_tracking_updated", refresh); };
  }, [load]);
  const save = async (values: { status: string; follow_up: string; notes: string }) => {
    if (!editAccess.current || !selected || savingRef.current) return;
    const record = selected;
    savingRef.current = true; setSaving(true); setSaveError("");
    try {
      await request("/tdo-sop/out-of-stock/" + record.row, { method: "PATCH", body: JSON.stringify({ revision: record.revision, ...values }), timeoutMs: 60000 });
      window.dispatchEvent(new CustomEvent("sop_oos_tracking_updated"));
      if (mounted.current) setSelected(null);
    } catch (err) {
      if (mounted.current) setSaveError(err instanceof Error ? err.message : "Could not save. Refresh before retrying.");
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  };
  return <section tabIndex={-1} aria-label="Out-of-stock tracker" className="overflow-hidden rounded-md border border-dark-border bg-dark-bg2">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border p-4">
      <h3 className="text-sm font-semibold text-dark-text">Out-of-stock notifications</h3>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-label="Previous week" disabled={saving || loading} className={button} onClick={() => setWeek(shiftWeek(week, -1))}><ChevronLeft size={15} /></button>
        <button type="button" className={button} disabled={saving || loading} onClick={() => setWeek(monday())}>This week</button>
        <button type="button" aria-label="Next week" disabled={saving || loading} className={button} onClick={() => setWeek(shiftWeek(week, 1))}><ChevronRight size={15} /></button>
        {canRefresh && <button type="button" aria-label="Refresh out-of-stock tracker" disabled={saving || loading} className={button} onClick={() => { setSelected(null); void load(true); }}><RefreshCw size={15} /></button>}
      </div>
    </header>
    <div className="p-4">{loading ? <div role="status" aria-label="Loading out-of-stock tracker" className="space-y-3"><SkBlock height={20} width="45%" /><SkBlock height={80} /><SkBlock height={surface === "activity" ? 180 : 20} /></div>
      : error ? <div role="alert" className="space-y-3"><p className="text-xs text-dark-text2">{error}</p><button type="button" className={button} onClick={() => { void load(canRefresh); }}>Retry</button></div>
      : report && <OutOfStockReportContent report={report} surface={surface} onSelect={record => { setSaveError(""); setSelected(record); }} />}</div>
    {selected && surface === "activity" && report && createPortal(<OutOfStockRecordEditor key={selected.row + "-" + selected.revision}
      record={selected} options={report.status_options} canEdit={canEdit} saving={saving} error={saveError}
      onClose={() => setSelected(null)} onSave={values => { void save(values); }} />, document.body)}
  </section>;
}
