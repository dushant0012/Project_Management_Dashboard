import { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, MapPin, Package, Save } from "lucide-react";

const WORK_STATUSES = ["Pending", "In progress", "Waiting", "Blocked", "Complete"] as const;

type RelatedOrderItem = {
  record_key: string; source_tab: string; sku: string; item: string; group: string;
  location: string; vendor: string; channel: string; source_status: string;
  source_notes: string; work_status: string; assignee: string; work_notes: string;
  follow_ups: Record<string, string>; source_url: string;
};

type Props = {
  row: Record<string, string>;
  users: Array<{ id: number; name: string }>;
  saving: boolean;
  error: string;
  onSave: (workStatus: string, assigneeId: number | null, notes: string) => Promise<void>;
};

function relatedItems(value: string): RelatedOrderItem[] {
  try { const parsed = JSON.parse(value || "[]"); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}

export function OrderInfoTab({ row, users, saving, error, onSave }: Props) {
  const [workStatus, setWorkStatus] = useState(row["Work Status"] || "Pending");
  const [assigneeId, setAssigneeId] = useState(row._assignee_id || "");
  const [notes, setNotes] = useState(row["Work Notes"] || "");
  useEffect(() => { setWorkStatus(row["Work Status"] || "Pending"); setAssigneeId(row._assignee_id || ""); setNotes(row["Work Notes"] || ""); }, [row]);

  const items = relatedItems(row._order_items);
  const location = row.Location || row.Rack || row.Warehouse || "";
  const vendor = row.Vendor || row.Supplier || "";
  const sourceNotes = row["Source Notes"] || row["Notes / OOS / Other"] || row.Notes || row["Reviewer Notes"] || "";
  const followUps = Object.entries(row).filter(([key, value]) => value && /follow|email|call|contact|confirm|resolution|final status|review/i.test(key));
  const sourceFields = Object.entries(row).filter(([key, value]) => !key.startsWith("_") && value && !["Work Status", "Assignee", "Work Notes", "Conflict", "Last Updated", "Source Row"].includes(key));

  return <div className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><span className="rounded-md bg-indigo-500/15 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">{row._source_tab}</span>{row.Conflict && <span className="inline-flex items-center gap-1 rounded-md bg-red-500/15 px-2 py-1 text-[9px] font-bold text-red-600 dark:text-red-300"><AlertTriangle size={10} />Source changed</span>}</div><h3 className="mt-2 text-xs font-bold text-slate-950 dark:text-dark-text">Order {row["Order #"] || "review"}</h3><p className="mt-0.5 text-xs text-slate-500 dark:text-dark-text3">{[row.SKU, row.Group, row.Channel].filter(Boolean).join(" · ") || "Operational queue item"}</p></div>{row._source_url && <a href={row._source_url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-[10px] font-bold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">Open source row <ExternalLink size={11} /></a>}</div>
    {row.Conflict && <div className="flex gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-[11px] leading-5 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>{row.Conflict}. Review the current Sheet status before completing this item.</span></div>}

    <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[["Item / SKU", row.SKU || row.Item || row.Style], ["Location", location], ["Vendor", vendor], ["Original status", row._source_status]].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-dark-border dark:bg-dark-bg2/70"><span className="block text-[9px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">{label}</span><span className="mt-1 block break-words text-xs font-semibold text-slate-900 dark:text-dark-text">{value || "—"}</span></div>)}</section>

    {items.length > 0 && <section><h3 className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Order items and queues · {items.length}</h3><div className="grid gap-2 lg:grid-cols-2">{items.map((item, index) => <article key={`${item.record_key}-${index}`} className="rounded-xl border border-slate-200 bg-white p-3 dark:border-dark-border dark:bg-dark-bg2"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><span className="inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-300"><Package size={10} />{item.source_tab}</span><p className="mt-1 truncate text-xs font-semibold text-slate-900 dark:text-dark-text">{item.sku || item.item || item.group || `Order item ${index + 1}`}</p></div>{item.source_url && <a href={item.source_url} target="_blank" rel="noreferrer" className="shrink-0 text-indigo-500 hover:text-indigo-700 dark:text-indigo-300" aria-label={`Open ${item.source_tab} source row`}><ExternalLink size={13} /></a>}</div><div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-slate-500 dark:text-dark-text3">{(item.location || item.vendor) && <span className="inline-flex items-center gap-1"><MapPin size={10} />{[item.location, item.vendor].filter(Boolean).join(" · ")}</span>}{item.channel && <span>{item.channel}</span>}{item.source_status && <span>Original: <strong className="text-slate-700 dark:text-dark-text2">{item.source_status}</strong></span>}{item.work_status && <span>Work: <strong className="text-slate-700 dark:text-dark-text2">{item.work_status}</strong></span>}{item.assignee && <span>{item.assignee}</span>}</div>{(item.source_notes || item.work_notes) && <p className="mt-2 whitespace-pre-wrap text-[10px] leading-4 text-slate-700 dark:text-dark-text2">{item.source_notes || item.work_notes}</p>}{Object.keys(item.follow_ups || {}).length > 0 && <div className="mt-2 border-t border-slate-200 pt-2 text-[10px] text-slate-500 dark:border-dark-border dark:text-dark-text3">{Object.entries(item.follow_ups).map(([label, value]) => <p key={label}><span className="font-semibold text-slate-700 dark:text-dark-text2">{label}:</span> {value}</p>)}</div>}</article>)}</div></section>}

    {(sourceNotes || followUps.length > 0) && <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-500/20 dark:bg-amber-500/[0.06]"><h3 className="text-[10px] font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300">Original notes and follow-up</h3>{sourceNotes && <p className="mt-2 whitespace-pre-wrap text-[11px] leading-5 text-slate-700 dark:text-dark-text2">{sourceNotes}</p>}{followUps.length > 0 && <dl className="mt-2 space-y-1 border-t border-amber-200 pt-2 dark:border-amber-500/15">{followUps.map(([key, value]) => <div key={key} className="grid grid-cols-[120px_minmax(0,1fr)] gap-2 text-[10px]"><dt className="font-semibold text-slate-500 dark:text-dark-text3">{key}</dt><dd className="break-words text-slate-700 dark:text-dark-text2">{value}</dd></div>)}</dl>}</section>}

    <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-dark-border dark:bg-dark-bg2/70"><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><label><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Work status</span><select value={workStatus} onChange={event => setWorkStatus(event.target.value)} className="input-field h-10 w-full">{WORK_STATUSES.map(status => <option key={status}>{status}</option>)}</select></label><label><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Assignee</span><select value={assigneeId} onChange={event => setAssigneeId(event.target.value)} className="input-field h-10 w-full"><option value="">Unassigned</option>{users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}</select></label></div><label className="mt-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">Shared notes</span><textarea value={notes} onChange={event => setNotes(event.target.value)} rows={5} maxLength={20000} placeholder="Add the latest action, contact result, vendor update, or decision…" className="input-field min-h-28 w-full resize-y py-2" /></label>{error && <p className="mt-2 text-[10px] text-red-600 dark:text-red-300">{error}</p>}<div className="mt-3 flex items-center justify-between gap-3">{row["Last Updated"] ? <p className="text-[9px] text-slate-400 dark:text-dark-text3">Updated {row["Last Updated"]}</p> : <span />}<button type="button" disabled={saving} onClick={() => void onSave(workStatus, assigneeId ? Number(assigneeId) : null, notes)} className="btn-primary min-w-32"><Save size={12} />{saving ? "Saving…" : "Save update"}</button></div></section>

    <section><h3 className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3">All source fields</h3><dl className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-dark-border dark:border-dark-border dark:bg-dark-bg2">{sourceFields.map(([key, value]) => <div key={key} className="grid grid-cols-[130px_minmax(0,1fr)] gap-3 px-3 py-2.5"><dt className="text-[10px] font-semibold text-slate-500 dark:text-dark-text3">{key}</dt><dd className="break-words text-[11px] text-slate-700 dark:text-dark-text2">{value}</dd></div>)}</dl></section>
  </div>;
}
