import { InventoryContextSelect } from "../inventory/InventoryContextSelect";
import { useDialogAppearance } from "../ui/DialogAppearance";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, Clock3, RefreshCw, Truck, UserRound } from "lucide-react";
import { Modal } from "../panel/Modal";
import { WorkspaceRecordSkeleton } from "../loading/SopWorkspaceSkeletons";
import { notifyReturnsUpdated, returnsWorkspaceApi, type ReturnAssignees, type ReturnCaseDetail, type ReturnConnections, type ReturnShipment } from "../../lib/returnsWorkspaceApi";
import { dueLabel, evidenceStatus, returnReference, resolutionLabel, returnControl, returnDate, returnDeadlineUtc, returnInput, returnMoney, ReturnConnectionsView, ReturnExternalLink, ReturnNotice, ReturnTabs, RETURN_TIMEZONE, sourceLabel, sectionTitle, headerBadge } from "./returnPresentation";

const TABS = [{ key: "overview", label: "Overview" }, { key: "resolution", label: "Resolution" }, { key: "shipment", label: "Shipment" }, { key: "notes", label: "Notes" }, { key: "tasks", label: "Tasks" }, { key: "tools", label: "Connected tools" }] as const;
type RecordTab = typeof TABS[number]["key"];
const MILESTONES = [["authorized_at", "Return authorized"], ["carrier_accepted_at", "Accepted by carrier"], ["carrier_delivered_at", "Delivered by carrier"], ["warehouse_received_at", "Warehouse receipt confirmed"], ["inspected_at", "Inspection recorded"], ["approved_at", "Decision approved"], ["replacement_shipped_at", "Replacement shipped"], ["closed_at", "Return closed"]] as const;

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2/50 p-4 shadow-sm"><h4 className={`${sectionTitle} mb-3`}>{title}</h4>{children}</section>;
}

const ACTIVITY_PREVIEW = 5;

/** Repeated sync events collapse into one row with a count; the list shows the latest few until expanded. */
function ActivityList({ events }: { events: ReturnCaseDetail["activity"] }) {
  const [expanded, setExpanded] = useState(false);
  if (!events.length) return <p className="text-xs text-dark-text2">No recorded activity yet.</p>;
  const groups: { event: ReturnCaseDetail["activity"][number]; count: number; oldest: string | null | undefined }[] = [];
  for (const event of events) {
    const last = groups.at(-1);
    if (last && last.event.body === event.body && (last.event.actor_name || "") === (event.actor_name || "")) { last.count += 1; last.oldest = event.created_at; }
    else groups.push({ event, count: 1, oldest: event.created_at });
  }
  const visible = expanded ? groups : groups.slice(0, ACTIVITY_PREVIEW);
  return <>
    <ol className={`relative space-y-3 border-l border-dark-border pl-4 ${expanded ? "max-h-96 overflow-y-auto custom-scrollbar pr-1" : ""}`}>{visible.map(({ event, count, oldest }) => <li key={event.id} className="relative text-xs">
      <span aria-hidden="true" className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-dark-bg2 bg-violet-500" />
      <p className="flex flex-wrap items-center gap-2 whitespace-pre-wrap break-words text-dark-text">{event.body}{count > 1 && <span className="rounded-full border border-violet-200 bg-violet-50/80 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300">×{count}</span>}</p>
      <p className="mt-0.5 text-[11px] text-dark-text3">{event.actor_name || "Source import"} · {returnDate(event.created_at)}{count > 1 ? ` – ${returnDate(oldest)}` : ""}</p>
    </li>)}</ol>
    {groups.length > ACTIVITY_PREVIEW && <button type="button" onClick={() => setExpanded(value => !value)} className={`${returnControl} btn-secondary mt-3 text-xs`}>{expanded ? "Show less" : `Show all ${groups.length} entries`}</button>}
  </>;
}

