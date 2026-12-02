import ColorableTable from "../table/ColorableTable";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, ClipboardCheck, ExternalLink, RefreshCw, Search, Settings2 } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { ProductTablePagination } from "../ProductTableChrome";
import { WorkfolioRecordModal } from "./WorkfolioRecordModal";
import { formatDuration, sourceFreshness } from "../../lib/workfolioCustomTemplate";
import { isOpenWorkfolioReview, matchesWorkfolioReviewStatus, nextWorkfolioReviewStatuses, summarizeWorkfolioReviews, WORKFOLIO_REVIEW_STATUS_LABELS as STATUS_LABELS, type WorkfolioReviewFlag, type WorkfolioReviewResponse, type WorkfolioReviewRules, type WorkfolioReviewStatus, type WorkfolioReviewStatusFilter, type WorkfolioReviewSummary, type WorkfolioReviewUpdate } from "../../lib/workfolioReviews";

type Props = {
  active?: boolean;
  pageId: string;
  startDate: string;
  endDate: string;
  canManage: boolean;
  onOpenEvidence: (employeeEmail: string, date: string) => void;
  evidenceOpen?: boolean;
  evidenceError?: string;
  refreshKey?: number;
  employeeEmail?: string;
  allowedEmployeeEmails?: readonly string[] | null;
  onSummary?: (stats: WorkfolioReviewSummary | null) => void;
  statusFilter: WorkfolioReviewStatusFilter;
  onStatusFilterChange: (status: WorkfolioReviewStatusFilter) => void;
  openRequest: number;
};

const KIND_LABELS = { daily_idle: "Daily idle total", unproductive: "Daily unproductive apps", recurring: "Recurring unproductive days" };
const fieldClass = "input-field w-full text-xs";
const message = (reason: unknown) => reason instanceof Error ? reason.message : "Unable to load review records.";
const timestamp = (value: string | null) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? `${date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC` : "Not reviewed yet";
};
const ownerName = (id: number | null, owners: WorkfolioReviewResponse["owners"]) => id === null ? "Unassigned" : owners.find(owner => owner.id === id)?.name || `User #${id}`;

function StatusBadge({ status }: { status: WorkfolioReviewStatus }) {
  return <span className={`inline-block rounded-md px-2 py-1 text-[10px] font-semibold ${status === "flagged" || status === "confirmed_issue" ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : status === "follow_up_completed" || status === "explained" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"}`}>{STATUS_LABELS[status]}</span>;
}

