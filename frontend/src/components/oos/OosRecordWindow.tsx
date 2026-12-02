import { ConnectedReachoutsTab } from "../customer-master/ConnectedCustomerTabs";
import { connectedRecordKey } from "../customer-master/connectedCustomerFields";
import { CustomPageRecordTags } from "../custom-pages/CustomPageRecordTags";
import { InventoryContextSelect } from "../inventory/InventoryContextSelect";
import { useDialogAppearance } from "../ui/DialogAppearance";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CheckCircle2, RefreshCw } from "lucide-react";
import { Modal } from "../panel/Modal";
import { WorkspaceRecordSkeleton } from "../loading/SopWorkspaceSkeletons";
import { Badge, control, date, headerBadge, input, localDeadline, moneyGroups, OpsTabs, Panel, sectionTitle, utcDeadline } from "../operations/workspacePresentation";
import { oosWorkspaceApi, type OosActivity, type OosAssignee, type OosCaseDetail, type OosInvestigation, type OosNote, type OosTask } from "../../lib/oosWorkspaceApi";
import { CaseHeaderContext, ConnectedRecords, ContactAndChoices, Evidence, EvidenceTrail, InventoryChecklist, InvestigationContext, InvestigationHistory, RelatedCases, ResolutionChecks } from "./oosRecordPresentation";

const CASE_TABS = [{ key: "overview", label: "Overview" }, { key: "contact", label: "Contact and choices" }, { key: "resolution", label: "Resolution checks" }, { key: "notes", label: "Notes and tasks" }, { key: "investigation", label: "Listings investigation" }, { key: "tools", label: "Connected tools" }] as const;
const INVESTIGATION_TABS = [{ key: "overview", label: "Overview" }, { key: "checklist", label: "Inventory checklist" }, { key: "cases", label: "Related cases" }, { key: "notes", label: "Notes and tasks" }] as const;
type RecordKind = "cases" | "investigations";

function Activity({ rows }: { rows: OosActivity[] }) {
  return <Panel title="Audit history">{rows.length ? <ol className="space-y-3">{rows.map(row => <li key={row.id} className="text-xs"><p className="whitespace-pre-wrap break-words text-dark-text">{row.body || row.action?.replaceAll("_", " ")}</p><p className="mt-1 text-dark-text2">{[row.actor_name, date(row.created_at)].filter(Boolean).join(" · ")}</p></li>)}</ol> : <p className="text-xs text-dark-text2">No work recorded yet.</p>}</Panel>;
}