function MoneyBreakdown({ record }: { record: ReturnCaseDetail }) {
  const money = record.money;
  return <Panel title={`${resolutionLabel(record.resolution_types)} · ${returnMoney(money.net_minor, money.currency)} after fees`}>
    <p className="mb-3 text-xs text-dark-text2">{money.state} merchandise value · {record.identity_verified ? "Return identity matched" : "Return match needs verification"}</p>
    <dl className="text-xs text-dark-text">
      <div className="flex flex-wrap justify-between gap-2 border-b border-dark-border py-2"><dt>Returned items · price actually paid</dt><dd className="font-semibold tabular-nums">{returnMoney(money.gross_minor, money.currency)}</dd></div>
      {money.components.filter(fee => fee.payer !== "merchant").map(fee => <div key={fee.id} className="flex flex-wrap justify-between gap-2 border-b border-dark-border py-2"><dt>{fee.label || "Customer deduction"}<span className="mt-1 block text-dark-text2">{fee.approved && fee.payer === "customer" ? "Approved customer deduction" : "Not confirmed as a customer deduction"} · {sourceLabel(fee.source)}</span></dt><dd className="tabular-nums">{returnMoney(fee.amount_minor, fee.currency)}</dd></div>)}
      <div className="flex flex-wrap justify-between gap-2 border-b border-dark-border py-2"><dt>Approved customer deductions</dt><dd className="tabular-nums">− {returnMoney(money.deductions_minor, money.currency)}</dd></div>
      <div className="flex flex-wrap justify-between gap-2 py-3 font-semibold"><dt>Value after fees</dt><dd className="tabular-nums">{returnMoney(money.net_minor, money.currency)}</dd></div>
      <div className="flex flex-wrap justify-between gap-2 border-t border-dark-border py-2"><dt>Expected customer settlement</dt><dd className="tabular-nums">{returnMoney(money.expected_settlement_minor, money.currency)}</dd></div>
      <div className="flex flex-wrap justify-between gap-2 py-2"><dt>Verified successful cash refunds</dt><dd className="tabular-nums">{returnMoney(money.verified_refund_minor, money.currency)}</dd></div>
      <div className="flex flex-wrap justify-between gap-2 py-2"><dt>Pending cash refund</dt><dd className="tabular-nums">{returnMoney(money.pending_refund_minor, money.currency)}</dd></div>
    </dl>
    
    {money.components.some(fee => fee.payer === "merchant") && <div className="mt-4 border-t border-dark-border pt-3"><h5 className="text-xs font-semibold text-dark-text">Merchant costs · separate from customer deductions</h5>{money.components.filter(fee => fee.payer === "merchant").map(fee => <p key={fee.id} className="mt-2 text-xs text-dark-text2">{fee.label}: {returnMoney(fee.amount_minor, fee.currency)} · {sourceLabel(fee.source)}</p>)}</div>}
    {!!money.discrepancies.length && <div className="mt-3"><ReturnNotice>{money.discrepancies.join(" ")}</ReturnNotice></div>}
  </Panel>;
}

function ShipmentDetails({ shipment }: { shipment: ReturnShipment }) {
  return <article className="space-y-2 border-t border-dark-border py-3 text-xs text-dark-text2">
    {/* Only known facts are listed; a sheet-only label link shows as just its source and link. */}
    <p className="font-semibold text-dark-text">{shipment.carrier || `${sourceLabel(shipment.source)} shipment`}{shipment.status && shipment.status !== "unknown" ? ` · ${evidenceStatus(shipment.status)}` : ""}</p>
    {shipment.tracking_number && <p className="break-all font-mono">{shipment.tracking_number}</p>}
    {shipment.accepted_at && <p>Accepted: {returnDate(shipment.accepted_at)}</p>}{shipment.shipped_at && <p>Shipped: {returnDate(shipment.shipped_at)}</p>}{shipment.delivered_at && <p>Delivered: {returnDate(shipment.delivered_at)}</p>}
    {shipment.deadline_at && <p>Shipment deadline: {returnDate(shipment.deadline_at)}</p>}
    <ReturnExternalLink url={shipment.tracking_url}>{shipment.source === "manual" ? "Open tracking / label link" : "View tracking"}</ReturnExternalLink>
  </article>;
}