export default function WorkfolioReviewPanel({ pageId, startDate, endDate, active = true, canManage, onOpenEvidence, evidenceOpen = false, evidenceError, refreshKey = 0, employeeEmail, allowedEmployeeEmails, onSummary, statusFilter: status, onStatusFilterChange: setStatus, openRequest }: Props) {
  const scope = `${pageId}:${startDate}:${endDate}`;
  const [loaded, setLoaded] = useState<{ scope: string; data: WorkfolioReviewResponse } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const [rulesOpen, setRulesOpen] = useState(false);
  const [page, setPage] = useState(1);
  const request = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const data = loaded?.scope === scope ? loaded.data : null;
  const freshness = sourceFreshness(data);
  const canEdit = Boolean(canManage && data?.can_manage);
  const selected = data?.flags.find(flag => flag.flag_key === selectedKey);

  const load = useCallback(async () => {
    const id = ++request.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    try {
      const result = await api.customPageWorkfolio.listReviews(pageId, startDate, endDate, controller.signal);
      if (id !== request.current) return;
      setLoaded({ scope, data: result });
      setError("");
      return result;
    } catch (reason) {
      if (id !== request.current) return;
      if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) setLoaded(null);
      setError(message(reason));
    } finally { if (id === request.current) setLoading(false); }
  }, [scope, pageId, startDate, endDate]);

  useEffect(() => {
    if (!active) return;
    void load();
    return () => { request.current += 1; controllerRef.current?.abort(); };
  }, [load, refreshKey, active]);
  useEffect(() => { setSelectedKey(""); setRulesOpen(false); setPage(1); }, [scope, employeeEmail]);
  useEffect(() => { setQuery(""); setSelectedKey(""); setPage(1); }, [openRequest]);

  useEffect(() => { setPage(1); }, [query, status]);

  const allowedEmails = useMemo(() => allowedEmployeeEmails === undefined ? null : new Set((allowedEmployeeEmails || []).map(email => email.trim().toLowerCase())), [allowedEmployeeEmails]);
  const membershipScope = allowedEmployeeEmails === undefined ? "all" : allowedEmployeeEmails === null ? "unverified" : JSON.stringify([...allowedEmails!].sort());
  const teamFlags = useMemo(() => (data?.flags || []).filter(flag => !allowedEmails || allowedEmails.has(flag.employee_email.trim().toLowerCase())), [data, allowedEmails]);
  const scopedFlags = useMemo(() => teamFlags.filter(flag => employeeEmail === undefined || flag.employee_email.trim().toLowerCase() === employeeEmail.trim().toLowerCase()), [teamFlags, employeeEmail]);
  useEffect(() => { setSelectedKey(""); setPage(1); }, [membershipScope]);
  const flags = useMemo(() => scopedFlags.filter(flag => matchesWorkfolioReviewStatus(flag, status) && (!query.trim() || `${flag.employee_name} ${flag.employee_email} ${flag.trigger} ${ownerName(flag.assignee_id, data?.owners || [])}`.toLowerCase().includes(query.trim().toLowerCase()))), [scopedFlags, data, status, query]);
  useEffect(() => {
    if (!active) return;
    onSummary?.(data || error ? summarizeWorkfolioReviews(allowedEmployeeEmails === null ? null : data ? { ...data, flags: teamFlags } : null, allowedEmployeeEmails === null || Boolean(error) || freshness.stale) : null);
  }, [data, teamFlags, allowedEmployeeEmails, error, onSummary, freshness.stale, active]);
  const pageCount = Math.max(1, Math.ceil(flags.length / 25));
  const activePage = Math.min(page, pageCount);
  const countsKnown = Boolean(allowedEmployeeEmails !== null && data && ((data.rules.enabled && data.source !== "unavailable" && freshness.known) || teamFlags.length));
  const replaceFlag = (flag: WorkfolioReviewFlag) => setLoaded(current => current?.scope === scope ? { ...current, data: { ...current.data, flags: current.data.flags.map(item => item.flag_key === flag.flag_key ? flag : item) } } : current);
  const handleAccessError = (reason: unknown) => { if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) { setLoaded(null); setError(message(reason)); } };

  return <div className="space-y-4 p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <h3 className="flex items-center gap-2 text-xs font-semibold"><ClipboardCheck size={15} className="text-indigo-500" />Review queue</h3>
      <div className="flex items-center gap-2">{canEdit && <button type="button" onClick={() => setRulesOpen(value => !value)} aria-expanded={rulesOpen} className="btn-secondary inline-flex h-9 items-center gap-1.5"><Settings2 size={13} />Review rules{rulesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>}<button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary inline-flex h-9 items-center gap-1.5"><RefreshCw size={13} className={loading ? "animate-spin" : ""} />Refresh reviews</button></div>
    </div>
    {error && <p role="alert" className="rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{error}{data ? " Showing the last successful review load; refresh before updating." : ""}</p>}
    {loading && !data && <p role="status" className="flex items-center justify-center gap-2 py-12 text-xs text-dark-text3"><RefreshCw size={14} className="animate-spin" />Loading review evidence…</p>}
    {data && <>
      {allowedEmployeeEmails === null && <p role="status" className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">Selected team membership is unverified. Review rows and counts cannot be assessed for this team; choose all teams or refresh the source.</p>}
      {data.source === "unavailable" && <p role="status" className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">Current trigger status unavailable; original evidence and saved review history are preserved. An empty queue does not mean no qualifying activity occurred.</p>}
      {freshness.stale && data.source !== "unavailable" && <p role="status" className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">{freshness.known ? "Review source data is stale." : "Review source fetch time is unknown."} Refresh before relying on the current flags.</p>}
      {rulesOpen && canEdit && <ReviewRulesForm key={JSON.stringify(data.rules)} rules={data.rules} onSave={async rules => {
        try {
          await api.customPageWorkfolio.saveRules(pageId, rules);
          setRulesOpen(false);
          await load();
        } catch (reason) { handleAccessError(reason); throw reason; }
      }} />}
      <div className="flex flex-wrap items-center justify-between gap-3"><label className="relative min-w-52 flex-1 max-w-sm"><Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input value={query} onChange={event => setQuery(event.target.value)} aria-label="Search review flags" placeholder="Search employee, reason or owner…" className={`${fieldClass} h-9 pl-9`} /></label><select aria-label="Filter review status" value={status} onChange={event => setStatus(event.target.value as typeof status)} className="input-field h-9 text-xs"><option value="open">{countsKnown ? `Open review flags (${scopedFlags.filter(isOpenWorkfolioReview).length})` : data.rules.enabled ? "Open review flags — not assessed" : "Rules disabled — not assessed"}</option><option value="all">All statuses ({scopedFlags.length})</option>{Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label} ({scopedFlags.filter(flag => flag.status === value).length})</option>)}</select></div>
      <div className="overflow-hidden rounded-lg border border-dark-border"><div className="overflow-x-auto"><ColorableTable id="WorkfolioReviewPanel-1"><table className="w-full min-w-[760px] text-left text-xs"><thead className="border-b border-dark-border bg-dark-bg2 text-[10px] text-dark-text3"><tr><th scope="col" className="px-2 py-2.5">Employee / day</th><th scope="col" className="px-2 py-2.5">Reason for review</th><th scope="col" className="px-2 py-2.5">Status</th><th scope="col" className="px-2 py-2.5">Owner / updated</th><th scope="col" className="px-2 py-2.5"><span className="sr-only">Open review</span></th></tr></thead><tbody className="divide-y divide-dark-border/50">{flags.slice((activePage - 1) * 25, activePage * 25).map(flag => <tr key={flag.flag_key} onClick={event => {
        if (event.target instanceof Element && event.currentTarget.contains(event.target) && !event.target.closest('button, a[href], input, select, textarea, [role="button"]')) setSelectedKey(flag.flag_key);
      }} className={`cursor-pointer ${selectedKey === flag.flag_key ? "bg-indigo-500/5" : "hover:bg-dark-bg3/50"} h-10`}><td className="px-2 py-2"><strong className="block font-semibold">{flag.employee_name}</strong><span className="mt-1 block text-[10px] text-dark-text3">{flag.date}</span></td><td className="max-w-sm px-2 py-2"><span className="block font-medium">{KIND_LABELS[flag.kind]}</span><p className="mt-1 text-[11px] text-dark-text3">{flag.trigger}</p>{flag.active === false && <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-300">Saved review · no longer matches current rules or evidence</p>}</td><td className="px-2 py-2"><StatusBadge status={flag.status} /></td><td className="px-2 py-2 text-[11px]"><span className="block">{ownerName(flag.assignee_id, data.owners)}</span><span className="mt-1 block text-[10px] text-dark-text3">{timestamp(flag.updated_at)}{flag.updated_by ? ` · ${flag.updated_by}` : ""}</span></td><td className="px-2 py-2"><button type="button" onClick={() => setSelectedKey(flag.flag_key)} aria-haspopup="dialog" aria-label={`Open review for ${flag.employee_name}, ${flag.date}, ${KIND_LABELS[flag.kind]}`} className="rounded-lg border border-dark-border px-2.5 py-1.5 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-500/5 dark:text-indigo-300">Open</button></td></tr>)}</tbody></table></ColorableTable>{!flags.length && <p className="px-4 py-10 text-center text-xs text-dark-text3">{allowedEmployeeEmails === null ? "Review flags cannot be assessed until team memberships are verified." : data.rules.enabled ? "No review flags match this period and filter. Missing source data is listed separately below." : "No new flags while review rules are disabled. Saved review history remains available."}</p>}</div><ProductTablePagination page={activePage} totalPages={pageCount} pageSize={25} totalCount={flags.length} noun="review records" onPageChange={setPage} /></div>
      {selected && <ReviewDetail key={selected.flag_key} pageId={pageId} flag={selected} rowPosition={flags.findIndex(flag => flag.flag_key === selected.flag_key) + 1 || undefined} rowCount={flags.length} onPreviousRow={(index => index > 0 ? () => setSelectedKey(flags[index - 1].flag_key) : undefined)(flags.findIndex(flag => flag.flag_key === selected.flag_key))} onNextRow={(index => index >= 0 && index < flags.length - 1 ? () => setSelectedKey(flags[index + 1].flag_key) : undefined)(flags.findIndex(flag => flag.flag_key === selected.flag_key))} owners={data.owners} canEdit={canEdit && !error} startDate={startDate} endDate={endDate} evidenceOpen={evidenceOpen} evidenceError={evidenceError} onClose={() => setSelectedKey("")} onEvidence={date => onOpenEvidence(selected.employee_email, date)} onReload={async () => (await load())?.flags.find(flag => flag.flag_key === selected.flag_key)} onSave={async payload => {
        try {
          const result = await api.customPageWorkfolio.saveReview(pageId, selected.flag_key, payload);
          if (currentScope.current === scope) { request.current += 1; setLoading(false); }
          replaceFlag(result);
          return result;
        } catch (reason) { handleAccessError(reason); throw reason; }
      }} />}
      <details className="rounded-lg border border-dark-border bg-dark-bg px-3 py-2.5"><summary className="cursor-pointer text-xs font-semibold text-dark-text2">Data issues ({data.data_issues.length})</summary><p className="mt-2 text-[11px] text-dark-text3">Missing or inconsistent records are data issues, not performance flags.</p>{data.data_issues.length ? <ul className="mt-2 max-h-60 space-y-1.5 overflow-auto pl-4 text-[11px] text-dark-text3">{data.data_issues.map((issue, index) => <li key={`${index}:${issue}`} className="list-disc">{issue}</li>)}</ul> : <p className="mt-2 text-[11px] text-dark-text3">No source data issues returned for this review period.</p>}</details>
      {allowedEmails !== null && <p className="text-[10px] text-dark-text3">Review rows and counts follow the selected team. Source-level data checks above cover all teams.</p>}
    </>}
  </div>;
}

function ReviewRulesForm({ rules, onSave }: { rules: WorkfolioReviewRules; onSave: (rules: WorkfolioReviewRules) => Promise<void> }) {
  const [enabled, setEnabled] = useState(rules.enabled);
  const [idle, setIdle] = useState(rules.daily_idle_minutes?.toString() || "");
  const [minutes, setMinutes] = useState(rules.unproductive_minutes?.toString() || "");
  const [percent, setPercent] = useState(rules.unproductive_percent?.toString() || "");
  const [recurrence, setRecurrence] = useState(String(rules.recurrence_days));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return <form onSubmit={async event => {
    event.preventDefault();
    setSaving(true); setError("");
    try {
      await onSave({ enabled, daily_idle_minutes: idle === "" ? null : Number(idle), unproductive_minutes: minutes === "" ? null : Number(minutes), unproductive_percent: percent === "" ? null : Number(percent), recurrence_days: Number(recurrence) });
    } catch (reason) { setError(message(reason)); }
    finally { setSaving(false); }
  }} className="space-y-3 rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-4">
    <div><h4 className="text-xs font-semibold">Review rules for this page</h4><p className="mt-1 text-[11px] text-dark-text3">Leave a threshold blank to disable that check. When both unproductive thresholds are set, both must be met. Recurrence counts qualifying unproductive days in the selected period.</p></div>
    <fieldset disabled={saving} className="space-y-3"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[{ label: "Daily idle minutes", value: idle, set: setIdle, max: 1440 }, { label: "Unproductive app minutes / day", value: minutes, set: setMinutes, max: 1440 }, { label: "Unproductive share of classified app time (%)", value: percent, set: setPercent, max: 100 }, { label: "Recurrence days", value: recurrence, set: setRecurrence, max: 92, required: true }].map(field => <label key={field.label} className="text-[11px] text-dark-text2"><span className="mb-1.5 block">{field.label}</span><input type="number" step={field.required ? "1" : "any"} min={field.required ? 2 : 0.001} max={field.max} required={field.required} value={field.value} placeholder="Disabled" onChange={event => field.set(event.target.value)} className={fieldClass} /></label>)}</div><div className="flex flex-wrap items-center justify-between gap-3"><label className="flex items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} className="accent-indigo-600" />Enable review flags</label><button type="submit" className="btn-primary h-9 disabled:opacity-50">{saving ? "Saving…" : "Save review rules"}</button></div></fieldset>
    {error && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{error}</p>}
  </form>;
}

function ReviewDetail({ pageId, flag, owners, canEdit, startDate, endDate, evidenceOpen = false, evidenceError, onClose, onEvidence, onReload, onSave, rowPosition, rowCount, onPreviousRow, onNextRow }: {
  rowPosition?: number;
  rowCount?: number;
  onPreviousRow?: () => void;
  onNextRow?: () => void;
  pageId: string;
  flag: WorkfolioReviewFlag;
  owners: WorkfolioReviewResponse["owners"];
  canEdit: boolean;
  startDate: string;
  endDate: string;
  evidenceOpen?: boolean;
  evidenceError?: string;
  onClose: () => void;
  onEvidence: (date: string) => void;
  onReload: () => Promise<WorkfolioReviewFlag | undefined>;
  onSave: (payload: WorkfolioReviewUpdate) => Promise<WorkfolioReviewFlag>;
}) {
  const [status, setStatus] = useState(flag.status);
  const [explanation, setExplanation] = useState(flag.explanation);
  const [owner, setOwner] = useState(flag.assignee_id?.toString() || "");
  const [nextAction, setNextAction] = useState(flag.next_action);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(flag.updated_at);
  const options = nextWorkfolioReviewStatuses(flag.status);
  const targetStatus = options.includes(status) ? status : flag.status;
  const needsExplanation = ["explained", "confirmed_issue", "follow_up_completed"].includes(targetStatus);
  const evidence = flag.evidence;

  if (evidenceOpen) return null;

  return <WorkfolioRecordModal pageId={pageId} busy={saving} title={`${flag.employee_name} · ${flag.date}`} rowId={`review:${flag.flag_key}`} onClose={onClose} rowPosition={rowPosition} rowCount={rowCount} onPreviousRow={onPreviousRow} onNextRow={onNextRow}>
    {flag.active === null && <p className="border-b border-amber-500/20 bg-amber-500/5 px-4 py-2 text-[11px] text-amber-800 dark:text-amber-300">Current trigger status unavailable; original evidence preserved.</p>}
    <div className="space-y-4 p-4">{evidenceError && <p role="alert" className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">{evidenceError}</p>}<div className="space-y-2"><p className="text-xs font-semibold">{flag.trigger}</p>{flag.active === false && <p className="text-[11px] text-amber-700 dark:text-amber-300">This saved review no longer matches current rules or evidence. Its original evidence and audit history are preserved.</p>}<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[{ label: "Tracked", value: formatDuration(evidence.worked_minutes) }, { label: "Recorded idle", value: formatDuration(evidence.idle_minutes) }, { label: "Unproductive apps", value: formatDuration(evidence.unproductive_minutes) }, { label: "Unproductive app share", value: evidence.unproductive_percent == null ? "Unknown" : `${Math.round(evidence.unproductive_percent * 10) / 10}%` }].map(item => <div key={item.label} className="rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2"><p className="text-[10px] text-dark-text3">{item.label}</p><strong className="mt-1 block text-xs font-semibold tabular-nums">{item.value}</strong></div>)}</div><div className="flex flex-wrap items-center gap-2"><span className="text-[11px] text-dark-text3">Open daily evidence{flag.kind === "recurring" ? ` (${evidence.occurrence_days} qualifying days)` : ""}:</span>{(evidence.dates.length ? evidence.dates : [flag.date]).map(date => <button key={date} type="button" disabled={saving} onClick={() => onEvidence(date)} className="flex items-center gap-1 rounded-md bg-indigo-500/10 px-2 py-1 text-[10px] font-semibold text-indigo-600 disabled:opacity-50 dark:text-indigo-300">{date}<ExternalLink size={10} /></button>)}</div></div>
      <form onSubmit={async event => {
        event.preventDefault(); setSaving(true); setError(""); setSaved(false);
        try {
          const result = await onSave({ status: targetStatus, explanation: explanation.trim(), assignee_id: owner ? Number(owner) : null, next_action: nextAction.trim(), start_date: startDate, end_date: endDate, expected_updated_at: expectedUpdatedAt });
          setExpectedUpdatedAt(result.updated_at);
          setSaved(true);
        } catch (reason) { setError(message(reason)); if (reason instanceof ApiError && reason.status === 409) setConflict(true); }
        finally { setSaving(false); }
      }} className="space-y-3 border-t border-dark-border pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h5 className="text-xs font-semibold">Review outcome</h5><StatusBadge status={flag.status} /></div>
        <p className="text-[10px] text-dark-text3">Flagged → Reviewed → Explained or Confirmed issue → Follow-up completed. Notes and ownership can be updated at the current status.</p>
        <fieldset disabled={!canEdit || saving} className="space-y-3"><div className="grid gap-3 sm:grid-cols-2"><label className="text-[11px] text-dark-text2"><span className="mb-1.5 block">Status</span><select value={targetStatus} onChange={event => { setStatus(event.target.value as WorkfolioReviewStatus); setSaved(false); }} className={fieldClass}>{options.map(value => <option key={value} value={value}>{STATUS_LABELS[value]}</option>)}</select></label><label className="text-[11px] text-dark-text2"><span className="mb-1.5 block">Owner{targetStatus === "confirmed_issue" ? " (required)" : ""}</span><select value={owner} required={targetStatus === "confirmed_issue"} onChange={event => { setOwner(event.target.value); setSaved(false); }} className={fieldClass}><option value="">Unassigned</option>{flag.assignee_id != null && !owners.some(item => item.id === flag.assignee_id) && <option value={flag.assignee_id}>User #{flag.assignee_id} (unavailable)</option>}{owners.map(item => <option key={item.id} value={item.id}>{item.name} · {item.email}</option>)}</select></label></div><label className="block text-[11px] text-dark-text2"><span className="mb-1.5 block">Explanation / review notes{needsExplanation ? " (required)" : ""}</span><textarea value={explanation} required={needsExplanation} maxLength={20000} rows={3} onChange={event => { setExplanation(event.target.value); setSaved(false); }} placeholder="Record the context and evidence reviewed." className={fieldClass} /></label><label className="block text-[11px] text-dark-text2"><span className="mb-1.5 block">Next action{targetStatus === "confirmed_issue" ? " (required)" : ""}</span><textarea value={nextAction} required={targetStatus === "confirmed_issue"} maxLength={2000} rows={2} onChange={event => { setNextAction(event.target.value); setSaved(false); }} placeholder="Describe the follow-up and expected outcome." className={fieldClass} /></label>{canEdit && <div className="flex justify-end"><button type="submit" disabled={conflict} className="btn-primary h-9 disabled:opacity-50">{saving ? "Saving…" : "Save review"}</button></div>}</fieldset>
        {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-500/20 bg-rose-500/5 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"><span>{error}{conflict ? " Your draft is kept. Load the latest saved review and compare its history before saving again." : ""}</span>{conflict && <button type="button" disabled={saving} onClick={async () => { setSaving(true); const latest = await onReload(); if (latest) { setExpectedUpdatedAt(latest.updated_at); setConflict(false); setError(""); } setSaving(false); }} className="shrink-0 font-semibold underline">Load latest review</button>}</div>}
        {saved && <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">Review saved for this page.</p>}
      </form>
    </div>
  </WorkfolioRecordModal>;
}
