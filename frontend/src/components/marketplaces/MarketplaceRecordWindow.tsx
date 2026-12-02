import { useEffect, useRef, useState } from "react";
import { Check, Plus } from "lucide-react";
import { marketplaceWorkspaceApi as api, type MarketplaceWorkDetail, type MarketplaceWorkStatus } from "../../lib/marketplaceWorkspaceApi";
import { Modal } from "../panel/Modal";
import { WorkspaceRecordSkeleton } from "../loading/SopWorkspaceSkeletons";
import { Badge, ExternalLink, Panel, control, headerBadge, input, localDeadline, sectionTitle, utcDeadline } from "../operations/workspacePresentation";
import { canVerifyMarketplaceEvidence, marketplaceDate, marketplaceMoney, marketplaceWorkStatus, workStatus } from "./marketplacePresentation";

const button = `${control} inline-flex items-center justify-center gap-1.5 border border-dark-border bg-dark-bg3 px-3 text-xs font-bold text-dark-text hover:bg-dark-bg`;
const primary = `${control} inline-flex items-center justify-center gap-1.5 bg-indigo-600 px-3 text-xs font-bold text-white hover:bg-indigo-700`;
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export default function MarketplaceRecordWindow({ id, canEdit, canVerify = false, assignees, route, onClose, onSaved }: {
  id: string; canEdit: boolean; canVerify?: boolean; assignees: { id: number; name: string }[]; route?: string;
  onClose: () => void; onSaved: () => void;
}) {
  const [record, setRecord] = useState<MarketplaceWorkDetail | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [owner, setOwner] = useState("");
  const [status, setStatus] = useState<Exclude<MarketplaceWorkStatus, "verified">>("open");
  const [nextAction, setNextAction] = useState("");
  const [deadline, setDeadline] = useState("");
  const [note, setNote] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskOwner, setTaskOwner] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const [evidenceUrl, setEvidenceUrl] = useState("");
  const [evidenceAt, setEvidenceAt] = useState("");
  const [expected, setExpected] = useState("");
  const [observed, setObserved] = useState("");
  const [result, setResult] = useState("unknown");
  const [complete, setComplete] = useState(false);
  const [now, setNow] = useState(Date.now);
  const saving = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const requestKeys = useRef<Record<string, { signature: string; id: string }>>({});
  useEffect(() => {
    const expiry = Math.min(...(record?.evidence || []).map(item => Date.parse(item.expires_at || "")).filter(value => Number.isFinite(value) && value > Date.now()));
    if (!Number.isFinite(expiry)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, expiry - Date.now() + 1));
    return () => window.clearTimeout(timer);
  }, [record, now]);
  function requestKey(kind: string, payload: unknown) {
    const signature = JSON.stringify(payload);
    if (requestKeys.current[kind]?.signature !== signature) requestKeys.current[kind] = { signature, id: crypto.randomUUID() };
    return requestKeys.current[kind].id;
  }
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api.work(id, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setRecord(data); setOwner(data.owner_id == null ? "" : String(data.owner_id));
      setStatus(data.status === "verified" ? "awaiting_verification" : data.status);
      setNextAction(data.next_action); setDeadline(localDeadline(data.due_at));
    }).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load work."); });
    return () => controller.abort();
  }, [id, reload]);
  async function save(action: () => Promise<MarketplaceWorkDetail>, success: string, clear?: () => void) {
    if (saving.current || !canEdit || !record || !mounted.current) return;
    saving.current = true;
    setBusy(true); setError(""); setMessage("");
    try {
      const updated = await action();
      if (!mounted.current) return;
      // Mutation responses contain the next revision. Keep other unsaved drafts intact.
      setRecord(updated);
      clear?.(); onSaved(); setMessage(success);
    } catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : "The update could not be saved."); }
    finally { saving.current = false; if (mounted.current) setBusy(false); }
  }
  function assignmentOptions() {
    return <><option value="">Unassigned</option>{record?.owner_id != null && !assignees.some(person => person.id === record.owner_id) && <option value={record.owner_id}>{record.owner_name || "Current owner"}</option>}{assignees.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</>;
  }
  const effectiveStatus = record ? marketplaceWorkStatus(record, now) : "open";
  const verification = record?.verification === "healthy" && effectiveStatus !== "verified" ? "Not verified" : record?.verification?.replaceAll("_", " ");
  return <Modal workspace formDialog width={1180} busy={busy} onClose={onClose} ariaLabel="Marketplace work record"
    title={<span className="flex min-w-0 flex-wrap items-center gap-2"><span className="text-[10px] uppercase tracking-wider text-dark-text3">Marketplace work</span><span className="break-all font-mono font-bold">{record?.id || id}</span>{record && <span className={headerBadge}>{workStatus(effectiveStatus)}</span>}</span>}
    footer={<div className="flex w-full flex-wrap items-center justify-between gap-2 text-xs text-dark-text3"><span>{record?.channel}{record?.checked_at ? ` · Checked ${marketplaceDate(record.checked_at)}` : ""}</span>{record?.amount_minor != null && <span>{marketplaceMoney(record.amount_minor, record.currency)}</span>}</div>}>
    <fieldset disabled={busy} className="min-w-0 space-y-4 border-0 p-4 sm:p-5">
      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-800 dark:text-rose-300"><span>{error}</span><button className={button} disabled={busy} onClick={() => setReload(value => value + 1)}>Reload record</button></div>}
      {message && <p role="status" className="text-xs font-semibold text-indigo-700 dark:text-indigo-300">{message}</p>}
      {!record && !error && <WorkspaceRecordSkeleton name="Marketplace work record" layout="split" />}
      {record && <>
        <h3 className="text-base font-bold text-dark-text">{record.title}</h3>
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(280px,1fr)]">
          <div className="min-w-0 space-y-4">
            <Panel title="Expected versus observed"><dl className="space-y-4 text-sm"><div><dt className="mb-1 text-xs font-semibold text-dark-text3">Expected</dt><dd className="whitespace-pre-wrap break-words text-dark-text">{record.expected || "Source comparison is not available."}</dd></div><div><dt className="mb-1 text-xs font-semibold text-dark-text3">Observed</dt><dd className="whitespace-pre-wrap break-words text-dark-text">{record.observed || "No current source evidence."}</dd></div></dl>
              {verification && <div className="mt-4"><Badge>{verification}</Badge></div>}
              <div className="mt-5"><h4 className={sectionTitle}>Next action</h4><p className="mt-2 whitespace-pre-wrap break-words text-sm text-dark-text">{record.next_action}</p></div>
              {!!record.source_links?.length && <div className="mt-4 flex flex-wrap gap-3">{record.source_links.map((link, index) => <ExternalLink key={`${link.url}:${index}`} url={link.url}>{link.label || link.source || "Source record"}</ExternalLink>)}</div>}
            </Panel>
            {(record.route || route) && <div className="rounded-md border border-dark-border bg-dark-bg3 p-3 text-xs text-dark-text2"><span className="font-bold">Order route</span> · {record.route || route}</div>}
            {!!record.evidence?.length && <Panel title="Verification evidence"><div className="space-y-3">{record.evidence.map(evidence => <article key={evidence.id} className="space-y-2 border-b border-dark-border pb-3 last:border-0 last:pb-0"><div className="flex flex-wrap items-center gap-2"><Badge tone={evidence.result === "fail" ? "bad" : "neutral"}>{evidence.result}</Badge>{evidence.manual && <Badge>Manual</Badge>}<span className="text-xs text-dark-text3">{marketplaceDate(evidence.observed_at)}{evidence.expires_at ? ` · Expires ${marketplaceDate(evidence.expires_at)}` : ""}</span></div><p className="whitespace-pre-wrap break-words text-xs text-dark-text2">{evidence.observed}</p><ExternalLink url={evidence.source_ref}>Source evidence</ExternalLink>{canVerify && canEdit && effectiveStatus !== "verified" && <button className={`${button} ml-3`} title="Requires the latest complete, passing evidence before it expires" disabled={busy || !canVerifyMarketplaceEvidence(evidence, record.evidence[0]?.id, now)} onClick={() => void save(() => api.verify(id, record.revision, evidence.id), "Source evidence verified.")}><Check size={13} />Verify evidence</button>}</article>)}</div></Panel>}
            <Panel title="Tasks"><div className="space-y-3">{record.tasks?.length ? record.tasks.map(task => <div key={task.id} className="flex items-start gap-3 border-b border-dark-border pb-3"><input type="checkbox" aria-label={`Complete task: ${task.title}`} className="mt-1 h-4 w-4 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 cursor-pointer accent-indigo-600" checked={task.status === "completed"} disabled={!canEdit || busy} onChange={event => void save(() => api.taskStatus(id, task.id, record.revision, event.target.checked ? "completed" : "open"), "Task updated.")} /><div className="min-w-0"><p className="break-words text-sm text-dark-text">{task.title}</p>{(task.owner_name || task.due_at) && <p className="mt-1 text-xs text-dark-text3">{[task.owner_name, marketplaceDate(task.due_at)].filter(Boolean).join(" · ")}</p>}</div></div>) : <p className="text-xs text-dark-text3">No tasks added.</p>}</div>
              {canEdit && <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); void save(() => api.task(id, { revision: record.revision, title: taskTitle.trim(), owner_id: taskOwner ? Number(taskOwner) : null, due_at: utcDeadline(taskDue), request_id: requestKey("task", [taskTitle.trim(), taskOwner, taskDue]) }), "Task added.", () => { setTaskTitle(""); setTaskDue(""); delete requestKeys.current.task; }); }}><label className="block text-xs font-semibold text-dark-text2">Task<input className={`${input} mt-1`} value={taskTitle} onChange={event => setTaskTitle(event.target.value)} maxLength={500} required /></label><div className="grid gap-3 sm:grid-cols-2"><label className="block text-xs font-semibold text-dark-text2">Task owner<select className={`${input} mt-1`} value={taskOwner} onChange={event => setTaskOwner(event.target.value)}>{assignmentOptions()}</select></label><label className="block text-xs font-semibold text-dark-text2">Due ({localZone})<input type="datetime-local" className={`${input} mt-1`} value={taskDue} onChange={event => setTaskDue(event.target.value)} /></label></div><button className={button} disabled={busy || !taskTitle.trim()}><Plus size={13} />Add task</button></form>}
            </Panel>
          </div>
          <div className="min-w-0 space-y-4"><Panel title="Assignment and notes"><div className="space-y-4">
            <label className="block text-xs font-semibold text-dark-text2">Owner<select className={`${input} mt-1`} disabled={!canEdit || busy} value={owner} onChange={event => setOwner(event.target.value)}>{assignmentOptions()}</select></label>
            {canEdit && <button className={button} disabled={busy} onClick={() => void save(() => api.patch(id, { revision: record.revision, owner_id: owner ? Number(owner) : null }), "Assignment saved.")}>Save assignment</button>}
            <label className="block text-xs font-semibold text-dark-text2">Work status<select className={`${input} mt-1`} disabled={!canEdit || busy || effectiveStatus === "verified"} value={effectiveStatus === "verified" ? "verified" : status} onChange={event => setStatus(event.target.value as Exclude<MarketplaceWorkStatus, "verified">)}><option value="open">Open</option><option value="in_progress">In progress</option><option value="awaiting_verification">Awaiting verification</option>{effectiveStatus === "verified" && <option value="verified">Verified</option>}</select></label>
            {canEdit && effectiveStatus !== "verified" && <button className={button} disabled={busy} onClick={() => void save(() => api.patch(id, { revision: record.revision, status }), "Work status saved.")}>Save status</button>}
            <p className="text-xs text-dark-text3">Verification requires current source evidence and an authorized review.</p>
            <label className="block text-xs font-semibold text-dark-text2">Next action<textarea className={`${input} mt-1 min-h-20`} disabled={!canEdit || busy} value={nextAction} onChange={event => setNextAction(event.target.value)} maxLength={2000} /></label>
            <label className="block text-xs font-semibold text-dark-text2">Deadline ({localZone})<input type="datetime-local" className={`${input} mt-1`} disabled={!canEdit || busy} value={deadline} onChange={event => setDeadline(event.target.value)} /></label>
            {canEdit && <button className={button} disabled={busy || !nextAction.trim()} onClick={() => void save(() => api.patch(id, { revision: record.revision, next_action: nextAction.trim(), due_at: utcDeadline(deadline) }), "Next action saved.")}>Save next action</button>}
            {canEdit && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(() => api.note(id, { revision: record.revision, body: note.trim(), request_id: requestKey("note", note.trim()) }), "Note added.", () => { setNote(""); delete requestKeys.current.note; }); }}><label className="block text-xs font-semibold text-dark-text2">Note<textarea className={`${input} mt-1 min-h-24`} value={note} onChange={event => setNote(event.target.value)} maxLength={10000} required /></label><button className={button} disabled={busy || !note.trim()}>Add note</button></form>}
            {record.notes?.map(item => <article key={item.id} className="rounded-md bg-dark-bg3 p-3"><p className="whitespace-pre-wrap break-words text-sm text-dark-text">{item.body}</p><p className="mt-2 text-[11px] text-dark-text3">{[item.author_name, marketplaceDate(item.created_at)].filter(Boolean).join(" · ")}</p></article>)}
          </div></Panel>
          {canVerify && canEdit && <details className="rounded-md border border-dark-border bg-dark-bg2 p-4"><summary className={`${control} ${sectionTitle}`}>Record dated manual evidence</summary><form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); void save(() => { const observedAt = utcDeadline(evidenceAt); if (!observedAt) throw new Error("Enter the evidence observation time."); return api.evidence(id, { revision: record.revision, source_url: evidenceUrl, observed_at: observedAt, expected, observed, result, coverage_complete: complete, request_id: requestKey("evidence", [evidenceUrl, evidenceAt, expected, observed, result, complete]) }); }, "Manual evidence recorded for review.", () => { setEvidenceUrl(""); setObserved(""); delete requestKeys.current.evidence; }); }}>
            <label className="block text-xs font-semibold text-dark-text2">Source URL<input type="url" required maxLength={2000} className={`${input} mt-1`} value={evidenceUrl} onChange={event => setEvidenceUrl(event.target.value)} /></label><label className="block text-xs font-semibold text-dark-text2">Observed at ({localZone})<input type="datetime-local" required className={`${input} mt-1`} value={evidenceAt} onChange={event => setEvidenceAt(event.target.value)} /></label><label className="block text-xs font-semibold text-dark-text2">Expected<textarea required maxLength={5000} className={`${input} mt-1`} value={expected} onChange={event => setExpected(event.target.value)} /></label><label className="block text-xs font-semibold text-dark-text2">Observed<textarea required maxLength={5000} className={`${input} mt-1`} value={observed} onChange={event => setObserved(event.target.value)} /></label><label className="block text-xs font-semibold text-dark-text2">Result<select className={`${input} mt-1`} value={result} onChange={event => setResult(event.target.value)}><option value="unknown">Unknown</option><option value="pass">Pass</option><option value="fail">Fail</option></select></label><label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-dark-text2"><input type="checkbox" checked={complete} onChange={event => setComplete(event.target.checked)} />Required coverage is complete</label><button className={primary} disabled={busy}>Record evidence</button>
          </form></details>}
          </div>
        </div>
        <Panel title="Audit history"><ol className="space-y-3">{record.history?.length ? record.history.map(event => <li key={event.id} className="border-b border-dark-border pb-3 text-xs last:border-0"><p className="font-semibold text-dark-text">{event.body || event.action || event.kind}</p><p className="mt-1 text-dark-text3">{[event.actor_name, marketplaceDate(event.created_at)].filter(Boolean).join(" · ")}</p></li>) : <li className="text-xs text-dark-text3">No work changes recorded.</li>}</ol></Panel>
      </>}
    </fieldset>
  </Modal>;
}