export default function ReturnRecordWindow({ caseId, canEdit, onClose, onSaved }: { caseId: string; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const appearance = useDialogAppearance();
  const [record, setRecord] = useState<ReturnCaseDetail | null>(null);
  const [directory, setDirectory] = useState<ReturnAssignees | null>(null);
  const [connections, setConnections] = useState<ReturnConnections | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [directoryError, setDirectoryError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [tab, setTab] = useState<RecordTab>("overview");
  const [owner, setOwner] = useState("");
  const [team, setTeam] = useState("");
  const [note, setNote] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskOwner, setTaskOwner] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const [taskEvidence, setTaskEvidence] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const ids = useId();
  const current = useRef({ canEdit, onSaved }); current.current = { canEdit, onSaved };
  const mounted = useRef(true);
  const locked = useRef(false);
  const noteRequest = useRef({ body: "", id: "" });
  const taskRequest = useRef({ body: "", id: "" });
  const assignmentInitialized = useRef(false);
  const refreshRecord = useCallback(() => setRefresh(value => value + 1), []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setLoadError("");
    void returnsWorkspaceApi.case(caseId, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setRecord(value);
      if (!assignmentInitialized.current) { setOwner(value.owner_id == null ? "" : String(value.owner_id)); setTeam(value.owner_team || ""); assignmentInitialized.current = true; }
    }).catch(err => { if (!controller.signal.aborted) setLoadError(err instanceof Error ? err.message : "Could not load return"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [caseId, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    void returnsWorkspaceApi.assignees(controller.signal).then(value => { if (!controller.signal.aborted) { setDirectory(value); setDirectoryError(""); } })
      .catch(err => { if (!controller.signal.aborted) setDirectoryError(err instanceof Error ? err.message : "Team directory is unavailable"); });
    void returnsWorkspaceApi.connections(controller.signal).then(value => { if (!controller.signal.aborted) { setConnections(value); setConnectionError(""); } })
      .catch(err => { if (!controller.signal.aborted) setConnectionError(err instanceof Error ? err.message : "Connection status is unavailable"); });
    return () => controller.abort();
  }, [refresh]);

  const save = async (kind: string, action: () => Promise<ReturnCaseDetail>, after?: () => void) => {
    if (locked.current || !current.current.canEdit) return;
    locked.current = true; setBusy(kind); setNotice(""); setSaveError("");
    try {
      const result = await action();
      if (mounted.current) { setRecord(result); after?.(); setNotice(kind === "complete" ? "Saved. Task completed; return closure still requires verified evidence." : "Saved."); current.current.onSaved(); notifyReturnsUpdated(); }
    } catch (err) { if (mounted.current) setSaveError(`Failed: ${err instanceof Error ? err.message : "Your changes could not be saved"}`); }
    finally { locked.current = false; if (mounted.current) setBusy(""); }
  };
  const addNote = () => {
    const body = note.trim(); if (!body) return;
    if (noteRequest.current.body !== body) noteRequest.current = { body, id: crypto.randomUUID() };
    return save("note", () => returnsWorkspaceApi.addNote(caseId, { body, request_id: noteRequest.current.id }), () => { setNote(""); noteRequest.current = { body: "", id: "" }; });
  };
  const addTask = () => {
    const title = taskTitle.trim(); if (!title) return;
    setNotice("");
    let due: string | null;
    try { due = returnDeadlineUtc(taskDue); } catch (err) { setSaveError(err instanceof Error ? err.message : "Invalid deadline"); return; }
    const input = { title, owner_id: taskOwner ? Number(taskOwner) : null, due_at: due, evidence_url: taskEvidence.trim() || null };
    const body = JSON.stringify(input);
    if (taskRequest.current.body !== body) taskRequest.current = { body, id: crypto.randomUUID() };
    return save("task", () => returnsWorkspaceApi.createTask(caseId, { ...input, request_id: taskRequest.current.id }), () => { setTaskTitle(""); setTaskDue(""); setTaskEvidence(""); taskRequest.current = { body: "", id: "" }; });
  };
  const linkRecord = (label: string) => { setTab("tasks"); setTaskTitle(`Link the verified ${label} record for this return`); setNotice("Pending verification. Assign this linking task and add a deadline, then save it."); setSaveError(""); };
  const replacementExpected = record?.resolution_types.some(value => ["exchange", "instant_exchange"].includes(value)) || record?.outcomes.some(outcome => outcome.type === "exchange");
  const editable = canEdit && !busy && !loading;
  const people = directory?.users || [];
  const teams = [...new Set([...(directory?.teams || []), ...(team ? [team] : [])])];
  const noteForm = <form onSubmit={event => { event.preventDefault(); void addNote(); }} className="space-y-2"><label className="block text-xs font-medium text-dark-text2" htmlFor={`${ids}-note`}>Internal note</label><textarea id={`${ids}-note`} value={note} onChange={event => setNote(event.target.value)} disabled={!editable} maxLength={10000} rows={3} placeholder="Record your findings and the next step" className={`${returnInput} resize-y`} /><button type="submit" disabled={!editable || !note.trim()} className={`${returnControl} btn-secondary`}>{busy === "note" ? "Saving…" : "Add note"}</button></form>;

  return <Modal formDialog busy={!!busy} ariaLabel="Return workspace" width={1760} workspace onClose={onClose} title={<span className="block"><span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wider text-dark-text3">{record ? returnReference(record) : "Return"}{record?.source_return_id && <span className="ml-1.5 font-mono normal-case tracking-normal">· {record.source_return_id}</span>}</span><span className="flex items-center gap-2"><span className="font-mono text-lg font-bold">{record?.order_number || "Order unknown"}</span>{record && <span className={headerBadge}>{record.stage_label}</span>}</span></span>}>
    <div className="min-w-0 space-y-4 p-4 sm:p-5">
      {loading && !record && !loadError && <WorkspaceRecordSkeleton name="return record" />}
      {loadError && <ReturnNotice alert>{loadError} <button type="button" onClick={refreshRecord} className={`${returnControl} ml-2 underline`}>Retry</button></ReturnNotice>}
      {record && <>
        <div className="grid gap-4 rounded-xl border border-dark-border bg-dark-bg3/60 p-4 text-xs shadow-sm sm:grid-cols-2 lg:grid-cols-4">
          <div><span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Stage</span><p className="mt-2 font-semibold text-dark-text">{record.stage_label}</p><p className="mt-1 text-dark-text2">{(record.sources?.length ? record.sources : [record.source]).map(sourceLabel).join(" + ")} · {resolutionLabel(record.resolution_types)}</p></div>
          <div><span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">What to do next</span><p className="mt-2 font-semibold text-dark-text">{record.next_action}</p></div>
          <div title={`Times in ${RETURN_TIMEZONE}`}><span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Deadline</span><p className="mt-2 font-semibold text-dark-text">{dueLabel(record)}</p><p className="mt-1 text-dark-text2">{returnDate(record.due_at)}</p></div>
          <div><span className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">Owner</span><p className="mt-2 font-semibold text-dark-text">{record.owner_name || "Unassigned"}</p><p className="mt-1 text-dark-text2">{record.owner_team || "No team"}</p></div>
        </div>
        <ReturnTabs tabs={TABS.map(item => appearance === "inventory" && item.key === "overview" ? { ...item, label: "Info" } : item)} active={tab} onChange={setTab} id={ids} label="Return record tabs" />
        {saveError && <ReturnNotice alert>{saveError} Your entered work remains here for retry.</ReturnNotice>}
        {notice && <p role="status" className="rounded-md border border-dark-border bg-dark-bg3 px-3 py-2 text-xs text-dark-text">{notice}</p>}
        {!canEdit && <p className="text-xs text-dark-text2">View-only access. An editor can assign returns and save notes or tasks.</p>}
        <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={`${ids}-${tab}`} className="min-w-0 space-y-4">
          {tab === "overview" && <>
            {(record.overdue_reason || record.review_reasons.length > 0) && <ReturnNotice><strong>{record.overdue_reason || "This return needs review."}</strong>{record.review_reasons.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-4">{record.review_reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}</ReturnNotice>}
            <div className="grid min-w-0 gap-4 lg:grid-cols-5"><div className="min-w-0 space-y-4 lg:col-span-3">
              <MoneyBreakdown record={record} />
              <Panel title="Returned items">{record.items.length ? <ul className="space-y-3">{record.items.map(item => <li key={item.id} className="border-b border-dark-border pb-3 text-xs last:border-0 last:pb-0"><p className="font-semibold text-dark-text">{item.description || item.sku || "Item description unknown"}</p><p className="mt-1 font-mono text-dark-text2">{item.sku || "SKU unknown"}</p><p className="mt-1 text-dark-text2">Quantity: {item.quantity ?? "Unknown"} · Paid merchandise: {returnMoney(item.paid_minor, item.currency)}</p><p className="mt-1 text-dark-text2">Reason: {item.reason || "Unknown"} · {resolutionLabel(item.resolution_type ? [item.resolution_type] : [])}</p></li>)}</ul> : <p className="text-xs text-dark-text2">Returned items have not been matched yet.</p>}</Panel>
              <Panel title="Return timeline"><ol className="space-y-3"><li className="flex items-start gap-2 text-xs"><Clock3 size={14} className="mt-0.5 shrink-0 text-dark-text2" aria-hidden="true" /><div className="text-dark-text">Return requested<p className="mt-1 text-dark-text2">{returnDate(record.requested_at)}</p></div></li>{MILESTONES.filter(([key]) => key !== "replacement_shipped_at" || replacementExpected || record.milestones[key]).map(([key, label]) => <li key={key} className="flex items-start gap-2 text-xs">{record.milestones[key] ? <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-dark-accent" aria-hidden="true" /> : <Clock3 size={14} className="mt-0.5 shrink-0 text-dark-text2" aria-hidden="true" />}<div className="text-dark-text">{key === "closed_at" && record.closure_basis === "verified_at" ? "Completion verified in dashboard" : label}<p className="mt-1 text-dark-text2">{record.milestones[key] ? returnDate(record.milestones[key]) : "No verified timestamp"}</p></div></li>)}<li className="rounded-md bg-dark-bg3 p-3 text-xs font-semibold text-dark-text">Current step: {record.next_action}</li></ol></Panel>
              <Panel title="Activity history"><ActivityList events={record.activity} /></Panel>
            </div><div className="min-w-0 space-y-4 lg:col-span-2">
              <Panel title="Ownership and work">
                {directoryError && <ReturnNotice alert>{directoryError}</ReturnNotice>}
                <form onSubmit={event => { event.preventDefault(); void save("assignment", () => returnsWorkspaceApi.assign(caseId, { owner_id: owner ? Number(owner) : null, owner_team: team || null })); }} className="mb-5 space-y-3">
                  <label className="block text-xs font-medium text-dark-text2">Assigned person<InventoryContextSelect aria-label="Assigned person" value={owner} disabled={!editable || !directory} onChange={event => setOwner(event.target.value)} className={`${returnInput} mt-1`}><option value="">Unassigned</option>{owner && !people.some(person => String(person.id) === owner) && <option value={owner}>{record.owner_name || "Previously assigned user"}</option>}{people.map(person => <option key={person.id} value={person.id}>{person.name}{person.team ? ` · ${person.team}` : ""}</option>)}</InventoryContextSelect></label>
                  <label className="block text-xs font-medium text-dark-text2">Assigned team<InventoryContextSelect aria-label="Assigned team" value={team} disabled={!editable || !directory} onChange={event => setTeam(event.target.value)} className={`${returnInput} mt-1`}><option value="">No team</option>{teams.map(value => <option key={value} value={value}>{value}</option>)}</InventoryContextSelect></label>
                  <div className="flex flex-wrap gap-2"><button type="submit" disabled={!editable || !directory} className={`${returnControl} btn-secondary inline-flex items-center gap-1.5`}><UserRound size={14} aria-hidden="true" />{busy === "assignment" ? "Saving…" : "Save assignment"}</button>{directory && <button type="button" disabled={!editable} onClick={() => { const nextTeam = people.find(person => person.id === directory.current_user_id)?.team || null; void save("assignment", () => returnsWorkspaceApi.assign(caseId, { owner_id: directory.current_user_id, owner_team: nextTeam }), () => { setOwner(String(directory.current_user_id)); setTeam(nextTeam || ""); }); }} className={`${returnControl} px-2 text-xs font-semibold text-dark-accent underline`}>Assign to me</button>}</div>
                  {record.source_owner && <p className="text-xs text-dark-text2">Imported owner: {record.source_owner}</p>}
                </form>{noteForm}
              </Panel>
              <Panel title="Related records"><div className="space-y-2">{record.links.filter(link => link.url).map((link, index) => <div key={`${link.source}-${index}`}><ReturnExternalLink url={link.url}>{link.label || sourceLabel(link.source)}</ReturnExternalLink></div>)}</div><button type="button" onClick={() => setTab("tools")} className={`${returnControl} btn-secondary mt-3`}>View connected tools</button></Panel>
              <Panel title="Source evidence"><p className="text-xs text-dark-text2">Source status: {evidenceStatus(record.source_status)}</p><p className="mt-2 text-xs text-dark-text2">Last source observation: {returnDate(record.observed_at)}</p><button type="button" onClick={refreshRecord} disabled={loading || !!busy} className={`${returnControl} btn-secondary mt-3 inline-flex items-center gap-2`}><RefreshCw size={14} aria-hidden="true" />Reload saved evidence</button></Panel>
            </div></div>
          </>}
          {tab === "resolution" && <>
            <MoneyBreakdown record={record} />
            <Panel title="Completion verification">
              {record.outcomes.length ? <div className="space-y-3">{record.outcomes.map(outcome => <article key={outcome.id} className="rounded-md border border-dark-border bg-dark-bg3 p-3 text-xs"><div className="flex flex-wrap justify-between gap-2"><h5 className="font-semibold text-dark-text">{resolutionLabel([outcome.type])}</h5><span className="font-medium text-dark-text">{outcome.verified ? "Verified evidence" : "Pending verification"} · {evidenceStatus(outcome.status)}</span></div><p className="mt-2 text-dark-text2">Expected: {returnMoney(outcome.expected_minor, outcome.currency)} · Verified: {returnMoney(outcome.verified_minor, outcome.currency)}</p><p className="mt-2 text-dark-text2">{sourceLabel(outcome.source)} · {returnDate(outcome.occurred_at)}</p><div className="mt-2"><ReturnExternalLink url={outcome.url}>Review source evidence</ReturnExternalLink></div></article>)}</div> : <ReturnNotice>No verified resolution outcome is linked yet.</ReturnNotice>}
              <div className="mt-3 flex flex-wrap gap-2">{record.links.filter(link => ["shopify", "redo"].includes(link.source) && link.url).map((link, index) => <ReturnExternalLink key={index} url={link.url}>Open {sourceLabel(link.source)}</ReturnExternalLink>)}</div>
            </Panel>
          </>}
          {tab === "shipment" && <>
            {record.outcomes.some(outcome => outcome.type === "exchange" && outcome.verified) && !["resolved", "waived", "not_required"].includes(record.original_obligation) && <ReturnNotice><strong>Replacement sent while the original return remains outstanding.</strong> Original deadline: {returnDate(record.deadlines.customer)}. Replacement value exposed: {record.outcomes.filter(outcome => outcome.type === "exchange").map(outcome => returnMoney(outcome.expected_minor, outcome.currency)).join(" + ")}. Follow the approved source policy.</ReturnNotice>}
            <div className="grid gap-4 lg:grid-cols-2"><Panel title="Original item returning"><p className="flex items-center gap-2 text-xs font-semibold text-dark-text"><Truck size={16} aria-hidden="true" />{record.stage_label}</p><dl className="mt-3 space-y-2 text-xs text-dark-text2"><div><dt className="inline">Original return obligation: </dt><dd className="inline">{evidenceStatus(record.original_obligation)}</dd></div><div><dt className="inline">Customer shipment deadline: </dt><dd className="inline">{returnDate(record.deadlines.customer)}</dd></div><div><dt className="inline">Carrier accepted: </dt><dd className="inline">{returnDate(record.milestones.carrier_accepted_at)}</dd></div><div><dt className="inline">Carrier delivered: </dt><dd className="inline">{returnDate(record.milestones.carrier_delivered_at)}</dd></div><div><dt className="inline">Warehouse receipt: </dt><dd className="inline">{returnDate(record.milestones.warehouse_received_at)}</dd></div><div><dt className="inline">{record.physical_next_action || "Physical step"} deadline: </dt><dd className="inline">{returnDate(record.physical_due_at)}</dd></div></dl>{record.shipments.filter(shipment => shipment.kind === "original").map(shipment => <ShipmentDetails key={shipment.id} shipment={shipment} />)}{!record.shipments.some(shipment => shipment.kind === "original") && <p className="mt-3 text-xs text-dark-text2">No linked original shipment. A printable label does not establish carrier acceptance.</p>}</Panel>
              <Panel title="Replacement shipment"><p className="text-xs text-dark-text2">Replacement shipped: {returnDate(record.milestones.replacement_shipped_at)}</p>{record.shipments.filter(shipment => shipment.kind === "replacement").map(shipment => <ShipmentDetails key={shipment.id} shipment={shipment} />)}{!record.shipments.some(shipment => shipment.kind === "replacement") && <p className="mt-3 text-xs text-dark-text2">{replacementExpected ? "No replacement shipment evidence is linked. An order or purchased label alone does not confirm shipment." : "No replacement is linked to this return. Refund and store credit cases may not require a replacement."}</p>}</Panel></div>
          </>}
          {tab === "notes" && <Panel title="Internal and source notes"><div className="mb-4 space-y-3">{record.notes.map((entry, index) => <article key={`${entry.source}-${entry.id || index}`} className="rounded-md bg-dark-bg3 p-3"><p className="whitespace-pre-wrap break-words text-sm text-dark-text">{entry.body}</p><p className="mt-2 text-xs text-dark-text2">{entry.author_name || "Source record"} · {sourceLabel(entry.source)} · {returnDate(entry.created_at)}</p></article>)}{!record.notes.length && <p className="text-xs text-dark-text2">No notes yet. Add context for the next person.</p>}</div>{noteForm}</Panel>}
          {tab === "tasks" && <Panel title="Work to resolve this return">
            
            <div className="mb-5 space-y-3">{record.tasks.map(task => <article key={task.id} className="rounded-md border border-dark-border bg-dark-bg3 p-3"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h5 className="break-words text-sm font-semibold text-dark-text">{task.title}</h5><p className="mt-1 text-xs text-dark-text2">{task.owner_name || "Unassigned"} · {task.status === "completed" ? "Completed" : task.overdue ? "Overdue" : "Open"}</p><p className="mt-1 text-xs text-dark-text2">Due: {returnDate(task.due_at)}</p>{task.completed_at && <p className="mt-1 text-xs text-dark-text2">Completed: {returnDate(task.completed_at)}</p>}{task.kind === "system_review" && <p className="mt-1 text-xs text-dark-text2">Source evidence review</p>}</div>{task.status === "open" && <button type="button" onClick={() => void save("complete", () => returnsWorkspaceApi.completeTask(caseId, task.id))} disabled={!editable} className={`${returnControl} btn-secondary`}>Complete task</button>}</div><div className="mt-2"><ReturnExternalLink url={task.evidence_url}>View evidence</ReturnExternalLink></div></article>)}{!record.tasks.length && <p className="text-xs text-dark-text2">No tasks recorded yet.</p>}</div>
            {directoryError && <ReturnNotice alert>{directoryError}</ReturnNotice>}
            <form onSubmit={event => { event.preventDefault(); void addTask(); }} className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-dark-text2 sm:col-span-2">New task<input value={taskTitle} maxLength={500} disabled={!editable} onChange={event => setTaskTitle(event.target.value)} required placeholder="Describe the next action" className={`${returnInput} mt-1`} /></label>
              <label className="block text-xs font-medium text-dark-text2">Task assignee<InventoryContextSelect aria-label="Task assignee" value={taskOwner} disabled={!editable || !directory} onChange={event => setTaskOwner(event.target.value)} className={`${returnInput} mt-1`}><option value="">Unassigned</option>{people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</InventoryContextSelect></label>
              <label className="block text-xs font-medium text-dark-text2">Deadline · {RETURN_TIMEZONE}<input type="datetime-local" value={taskDue} disabled={!editable} onChange={event => setTaskDue(event.target.value)} className={`${returnInput} mt-1`} /></label>
              <label className="block text-xs font-medium text-dark-text2 sm:col-span-2">Evidence link (optional)<input type="url" value={taskEvidence} maxLength={2000} disabled={!editable} onChange={event => setTaskEvidence(event.target.value)} placeholder="https://" className={`${returnInput} mt-1`} /></label>
              <div className="sm:col-span-2"><button type="submit" disabled={!editable || !taskTitle.trim()} className={`${returnControl} btn-secondary`}>{busy === "task" ? "Saving…" : "Add task"}</button></div>
            </form>
          </Panel>}
          {tab === "tools" && <>
            {record.customer_response_required && <ReturnNotice>A customer response is still needed. Review the linked conversation and follow up in Freshdesk.</ReturnNotice>}
            {!!record.tickets?.length && <Panel title="Customer conversations">{record.tickets.map(ticket => <article key={ticket.id} className="mb-4 space-y-3 last:mb-0"><h5 className="text-xs font-semibold text-dark-text">Freshdesk conversation · Last updated {returnDate(ticket.updated_at)}</h5>{ticket.conversations.length ? ticket.conversations.map(message => <div key={message.id} className="rounded-md bg-dark-bg3 p-3"><p className="text-xs font-semibold text-dark-text">{message.private ? "Internal Freshdesk note" : message.incoming ? "Customer reply" : "Support reply"} · {returnDate(message.created_at)}</p><p className="mt-2 whitespace-pre-wrap break-words text-sm text-dark-text2">{message.body_text || "No text content"}</p></div>) : <p className="text-xs text-dark-text2">No conversation text is available yet.</p>}</article>)}</Panel>}
            <Panel title="Source records and actions"><div className="divide-y divide-dark-border">{record.links.map((link, index) => <article key={`${link.source}-${index}`} className="flex flex-wrap items-center justify-between gap-3 py-3"><div className="min-w-0"><h5 className="text-sm font-semibold text-dark-text">{link.label || sourceLabel(link.source)}</h5><p className="mt-1 break-words text-xs text-dark-text2">{link.message || (link.url ? "Matched source record" : "No verified record linked")}</p></div>{link.url ? <ReturnExternalLink url={link.url}>Open record</ReturnExternalLink> : <button type="button" onClick={() => linkRecord(link.label || sourceLabel(link.source))} disabled={!editable} className={`${returnControl} btn-secondary`}>Link record</button>}</article>)}</div></Panel>
            {connectionError && <ReturnNotice alert>{connectionError}</ReturnNotice>}
            <ReturnConnectionsView connections={connections?.connections || []} />
          </>}
        </div>
      </>}
    </div>
  </Modal>;
}