function WorkEditor({ record, kind, people, canEdit, busy, run }: {
  record: OosCaseDetail | OosInvestigation; kind: RecordKind; people: OosAssignee[]; canEdit: boolean; busy: boolean;
  run: (work: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [owner, setOwner] = useState(record.owner_id == null ? "" : String(record.owner_id));
  const [next, setNext] = useState(record.next_action || "");
  const [due, setDue] = useState(localDeadline(record.due_at));
  const changed = owner !== (record.owner_id == null ? "" : String(record.owner_id)) || next !== (record.next_action || "") || due !== localDeadline(record.due_at);
  return <Panel title="Assignment and work"><form className="space-y-3" onSubmit={event => { event.preventDefault(); void run(() => oosWorkspaceApi.work(kind, record.id, { version: record.version, owner_id: owner ? Number(owner) : null, next_action: next, due_at: utcDeadline(due) })); }}>
    <label className="block text-xs font-semibold text-dark-text2">Assigned person<InventoryContextSelect aria-label="Assigned person" value={owner} onChange={event => setOwner(event.target.value)} disabled={!canEdit || busy} className={`${input} mt-1`}><option value="">Unassigned</option>{record.owner_id != null && !people.some(person => person.id === record.owner_id) && <option value={record.owner_id}>{record.owner_name || "Current owner"}</option>}{people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</InventoryContextSelect></label>
    <label className="block text-xs font-semibold text-dark-text2">Next action<input value={next} maxLength={1000} onChange={event => setNext(event.target.value)} disabled={!canEdit || busy} className={`${input} mt-1`} /></label>
    <label className="block text-xs font-semibold text-dark-text2">Due · your local time<input type="datetime-local" value={due} onChange={event => setDue(event.target.value)} disabled={!canEdit || busy} className={`${input} mt-1`} /></label>
    {canEdit && <button type="submit" disabled={busy || !changed} className={`${control} btn-primary`}>Save assignment</button>}
  </form></Panel>;
}

function useWorkDrafts() {
  const [note, setNote] = useState(""); const [title, setTitle] = useState("");
  const [owner, setOwner] = useState(""); const [due, setDue] = useState("");
  const noteKey = useRef(crypto.randomUUID()); const taskKey = useRef(crypto.randomUUID());
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return { note, setNote, title, setTitle, owner, setOwner, due, setDue, noteKey, taskKey,
    clearNote: () => { if (alive.current) { setNote(""); noteKey.current = crypto.randomUUID(); } },
    clearTask: () => { if (alive.current) { setTitle(""); taskKey.current = crypto.randomUUID(); } },
  };
}

function NotesAndTasks({ record, kind, people, canEdit, busy, run, drafts, stacked = false }: {
  record: { id: string; notes: OosNote[]; tasks: OosTask[] }; kind: RecordKind; people: OosAssignee[];
  canEdit: boolean; busy: boolean; run: (work: () => Promise<unknown>) => Promise<boolean>; drafts: ReturnType<typeof useWorkDrafts>; stacked?: boolean;
}) {
  const { note, setNote, title, setTitle, owner, setOwner, due, setDue, noteKey, taskKey } = drafts;
  // A network retry keeps its key until the draft changes, preventing duplicate submissions.
  return <div className={`grid min-w-0 gap-4 ${stacked ? "" : "lg:grid-cols-2"}`}><Panel title="Internal notes">
    {canEdit && <form onSubmit={event => { event.preventDefault(); void run(() => oosWorkspaceApi.note(kind, record.id, { body: note.trim(), request_id: noteKey.current })).then(ok => { if (ok) drafts.clearNote(); }); }} className="mb-4 space-y-2"><label className="block text-xs text-dark-text2">Add internal note<textarea required maxLength={10000} value={note} onChange={event => { setNote(event.target.value); noteKey.current = crypto.randomUUID(); }} disabled={busy} className={`${input} mt-1 min-h-24`} placeholder="Record what was checked" /></label><button disabled={busy || !note.trim()} className={`${control} btn-secondary`}>Add note</button></form>}
    <ul className="space-y-3">{record.notes.map(row => <li key={row.id} className="border-t border-dark-border pt-3 text-xs"><p className="whitespace-pre-wrap break-words text-dark-text">{row.body}</p><p className="mt-1 text-dark-text2">{[row.author_name || row.actor_name, date(row.created_at)].filter(Boolean).join(" · ")}</p></li>)}</ul>{!record.notes.length && <p className="text-xs text-dark-text2">No internal notes yet.</p>}
  </Panel><Panel title="Tasks">
    {canEdit && <form className="mb-4 space-y-2" onSubmit={event => { event.preventDefault(); void run(() => oosWorkspaceApi.task(kind, record.id, { title: title.trim(), owner_id: owner ? Number(owner) : null, due_at: utcDeadline(due), request_id: taskKey.current })).then(ok => { if (ok) drafts.clearTask(); }); }}>
      <label className="block text-xs text-dark-text2">Next task<input required maxLength={500} value={title} onChange={event => { setTitle(event.target.value); taskKey.current = crypto.randomUUID(); }} disabled={busy} className={`${input} mt-1`} /></label>
      <label className="block text-xs text-dark-text2">Task owner<InventoryContextSelect aria-label="Task owner" value={owner} onChange={event => { setOwner(event.target.value); taskKey.current = crypto.randomUUID(); }} disabled={busy} className={`${input} mt-1`}><option value="">Unassigned</option>{people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</InventoryContextSelect></label>
      <label className="block text-xs text-dark-text2">Task due · your local time<input type="datetime-local" value={due} onChange={event => { setDue(event.target.value); taskKey.current = crypto.randomUUID(); }} disabled={busy} className={`${input} mt-1`} /></label>
      <button disabled={busy || !title.trim()} className={`${control} btn-secondary`}>Add task</button>
    </form>}
    <ul className="space-y-3">{record.tasks.map(task => { const complete = task.completed || !!task.completed_at || task.status === "completed"; return <li key={task.id} className="flex items-start gap-2 border-t border-dark-border pt-3 text-xs"><button type="button" disabled={!canEdit || busy} aria-label={`${complete ? "Reopen" : "Complete"} ${task.title}`} aria-pressed={complete} onClick={() => void run(() => oosWorkspaceApi.completeTask(kind, record.id, task.id, !complete))} className={`${control} shrink-0 px-2 ${complete ? "text-emerald-700 dark:text-emerald-300" : "text-dark-text2"}`}><CheckCircle2 size={18} aria-hidden="true" /></button><div className="min-w-0"><p className={`whitespace-pre-wrap break-words text-dark-text ${complete ? "line-through" : ""}`}>{task.title}</p>{(task.owner_name || task.due_at) && <p className="mt-1 text-dark-text2">{[task.owner_name, task.due_at ? date(task.due_at) : ""].filter(Boolean).join(" · ")}</p>}{task.completed_at && <p className="mt-1 text-dark-text2">Completed {date(task.completed_at)}</p>}</div></li>; })}</ul>{!record.tasks.length && <p className="text-xs text-dark-text2">No tasks yet.</p>}
  </Panel></div>;
}

function InvestigationCreation({ record, canEdit, busy, run, onOpen }: { record: OosCaseDetail; canEdit: boolean; busy: boolean; run: (work: () => Promise<unknown>) => Promise<boolean>; onOpen: (id: string) => void }) {
  const vendors = [...new Map(record.lines.filter(line => line.vendor_key).map(line => [line.vendor_key!, line.vendor_name || line.vendor_key!])).entries()];
  const [vendor, setVendor] = useState(vendors[0]?.[0] || ""); const [scope, setScope] = useState(""); const [reason, setReason] = useState("");
  const key = useRef(crypto.randomUUID());
  return <Panel title="Listings investigation">
    {record.investigation && <div className="mb-3 space-y-2 rounded-md border border-dark-border p-3 text-xs">
      <p className="font-bold text-dark-text">{record.investigation.vendor_name || record.investigation.vendor_key}</p>
      <p className="text-dark-text2">{record.investigation.id}</p>
      <div className="flex flex-wrap items-center gap-2"><Badge>{record.investigation.status.replaceAll("_", " ")}</Badge><span className="text-dark-text2">{record.investigation.owner_name || "Unassigned"}</span></div>
      <p className="whitespace-pre-wrap break-words text-dark-text2">{record.investigation.issue_scope}</p>
      {record.investigation.next_action && <p className="text-dark-text">{record.investigation.next_action}</p>}
    </div>}
    {!record.investigation_id && <p className="mb-3 text-xs text-dark-text2">No open investigation linked yet.</p>}
    {record.investigation_id ? <button type="button" onClick={() => onOpen(record.investigation_id!)} className={`${control} font-bold text-indigo-700 dark:text-indigo-300`}>Open linked investigation</button> : vendors.length ? <form className="space-y-3" onSubmit={event => { event.preventDefault(); let linkedId: string | undefined; void run(async () => { const result = await oosWorkspaceApi.investigate({ vendor_key: vendor, issue_scope: scope.trim(), reason: reason.trim(), case_ids: [record.id], request_id: key.current }); linkedId = result.id; }).then(saved => { if (saved && linkedId) onOpen(linkedId); }); }}>
    <label className="block text-xs text-dark-text2">Vendor<InventoryContextSelect aria-label="Vendor" value={vendor} onChange={event => { setVendor(event.target.value); key.current = crypto.randomUUID(); }} disabled={!canEdit || busy} className={`${input} mt-1`}>{vendors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</InventoryContextSelect></label>
    <label className="block text-xs text-dark-text2">Affected styles and stores<input required maxLength={500} value={scope} onChange={event => { setScope(event.target.value); key.current = crypto.randomUUID(); }} disabled={!canEdit || busy} className={`${input} mt-1`} /></label>
    <label className="block text-xs text-dark-text2">Reason<textarea required maxLength={2000} value={reason} onChange={event => { setReason(event.target.value); key.current = crypto.randomUUID(); }} disabled={!canEdit || busy} className={`${input} mt-1 min-h-20`} /></label>
    {canEdit && <button disabled={busy || !scope.trim() || !reason.trim()} className={`${control} btn-primary`}>Create or link investigation</button>}
  </form> : <p className="text-xs text-dark-text2">Map the unavailable item to its vendor before opening an investigation.</p>}<InvestigationHistory record={record} onOpen={onOpen} /></Panel>;
}

export default function OosRecordWindow({ pageId, recordId, kind = "cases", canEdit: editOverride, onClose, onSaved, onOpen, cohort }: {
  pageId?: string; recordId: string; kind?: RecordKind; canEdit?: boolean; onClose: () => void; onSaved: () => void; onOpen: (id: string, kind: RecordKind) => void;
  cohort?: { start?: string; end?: string };
}) {
  const appearance = useDialogAppearance();
  const tabsId = useId();
  const workDrafts = useWorkDrafts();
  const [serverCanEdit, setServerCanEdit] = useState(false);
  const canEdit = editOverride ?? serverCanEdit;
  const [record, setRecord] = useState<OosCaseDetail | OosInvestigation | null>(null); const [people, setPeople] = useState<OosAssignee[]>([]);
  const [tab, setTab] = useState("overview"); const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false); const [revision, setRevision] = useState(0);
  const [needsReload, setNeedsReload] = useState(false);
  const ready = useRef(false);
  const mounted = useRef(true); useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const abort = new AbortController();
    ready.current = false; setNeedsReload(true); setError("");
    const read = kind === "cases" ? oosWorkspaceApi.case(recordId, abort.signal) : oosWorkspaceApi.investigation(recordId, abort.signal, cohort);
    void read.then(value => {
      if (abort.signal.aborted) return;
      setRecord(value); ready.current = true; setNeedsReload(false);
    }).catch(reason => {
      if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load this record");
    });
    return () => abort.abort();
  }, [recordId, kind, revision, cohort?.start, cohort?.end]);
  useEffect(() => { const abort = new AbortController(); void oosWorkspaceApi.assignees(abort.signal).then(value => { if (!abort.signal.aborted) { setPeople(value.users); setServerCanEdit(value.can_edit === true); } }).catch(reason => { if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load staff"); }); return () => abort.abort(); }, []);
  const saving = useRef(false);
  const run = useCallback(async (work: () => Promise<unknown>) => {
    if (!canEdit || saving.current || !ready.current || !mounted.current) return false;
    saving.current = true; setBusy(true); setError(""); setNotice("");
    let committed = false;
    try {
      await work(); committed = true;
      if (!mounted.current) return true;
      ready.current = false; setNeedsReload(true);
      const updated = kind === "cases" ? await oosWorkspaceApi.case(recordId) : await oosWorkspaceApi.investigation(recordId, undefined, cohort);
      if (mounted.current) {
        setRecord(updated); ready.current = true; setNeedsReload(false);
        setNotice("Saved"); onSaved();
      }
      return true;
    } catch (reason) {
      if (mounted.current) {
        const message = reason instanceof Error ? reason.message : "Could not save this work";
        setError(committed ? `Saved, but the latest record could not be loaded. Reload before editing. ${message}` : message);
        if (committed) onSaved();
      }
      return committed;
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [canEdit, kind, recordId, onSaved, cohort?.start, cohort?.end]);
  const customer = kind === "cases" ? record as OosCaseDetail | null : null;
  const sharedTabs = Boolean(pageId && kind === "cases");
  const recordTabs = sharedTabs ? [CASE_TABS[0], { key: "work", label: "Work" }, { key: "tags", label: "Tags" }, ...CASE_TABS.slice(1)] : kind === "cases" ? CASE_TABS : INVESTIGATION_TABS;
  const workRow = useMemo(() => ({ _row_id: recordId, "Order Number": customer?.order_number || "", Store: customer?.store || customer?.channel || "", "Customer Name": customer?.customer_name || "" }), [recordId, customer?.order_number, customer?.store, customer?.channel, customer?.customer_name]);

  const investigation = kind === "investigations" ? record as OosInvestigation | null : null;
  return <Modal workspace formDialog busy={busy} ariaLabel={kind === "cases" ? "Out of Stock customer case" : "Vendor inventory investigation"} width={1220} onClose={onClose}
    title={<span className="block min-w-0"><span className="flex min-w-0 flex-wrap items-center gap-2"><span className="text-[10px] font-bold uppercase text-dark-text2">{kind === "cases" ? "Customer case" : "Vendor investigation"}</span><span className="break-all font-bold">{customer?.order_number || investigation?.vendor_name || investigation?.vendor_key || recordId}</span>{customer?.channel && <span className="text-xs font-semibold text-dark-text2">{customer.channel}</span>}{record && <span className={headerBadge}>{customer?.stage_label || investigation?.status.replaceAll("_", " ")}</span>}</span>{customer && <CaseHeaderContext record={customer} />}{investigation?.issue_scope && <span className="mt-1 block whitespace-pre-wrap break-words text-xs font-normal text-dark-text2">{investigation.issue_scope}</span>}</span>}
    toolbar={<OpsTabs id={tabsId} panelId={`${tabsId}-panel`} tabs={recordTabs.map(item => appearance === "inventory" && item.key === "overview" ? { ...item, label: "Info" } : item)} active={tab} onChange={setTab} label="Record sections" />}
    footer={<span className="text-xs text-dark-text2">{notice}</span>}>
    <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="min-w-0 space-y-4 p-4 sm:p-5">{error && <p role="alert" className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-800 dark:text-rose-300">{error}<button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)} className={`${control} ml-2 underline`}>Reload record</button></p>}
      {!record && !error && <WorkspaceRecordSkeleton name={kind === "cases" ? "Out of Stock customer case" : "vendor inventory investigation"} layout="split" />}
      {pageId && sharedTabs && record?.id === recordId && tab === "work" && <ConnectedReachoutsTab key={`${pageId}:${recordId}`} row={workRow} recordKey={connectedRecordKey(workRow, `${pageId}:inventory-oos-cases:${recordId}`)} pageId={pageId} sourceKey="inventory-oos-cases" rowId={recordId} canEdit={canEdit && !busy && !needsReload} allowedAssignees={people} />}
      {pageId && sharedTabs && record?.id === recordId && tab === "tags" && <CustomPageRecordTags key={`${pageId}:${recordId}`} pageId={pageId} sourceKey="inventory-oos-cases" rowId={recordId} canEdit={canEdit && !busy && !needsReload} />}
      {record && tab === "overview" && <><div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-4"><Panel title="What to do next">
          <p className="whitespace-pre-wrap break-words text-sm font-semibold text-dark-text">{record.next_action || "Review the issue scope and record the next action."}</p>
          {record.due_at && <p className="mt-2 text-xs text-dark-text2">{date(record.due_at)}{customer?.overdue ? " · Overdue" : ""}</p>}
          {customer && <>
            <div className="my-4 border-t border-dark-border pt-3"><span className="text-xs text-dark-text2">Affected item value</span><p className="mt-1 text-lg font-bold text-dark-text">{moneyGroups(customer.affected_value_by_currency)}</p>{customer.unpriced_lines > 0 && <p className="mt-1 text-xs text-dark-text2">{customer.unpriced_lines} lines awaiting price verification</p>}<p className="mt-2 text-xs leading-relaxed text-dark-text2">Only unresolved unavailable units, after line discounts and excluding shipping and tax. This is not automatically lost revenue.</p></div>
            {customer.first_contact_age_hours != null && <p className="mt-1 text-xs text-dark-text2">First-contact age {Math.floor(customer.first_contact_age_hours)} hours</p>}
            <div className="my-3 flex flex-wrap gap-1">{customer.flags.map(flag => <Badge key={flag} tone="warn">{flag.replaceAll("_", " ")}</Badge>)}</div>
            <EvidenceTrail record={customer} onTab={setTab} />
          </>}
          {investigation?.reason && <p className="mt-3 whitespace-pre-wrap break-words text-xs text-dark-text2">{investigation.reason}</p>}
        </Panel>{investigation && <InvestigationContext record={investigation} />}</div>
        <div className="min-w-0 space-y-4"><WorkEditor key={`${record.id}-${record.version}`} record={record} kind={kind} people={people} canEdit={canEdit && !needsReload} busy={busy} run={run} /><NotesAndTasks record={record} kind={kind} people={people} canEdit={canEdit && !needsReload} busy={busy} run={run} drafts={workDrafts} stacked /></div>
      </div>
        {customer && <Panel title="Unavailable items"><div className="space-y-3">{customer.lines.map(line => <div key={line.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border pb-3 text-xs"><div><p className="font-bold text-dark-text">{[line.sku, line.color, line.size].filter(Boolean).join(" · ")}</p>{line.vendor_name && <p className="mt-1 text-dark-text2">{line.vendor_name}</p>}</div><div className="text-dark-text2">{line.affected_quantity != null ? `${line.affected_quantity} affected units` : "Quantity needs verification"}{line.resolved_quantity > 0 && ` · ${line.resolved_quantity} resolved`}</div></div>)}</div></Panel>}
        {investigation && <Panel title="Finding and correction"><InvestigationFinding key={`${investigation.id}-${investigation.version}`} record={investigation} canEdit={canEdit && !needsReload} busy={busy} run={run} /></Panel>}
      </>}
      {customer && tab === "contact" && <ContactAndChoices record={customer} />}
      {customer && tab === "resolution" && <><ResolutionChecks record={customer} /><Panel title="Expected action and recorded outcome"><Evidence rows={customer.resolutions} empty="Outcome evidence is required before this case can be completed." /></Panel><Panel title="Source claims awaiting verification"><Evidence rows={customer.source_claims} empty="No unverified source claims." /></Panel><QuantityConfirmation key={`${customer.id}-${customer.version}`} record={customer} canEdit={canEdit && !needsReload} busy={busy} run={run} /></>}
      {record && tab === "notes" && <><WorkEditor key={`${record.id}-${record.version}`} record={record} kind={kind} people={people} canEdit={canEdit && !needsReload} busy={busy} run={run} /><NotesAndTasks record={record} kind={kind} people={people} canEdit={canEdit && !needsReload} busy={busy} run={run} drafts={workDrafts} /><Activity rows={record.activity} /></>}
      {customer && tab === "investigation" && <InvestigationCreation record={customer} canEdit={canEdit && !needsReload} busy={busy} run={run} onOpen={id => onOpen(id, "investigations")} />}
      {customer && tab === "tools" && <ConnectedRecords record={customer} onInvestigation={id => onOpen(id, "investigations")} />}
      {investigation && tab === "checklist" && <><InventoryChecklist record={investigation} /><button type="button" className={`${control} btn-secondary`} onClick={() => setTab("overview")}>{canEdit ? "Record finding and read-back evidence" : "Review finding and read-back evidence"}</button></>}
      {investigation && tab === "cases" && <RelatedCases record={investigation} onOpen={id => onOpen(id, "cases")} />}
    </div>
  </Modal>;
}

function InvestigationFinding({ record, canEdit, busy, run }: { record: OosInvestigation; canEdit: boolean; busy: boolean; run: (work: () => Promise<unknown>) => Promise<boolean> }) {
  const [status, setStatus] = useState(record.status); const [cause, setCause] = useState(record.cause || ""); const [correction, setCorrection] = useState(record.correction || ""); const [url, setUrl] = useState(record.evidence_url || ""); const [verified, setVerified] = useState(localDeadline(record.verified_at)); const [checks, setChecks] = useState<Record<string, boolean>>(Object.fromEntries((record.checklist || []).map(item => [item.title, item.status === "Verified"])));
  return <form className="space-y-3" onSubmit={event => { event.preventDefault(); void run(() => oosWorkspaceApi.work("investigations", record.id, { version: record.version, status, cause, correction, evidence_url: url || null, verified_at: utcDeadline(verified), checklist: checks })); }}>
    <label className="block text-xs text-dark-text2">Status<InventoryContextSelect aria-label="Status" value={status} onChange={event => setStatus(event.target.value)} disabled={!canEdit || busy} className={`${input} mt-1`}>{["open", "checking", "waiting_for_vendor", "correction_applied", "verify", "closed"].map(value => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}</InventoryContextSelect></label>
    <label className="block text-xs text-dark-text2">Cause or documented finding<textarea value={cause} maxLength={2000} onChange={event => setCause(event.target.value)} disabled={!canEdit || busy} className={`${input} mt-1 min-h-20`} /></label>
    <label className="block text-xs text-dark-text2">Corrective action<textarea value={correction} maxLength={2000} onChange={event => setCorrection(event.target.value)} disabled={!canEdit || busy} className={`${input} mt-1 min-h-20`} /></label>
    <label className="block text-xs text-dark-text2">Read-back evidence URL<input type="url" value={url} maxLength={2000} onChange={event => setUrl(event.target.value)} disabled={!canEdit || busy} className={`${input} mt-1`} /></label>
    <label className="block text-xs text-dark-text2">Read-back observed · your local time<input type="datetime-local" value={verified} onChange={event => setVerified(event.target.value)} disabled={!canEdit || busy} className={`${input} mt-1`} /></label>
    <fieldset className="space-y-2"><legend className={`${sectionTitle} mb-2`}>Verified checklist evidence</legend>{Object.entries(checks).map(([title, checked]) => <label key={title} className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-dark-text"><input type="checkbox" checked={checked} disabled={!canEdit || busy} onChange={event => setChecks(previous => ({ ...previous, [title]: event.target.checked }))} className="h-4 w-4 accent-indigo-600" />{title}</label>)}</fieldset>
    {canEdit && <button disabled={busy} className={`${control} btn-secondary inline-flex items-center gap-2`}><RefreshCw size={13} aria-hidden="true" />Save finding</button>}

  </form>;
}

function QuantityConfirmation({ record, canEdit, busy, run }: { record: OosCaseDetail; canEdit: boolean; busy: boolean; run: (work: () => Promise<unknown>) => Promise<boolean> }) {
  const eligible = record.lines.filter(line => line.identity_verified && line.ordered_quantity != null);
  const [lineId, setLineId] = useState(eligible[0]?.id || ""); const [quantity, setQuantity] = useState(""); const [source, setSource] = useState("");
  const key = useRef(crypto.randomUUID()); const line = eligible.find(value => value.id === lineId);
  if (!canEdit || !eligible.length) return null;
  return <Panel title="Confirm unavailable units"><form className="grid gap-3 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); void run(() => oosWorkspaceApi.confirmQuantity(record.id, { version: record.version, line_id: lineId, quantity: Number(quantity), source_reference: source.trim(), request_id: key.current })); }}>
    <label className="text-xs text-dark-text2">Original order line<InventoryContextSelect aria-label="Original order line" value={lineId} onChange={event => { setLineId(event.target.value); key.current = crypto.randomUUID(); }} disabled={busy} className={`${input} mt-1`}>{eligible.map(value => <option key={value.id} value={value.id}>{value.sku} · {value.ordered_quantity} ordered</option>)}</InventoryContextSelect></label>
    <label className="text-xs text-dark-text2">Confirmed unavailable quantity<input type="number" required min={1} max={line?.ordered_quantity || undefined} step={1} value={quantity} onChange={event => { setQuantity(event.target.value); key.current = crypto.randomUUID(); }} disabled={busy} className={`${input} mt-1`} /></label>
    <label className="text-xs text-dark-text2 sm:col-span-2">Source evidence reference<input required maxLength={2000} value={source} onChange={event => { setSource(event.target.value); key.current = crypto.randomUUID(); }} disabled={busy} className={`${input} mt-1`} /></label>
    <button disabled={busy || !quantity || !source.trim()} className={`${control} btn-secondary w-fit`}>Save confirmed quantity</button>
  </form></Panel>;
}
