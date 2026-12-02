import ColorableTable from "../../table/ColorableTable";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, CircleDot, Clock3, ExternalLink, Loader2, Pencil, RefreshCw, Save, SlidersHorizontal, UserRound } from "lucide-react";
import { api } from "../../../lib/api";
import { ConfigurableInfoCards, type RowModalInfoCardItem, type RowModalInfoCardPosition, type RowModalInfoCardSize } from "../../data-workspace";
import { CustomDropdown } from "../../ui/CustomDropdown";
import { EmojiLibraryPicker } from "../EmojiLibraryPicker";
import { OrderDialog } from "./OrderDialog";
import { orderManagementApi, WORK_STATUSES, type OrderDashboard, type OrderRecord, type WorkStatus } from "./orderManagementApi";
import { errorMessage, formatOrderTimestamp, locationFor, safeSheetLink } from "./orderManagementHelpers";

type Props = {
  embedded?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  record: OrderRecord;
  latestRecord: OrderRecord | undefined;
  dashboard: OrderDashboard;
  pageId: string;
  onSaved: (dashboard: OrderDashboard) => void;
  onClose: () => void;
};

type WorkDraft = { status: WorkStatus; assignee_id: number | null; notes: string };
type DetailTab = "info" | "work";
const INFO_SUMMARY_ID = "order-summary";
const RELATED_LINES_ID = "related-order-lines";
const fieldCardId = (name: string) => `source-field:${name}`;
const safeInfoSizes = (value: unknown): Record<string, RowModalInfoCardSize> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, size]) => {
    if (!size || typeof size !== "object" || Array.isArray(size)) return [];
    const width = Number((size as Record<string, unknown>).width);
    const height = Number((size as Record<string, unknown>).height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return [];
    return [[key, { width: Math.max(180, Math.min(1200, width)), height: Math.max(88, Math.min(800, height)) }]];
  }));
};
const safeInfoPositions = (value: unknown): Record<string, RowModalInfoCardPosition> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, position]) => {
    if (!position || typeof position !== "object" || Array.isArray(position)) return [];
    const x = Number((position as Record<string, unknown>).x);
    const y = Number((position as Record<string, unknown>).y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
    return [[key, { x: Math.max(0, Math.min(4000, x)), y: Math.max(0, Math.min(8000, y)) }]];
  }));
};

function OrderEmojiEditor({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  return <details ref={detailsRef} className="rounded-lg border border-dark-border bg-dark-bg/50 p-2">
    <summary aria-disabled={disabled} onClick={event => { if (disabled) event.preventDefault(); }} className={`flex list-none items-center justify-between text-xs font-semibold text-dark-text2 [&::-webkit-details-marker]:hidden ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}><span>{value ? <><span className="mr-2 text-base">{value}</span>Selected emoji</> : "Choose an emoji"}</span><ChevronDown size={13} /></summary>
    {!disabled && <div className="mt-2 overflow-hidden rounded-lg"><EmojiLibraryPicker height={220} onSelect={emoji => { onChange(emoji); detailsRef.current?.removeAttribute("open"); }} /></div>}
    {value && <button type="button" disabled={disabled} onClick={() => { onChange(""); detailsRef.current?.removeAttribute("open"); }} className="mt-2 h-8 w-full rounded-md border border-dark-border text-[10px] font-semibold text-dark-text3 hover:bg-dark-bg3">Reset emoji</button>}
  </details>;
}
const draftFor = (row: OrderRecord): WorkDraft => ({ status: row.work.status, assignee_id: row.work.assignee_id, notes: row.work.notes });
const findRecord = (dashboard: OrderDashboard, key: string) => dashboard.queues.flatMap(queue => queue.rows).find(row => row.key === key);
const displayedSourceStatus = (value: string) => ["", "-", "—", "n/a", "na", "none"].includes(String(value || "").trim().toLocaleLowerCase()) ? "Not Started" : value;
const queueGuidance: Record<string, string> = {
  Pickups: "Confirm the vendor order, readiness, collection and receipt. Receiving an item does not mean it has shipped.",
  "Pick List": "Keep the item's warehouse group and rack. Use the source ship-by date when it exists; missing dates stay unknown.",
  "RF Hold Orders": "Record contact, follow-ups and the customer's agreement. Fees and final-sale terms require a human decision.",
  RISKEY: "Review the existing flags and warning signs. Record the checks, reviewer notes and outcome before clearing the review.",
};

/** Captured revisions and drafts deliberately do not track polling props. */
export function OrderDetailPanel({ record, latestRecord, dashboard, pageId, onSaved, onClose, embedded = false, onDirtyChange }: Props) {
  const [workBaseline, setWorkBaseline] = useState(record);
  const [sourceBaseline, setSourceBaseline] = useState(record);
  const [workDraft, setWorkDraft] = useState<WorkDraft>(() => draftFor(record));
  const [sourceDraft, setSourceDraft] = useState<Record<string, string>>(() => ({ ...record.source_fields }));
  const [editingSource, setEditingSource] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState<"work" | "source" | "reload" | null>(null);
  const [awaitingSourceRefresh, setAwaitingSourceRefresh] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [activeTab, setActiveTab] = useState<DetailTab>("info");
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [infoHeaders, setInfoHeaders] = useState<string[] | undefined>();
  const [infoSizes, setInfoSizes] = useState<Record<string, RowModalInfoCardSize>>({});
  const [infoPositions, setInfoPositions] = useState<Record<string, RowModalInfoCardPosition>>({});
  const [layoutReady, setLayoutReady] = useState(false);
  const workSaveTimer = useRef<number | null>(null);
  const layoutSaveRef = useRef<Promise<unknown>>(Promise.resolve());
  const workspaceRef = useRef<Record<string, any>>({});
  const infoHeadersRef = useRef<string[] | undefined>(undefined);
  const infoSizesRef = useRef<Record<string, RowModalInfoCardSize>>({});
  const infoPositionsRef = useRef<Record<string, RowModalInfoCardPosition>>({});
  const workDraftRef = useRef(workDraft);
  workDraftRef.current = workDraft;
  const id = useId();
  const infoLayoutKey = `order:${record.queue}`;

  const workDirty = workDraft.status !== workBaseline.work.status
    || workDraft.assignee_id !== workBaseline.work.assignee_id || workDraft.notes !== workBaseline.work.notes;
  const sourceChanges = useMemo(() => Object.fromEntries(Object.entries(sourceDraft)
    .filter(([name, value]) => value !== (sourceBaseline.source_fields[name] || ""))), [sourceDraft, sourceBaseline]);
  const sourceDirty = Object.keys(sourceChanges).length > 0;
  const dirty = workDirty || sourceDirty;
  useEffect(() => { onDirtyChange?.(dirty || !!busy); return () => onDirtyChange?.(false); }, [dirty, busy, onDirtyChange]);
  const currentIdentityWarning = latestRecord?.identity_warning || record.identity_warning;
  const staleWork = Boolean(latestRecord && (latestRecord.work.version !== workBaseline.work.version
    || latestRecord.source_version !== workBaseline.source_version
    || latestRecord.identity_review_required !== workBaseline.identity_review_required));
  const staleSource = Boolean(latestRecord && latestRecord.source_version !== sourceBaseline.source_version);
  const needsReview = Boolean(workBaseline.conflict || workBaseline.identity_review_required);
  const canWrite = dashboard.can_edit && !!latestRecord && !currentIdentityWarning;
  const sourceLink = safeSheetLink(sourceBaseline.source_url);
  const related = useMemo(() => !record.order_number ? [] : dashboard.queues.flatMap(queue => queue.rows)
    .filter(row => row.key !== record.key && row.order_number.trim().toLocaleLowerCase() === record.order_number.trim().toLocaleLowerCase()), [dashboard.queues, record.key, record.order_number]);
  const sourceFieldNames = useMemo(() => Object.keys(sourceBaseline.source_fields), [sourceBaseline.source_fields]);
  const statusOptions = useMemo(() => (dashboard.work_status_options?.length ? dashboard.work_status_options : [...WORK_STATUSES]).map(status => ({
    value: status,
    label: status,
    icon: <CircleDot size={12} className={status === "Complete" ? "text-emerald-400" : status === "In progress" ? "text-sky-400" : "text-slate-400"} />,
    colorClass: status === "Complete" ? "text-emerald-300" : status === "In progress" ? "text-sky-300" : "text-dark-text",
  })), [dashboard.work_status_options]);
  const assigneeOptions = useMemo(() => [
    { value: "", label: "Unassigned", icon: <UserRound size={12} className="text-slate-400" /> },
    ...dashboard.users.map(user => ({
      value: String(user.id), label: user.name,
      icon: <span className="grid h-5 w-5 place-items-center rounded-full bg-indigo-500/15 text-[8px] font-bold text-indigo-300">{user.name.split(/\s+/).map(part => part[0]).slice(0, 2).join("")}</span>,
    })),
  ], [dashboard.users]);

  useEffect(() => {
    let cancelled = false;
    setLayoutReady(false);
    void api.customPages.getWorkspace(pageId).then(({ config }) => {
      if (cancelled) return;
      const next = config && typeof config === "object" ? config : {};
      workspaceRef.current = next;
      const savedHeaders = next.modal_fields_by_source?.[infoLayoutKey];
      const savedSizes = next.modal_field_sizes_by_source?.[infoLayoutKey];
      const savedPositions = next.modal_field_positions_by_source?.[infoLayoutKey];
      const headers = Array.isArray(savedHeaders) ? savedHeaders.map(String) : undefined;
      const sizes = safeInfoSizes(savedSizes);
      const positions = safeInfoPositions(savedPositions);
      infoHeadersRef.current = headers;
      infoSizesRef.current = sizes;
      infoPositionsRef.current = positions;
      setInfoHeaders(headers);
      setInfoSizes(sizes);
      setInfoPositions(positions);
    }).catch(() => {
      if (!cancelled) setError("The saved Info layout could not be loaded. The default layout is still available.");
    }).finally(() => { if (!cancelled) setLayoutReady(true); });
    return () => { cancelled = true; };
  }, [infoLayoutKey, pageId]);

  const persistInfoLayout = useCallback((headers: string[], sizes: Record<string, RowModalInfoCardSize>, positions: Record<string, RowModalInfoCardPosition>) => {
    infoHeadersRef.current = headers;
    infoSizesRef.current = sizes;
    infoPositionsRef.current = positions;
    setInfoHeaders(headers);
    setInfoSizes(sizes);
    setInfoPositions(positions);
    const current = workspaceRef.current;
    const next = {
      ...current,
      modal_fields_by_source: { ...(current.modal_fields_by_source || {}), [infoLayoutKey]: headers },
      modal_field_sizes_by_source: { ...(current.modal_field_sizes_by_source || {}), [infoLayoutKey]: sizes },
      modal_field_positions_by_source: { ...(current.modal_field_positions_by_source || {}), [infoLayoutKey]: positions },
    };
    workspaceRef.current = next;
    const save = () => api.customPages.saveWorkspace(pageId, next).catch(reason => {
      setError(errorMessage(reason, "The Info layout could not be saved."));
      return { config: next };
    });
    layoutSaveRef.current = layoutSaveRef.current.then(save, save);
    return layoutSaveRef.current;
  }, [infoLayoutKey, pageId]);

  useEffect(() => {
    if (!dirty) return;
    const preventLoss = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [dirty]);

  const close = () => {
    if (busy) return;
    if (sourceDirty && !window.confirm("Discard the unsaved source-sheet changes to this order item?")) return;
    if (workDirty && canWrite && !staleWork && (!needsReview || acknowledged)) {
      if (workSaveTimer.current !== null) { window.clearTimeout(workSaveTimer.current); workSaveTimer.current = null; }
      void saveWork(workDraftRef.current);
    } else if (workDirty && !window.confirm("This team-work change cannot be saved automatically yet. Close and discard it?")) return;
    onClose();
  };

  const reload = async () => {
    if (busy || (dirty && !window.confirm("Reload the latest item and discard your unsaved changes?"))) return;
    setBusy("reload"); setError(""); setNotice("");
    try {
      const result = await orderManagementApi.get(pageId, true);
      onSaved(result);
      if (result.warning) {
        setError(`${result.warning} Your current draft has been kept.`);
        return;
      }
      const row = findRecord(result, record.key);
      if (!row) { setError("This item is no longer in the connected workbook. Your draft has been kept so you can copy it before closing."); return; }
      setWorkBaseline(row); setSourceBaseline(row); setWorkDraft(draftFor(row)); workDraftRef.current = draftFor(row);
      setSourceDraft({ ...row.source_fields }); setAcknowledged(false); setAwaitingSourceRefresh(false);
      setNotice("Latest source information and team work loaded.");
    } catch (reason) { setError(errorMessage(reason, "The latest item could not be loaded. Your draft has been kept.")); }
    finally { setBusy(null); }
  };

  const saveWork = useCallback(async (draft: WorkDraft) => {
    if (busy || !canWrite || staleWork || (needsReview && !acknowledged)) return;
    setBusy("work"); setError(""); setNotice("");
    try {
      const result = await orderManagementApi.saveWork(pageId, record.key, {
        ...draft, expected_version: workBaseline.work.version,
        expected_source_version: workBaseline.source_version, acknowledge_source_change: acknowledged,
      });
      onSaved(result);
      const row = findRecord(result, record.key);
      if (row) {
        const latestDraft = workDraftRef.current;
        const changedDuringSave = latestDraft.status !== draft.status || latestDraft.assignee_id !== draft.assignee_id || latestDraft.notes !== draft.notes;
        setWorkBaseline(row);
        if (!changedDuringSave) { const savedDraft = draftFor(row); workDraftRef.current = savedDraft; setWorkDraft(savedDraft); }
        if (!sourceDirty) { setSourceBaseline(row); setSourceDraft({ ...row.source_fields }); }
        if (!changedDuringSave) setAcknowledged(false);
      }
      setNotice("Team work saved. These updates are shared with everyone using this page.");
    } catch (reason) { setError(errorMessage(reason, "Team work could not be saved. Your changes are still here.")); }
    finally { setBusy(null); }
  }, [acknowledged, busy, canWrite, needsReview, onSaved, pageId, record.key, sourceDirty, staleWork, workBaseline]);

  useEffect(() => {
    if (!workDirty || busy || !canWrite || staleWork || (needsReview && !acknowledged)) return;
    if (workSaveTimer.current !== null) window.clearTimeout(workSaveTimer.current);
    workSaveTimer.current = window.setTimeout(() => { workSaveTimer.current = null; void saveWork(workDraft); }, 800);
    return () => { if (workSaveTimer.current !== null) { window.clearTimeout(workSaveTimer.current); workSaveTimer.current = null; } };
  }, [acknowledged, busy, canWrite, needsReview, saveWork, staleWork, workDirty, workDraft]);

  const updateWork = (patch: Partial<WorkDraft>, immediate = false) => {
    const next = { ...workDraftRef.current, ...patch };
    workDraftRef.current = next;
    setWorkDraft(next);
    if (!immediate) return;
    if (workSaveTimer.current !== null) { window.clearTimeout(workSaveTimer.current); workSaveTimer.current = null; }
    void saveWork(next);
  };

  const saveSource = async () => {
    if (busy || !canWrite || !sourceDirty || staleSource || awaitingSourceRefresh) return;
    setBusy("source"); setError(""); setNotice("");
    try {
      const result = await orderManagementApi.updateRow(pageId, record.key, {
        expected_source_version: sourceBaseline.source_version, changes: sourceChanges,
      });
      onSaved(result);
      const row = findRecord(result, record.key);
      if (result.warning || !row) {
        setAwaitingSourceRefresh(true);
        setNotice("The sheet write was accepted, but its refreshed result is unavailable. Your draft is kept. Reload the latest item before making another source edit.");
        return;
      }
      setSourceBaseline(row); setSourceDraft({ ...row.source_fields }); setEditingSource(false);
      if (!workDirty) { setWorkBaseline(row); setWorkDraft(draftFor(row)); }
      else {
        // Our own source edit is known, but a teammate's newer work revision
        // must still require review rather than being silently adopted.
        setWorkBaseline(previous => ({ ...previous, source_fields: row.source_fields,
          source_status: row.source_status, source_version: row.source_version,
          conflict: previous.work.source_status_snapshot !== row.source_status,
          identity_review_required: row.identity_review_required, held_work: row.held_work }));
      }
      setAcknowledged(false);
      setNotice("Source changes saved to Google Sheets. Team work stays separate.");
    } catch (reason) { setError(errorMessage(reason, "Source changes could not be saved. Your draft has been kept; reload before retrying an uncertain write.")); }
    finally { setBusy(null); }
  };

  const cancelSource = () => {
    if (sourceDirty && !window.confirm("Discard your unsaved sheet-field changes?")) return;
    setSourceDraft({ ...sourceBaseline.source_fields }); setEditingSource(false);
  };

  const metadataByName = new Map(Object.values(dashboard.column_metadata || {}).map(column => [column.name.trim().toLocaleLowerCase(), column]));
  const summaryContent = <section className="h-full overflow-auto rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2">
    <div className="flex items-start justify-between gap-3"><div><h3 className="text-sm font-semibold text-slate-950 dark:text-dark-text">Order {sourceBaseline.order_number || "number missing"}</h3><p className="mt-1 text-xs text-slate-500 dark:text-dark-text3">{sourceBaseline.queue}{sourceBaseline.group ? ` / ${sourceBaseline.group}` : ""}{sourceBaseline.sku ? ` / ${sourceBaseline.sku}` : ""}</p></div><span className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-300"><Clock3 size={11} />{formatOrderTimestamp(sourceBaseline.last_synced_updated)}</span></div>
    <dl className="mt-4 grid grid-cols-2 gap-3 text-xs"><div><dt className="text-slate-500 dark:text-dark-text3">Original status</dt><dd className="mt-1 whitespace-pre-wrap break-words font-semibold text-slate-900 dark:text-dark-text">{displayedSourceStatus(sourceBaseline.source_status)}</dd></div><div><dt className="text-slate-500 dark:text-dark-text3">{sourceBaseline.date_field || "Source date"}</dt><dd className="mt-1 font-semibold text-slate-900 dark:text-dark-text">{sourceBaseline.date || "Not provided"}</dd></div>{locationFor(sourceBaseline) && <div className="col-span-2 border-t border-slate-200 pt-3 dark:border-dark-border"><dt className="text-slate-500 dark:text-dark-text3">Location / vendor</dt><dd className="mt-1 break-words font-semibold text-slate-900 dark:text-dark-text">{locationFor(sourceBaseline)}</dd></div>}</dl>
  </section>;
  const infoItems: RowModalInfoCardItem[] = [
    { id: INFO_SUMMARY_ID, label: "Order summary", content: summaryContent, defaultSize: { width: 460, height: 210 } },
    ...sourceFieldNames.map((name, index) => {
      const value = String(sourceBaseline.source_fields[name] || "");
      const draftValue = sourceDraft[name] || "";
      const editable = Boolean(sourceBaseline.editable_fields?.includes(name));
      const metadata = metadataByName.get(name.trim().toLocaleLowerCase());
      const isUrl = /^(https?:\/\/|www\.)/i.test(value);
      const color = metadata?.ui_type === "color" && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : "";
      const editor = metadata?.ui_type === "emoji"
        ? <OrderEmojiEditor value={draftValue} disabled={!canWrite || !!busy} onChange={next => setSourceDraft(previous => ({ ...previous, [name]: next }))} />
        : metadata?.ui_type === "color"
          ? <div className="space-y-2"><label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dark-border bg-dark-bg px-3 py-2"><input type="color" value={/^#[0-9a-f]{6}$/i.test(draftValue) ? draftValue : "#6366F1"} disabled={!canWrite || !!busy} onChange={event => setSourceDraft(previous => ({ ...previous, [name]: event.target.value.toUpperCase() }))} className="h-8 w-11 cursor-pointer border-0 bg-transparent p-0" /><span className="text-xs font-semibold text-dark-text2">{draftValue || "Choose a color"}</span></label>{draftValue && <button type="button" onClick={() => setSourceDraft(previous => ({ ...previous, [name]: "" }))} className="btn-secondary h-8 w-full text-[10px]">Reset color</button>}</div>
          : metadata?.ui_type === "dropdown"
            ? <select value={draftValue} disabled={!canWrite || !!busy} onChange={event => setSourceDraft(previous => ({ ...previous, [name]: event.target.value }))} className="input-field h-10 w-full"><option value="">No value</option>{metadata.options.map(option => <option key={option}>{option}</option>)}</select>
            : metadata?.ui_type === "boolean"
              ? <label className="inline-flex items-center gap-2 text-xs font-semibold text-dark-text2"><input type="checkbox" checked={/^(true|yes|1)$/i.test(draftValue)} disabled={!canWrite || !!busy} onChange={event => setSourceDraft(previous => ({ ...previous, [name]: event.target.checked ? "true" : "false" }))} className="h-4 w-4 accent-indigo-600" />Checked</label>
              : <textarea id={`${id}-field-${index}`} rows={/notes|follow|reason|warning|agreement|flagged/i.test(name) ? 4 : 2} maxLength={20000} value={draftValue} disabled={!canWrite || !!busy} onChange={event => setSourceDraft(previous => ({ ...previous, [name]: event.target.value }))} className="input-field w-full resize-y !text-sm" />;
      return {
        id: fieldCardId(name),
        label: name,
        defaultSize: value.length > 120 ? { width: 520, height: 190 } : { width: 280, height: 135 },
        content: <section className="h-full overflow-auto rounded-xl border border-slate-200 bg-white p-3 dark:border-dark-border dark:bg-dark-bg2"><div className="mb-3 flex items-center justify-between gap-2"><h4 className="truncate text-xs font-semibold text-slate-700 dark:text-dark-text2">{name}</h4>{!editable && <span className="text-[9px] text-slate-400 dark:text-dark-text3">Read only</span>}</div>{editingSource && editable ? editor : color ? <div className="inline-flex items-center"><span className="h-7 w-7 rounded-md border border-black/15 shadow-sm" style={{ backgroundColor: color }} title={color} /></div> : isUrl ? <a href={value.startsWith("www.") ? `https://${value}` : value} target="_blank" rel="noreferrer" className="break-all text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-300">{value}<ExternalLink size={10} className="ml-1 inline" /></a> : <p className={`whitespace-pre-wrap break-words text-xs leading-5 ${value ? "text-slate-900 dark:text-dark-text" : "italic text-slate-400 dark:text-dark-text3"}`}>{value || "No value"}</p>}</section>,
      };
    }),
    ...(related.length ? [{ id: RELATED_LINES_ID, label: "Other lines for this order", defaultSize: { width: 820, height: 280 }, content: <section className="h-full overflow-auto rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><h3 className="text-sm font-semibold text-slate-900 dark:text-dark-text">Other lines for this order ({related.length})</h3><div className="mt-3 overflow-auto"><ColorableTable id="OrderDetailPanel-1"><table className="w-full min-w-[640px] text-left text-xs"><thead className="text-slate-500 dark:text-dark-text3"><tr><th className="pb-2 pr-3 font-semibold">Queue / group</th><th className="pb-2 pr-3 font-semibold">Item</th><th className="pb-2 pr-3 font-semibold">Location / vendor</th><th className="pb-2 pr-3 font-semibold">Work status</th><th className="pb-2 font-semibold">Source</th></tr></thead><tbody>{related.map(row => { const link = safeSheetLink(row.source_url); return <tr key={row.key} className="border-t border-dark-border/50 h-10"><td className="py-2 pr-3">{row.queue}{row.group && <span className="mt-1 block text-slate-500 dark:text-dark-text3">{row.group}</span>}</td><td className="py-2 pr-3">{row.sku || "Not provided"}</td><td className="py-2 pr-3">{locationFor(row) || "Not provided"}</td><td className="py-2 pr-3">{row.work.status}</td><td className="py-2">{link ? <a href={link} target="_blank" rel="noopener noreferrer" className="text-indigo-600 underline underline-offset-2 dark:text-indigo-300">Open row</a> : "Not available"}</td></tr>; })}</tbody></table></ColorableTable></div></section> } as RowModalInfoCardItem] : []),
  ];
  const availableInfoIds = infoItems.map(item => item.id);
  const defaultInfoHeaders = [INFO_SUMMARY_ID, ...sourceFieldNames.map(fieldCardId), ...(related.length ? [RELATED_LINES_ID] : [])];
  const resolvedInfoHeaders = (infoHeaders ?? defaultInfoHeaders).filter(header => availableInfoIds.includes(header));
  const infoLayout = {
    headers: resolvedInfoHeaders,
    availableHeaders: availableInfoIds,
    sizes: infoSizes,
    positions: infoPositions,
    canConfigure: dashboard.can_edit && layoutReady,
    setHeaders: (headers: string[]) => persistInfoLayout(headers, infoSizesRef.current, infoPositionsRef.current),
    setSizes: (sizes: Record<string, RowModalInfoCardSize>) => persistInfoLayout(infoHeadersRef.current ?? defaultInfoHeaders, sizes, infoPositionsRef.current),
    setPositions: (positions: Record<string, RowModalInfoCardPosition>) => persistInfoLayout(infoHeadersRef.current ?? defaultInfoHeaders, infoSizesRef.current, positions),
  };

  const content = (
    <div className="space-y-5" aria-busy={!!busy}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm leading-6 text-dark-text2">{queueGuidance[record.queue]}</p>
        {sourceLink && <a href={sourceLink} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1.5 rounded text-sm text-dark-accent underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2">Open source row <ExternalLink size={14} /></a>}
      </div>

      {!dashboard.can_edit && <p className="border-l-2 border-dark-border2 pl-3 text-sm text-dark-text2">You have view-only access. A team member with edit access can update this item.</p>}
      {currentIdentityWarning && <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-500"><AlertTriangle size={16} className="mr-2 inline" />{currentIdentityWarning}</div>}
      {!latestRecord && <p role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-500">This item is no longer in the current list, or the workbook connection changed. Your draft is kept, but saving is disabled.</p>}
      {(staleWork || staleSource || awaitingSourceRefresh) && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
        <p className="max-w-xl text-sm text-amber-500">{awaitingSourceRefresh ? "The sheet write needs a successful refresh before further source changes." : "This item changed since you opened it. Your draft has not been replaced. Review the latest version before saving."}</p>
        <button type="button" className="btn-secondary inline-flex items-center gap-2" disabled={!!busy} onClick={() => void reload()}><RefreshCw size={14} />Reload latest</button>
      </div>}
      {error && <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-400">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-dark-border2 bg-dark-bg3 p-3 text-sm text-dark-text2">{notice}</p>}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border pb-3"><div className="inline-flex rounded-lg border border-dark-border bg-dark-bg p-1" role="tablist" aria-label="Order details"><button type="button" role="tab" aria-selected={activeTab === "info"} onClick={() => setActiveTab("info")} className={`rounded-md px-4 py-2 text-xs font-semibold ${activeTab === "info" ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}>Info</button><button type="button" role="tab" aria-selected={activeTab === "work"} onClick={() => setActiveTab("work")} className={`rounded-md px-4 py-2 text-xs font-semibold ${activeTab === "work" ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"}`}>Team work</button></div>{activeTab === "info" && <div className="flex items-center gap-2">{canWrite && !editingSource && <button type="button" className="btn-secondary inline-flex h-9 shrink-0 items-center gap-1.5" disabled={!!busy || staleSource || awaitingSourceRefresh} onClick={() => setEditingSource(true)}><Pencil size={13} />Edit source</button>}<div className="relative"><button type="button" onClick={() => setLayoutOpen(value => !value)} className="btn-secondary inline-flex h-9 items-center gap-1.5"><SlidersHorizontal size={13} />Customize view<ChevronDown size={12} className={layoutOpen ? "rotate-180" : ""} /></button>{layoutOpen && <div className="absolute right-0 top-full z-40 mt-2 w-[min(82vw,320px)] rounded-xl border border-dark-border bg-dark-bg2 p-3 shadow-2xl"><div className="mb-2 flex items-center justify-between"><span className="text-xs font-semibold text-dark-text">Info cards</span><span className="text-[10px] text-dark-text3">{resolvedInfoHeaders.length} shown</span></div><div className="max-h-72 space-y-1 overflow-y-auto">{infoItems.map(item => { const shown = resolvedInfoHeaders.includes(item.id); return <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-dark-text2 hover:bg-dark-bg3"><input type="checkbox" checked={shown} disabled={!dashboard.can_edit || !layoutReady} onChange={() => void persistInfoLayout(shown ? resolvedInfoHeaders.filter(id => id !== item.id) : [...resolvedInfoHeaders, item.id], infoSizesRef.current, infoPositionsRef.current)} className="h-3.5 w-3.5 accent-indigo-600" /><span className="truncate">{item.label}</span></label>; })}</div><p className="mt-2 border-t border-dark-border pt-2 text-[10px] leading-4 text-dark-text3">Hiding a card changes only this shared layout. It does not delete its value.</p></div>}</div></div>}</div>

      {activeTab === "work" && <div>
        <section className="min-w-0 rounded-xl border border-indigo-500/20 bg-indigo-500/[0.035] p-4 sm:p-5" aria-labelledby={`${id}-team`}>
          <div className="mb-4"><h3 id={`${id}-team`} className="text-base font-semibold">Team work</h3><p className="mt-1 max-w-xl text-xs leading-5 text-dark-text2">Choose the owner and next state, then leave the context the next teammate needs.</p></div>
          {needsReview && <div className="space-y-3 rounded-lg border border-amber-500/40 p-3 text-sm">
            <h4 className="font-medium text-amber-500">{workBaseline.identity_review_required ? "Confirm this item's identity" : "Original sheet status changed"}</h4>
            <dl className="grid grid-cols-2 gap-3 text-xs"><div><dt className="text-dark-text2">Previously reviewed status</dt><dd className="mt-1 whitespace-pre-wrap break-words">{displayedSourceStatus(workBaseline.work.source_status_snapshot)}</dd></div><div><dt className="text-dark-text2">Current sheet status</dt><dd className="mt-1 whitespace-pre-wrap break-words">{displayedSourceStatus(workBaseline.source_status)}</dd></div></dl>
            {workBaseline.identity_review_required && <p className="text-xs leading-5 text-dark-text2">This identity previously matched more than one source line. Earlier work is held separately until someone confirms it belongs to this item.</p>}
            {workBaseline.held_work && <div className="space-y-2 border-t border-dark-border pt-3 text-xs">
              <h5 className="font-medium">Earlier work awaiting review</h5>
              <p>{workBaseline.held_work.status} · {dashboard.users.find(user => user.id === workBaseline.held_work?.assignee_id)?.name || (workBaseline.held_work.assignee_id ? "Former team member" : "Unassigned")}</p>
              <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-dark-text2">{workBaseline.held_work.notes || "No earlier notes"}</p>
              {canWrite && <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => {
                if (workDirty && !window.confirm("Replace your current team-work draft with this earlier work for review?")) return;
                const held = workBaseline.held_work!;
                setWorkDraft({ status: held.status, assignee_id: held.assignee_id, notes: held.notes });
              }}>Use earlier work as draft</button>}
            </div>}
            <label className="flex items-start gap-2 text-xs leading-5"><input type="checkbox" checked={acknowledged} disabled={!canWrite || !!busy || staleWork} onChange={event => setAcknowledged(event.target.checked)} className="mt-1" />I reviewed the original status{workBaseline.identity_review_required ? " and confirmed which earlier work belongs to this item" : " and will keep the source and work statuses separate"}.</label>
          </div>}
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-dark-text2">Work status<CustomDropdown value={workDraft.status} options={statusOptions} disabled={!canWrite || !!busy} onChange={value => updateWork({ status: value as WorkStatus }, true)} className="mt-1.5 [&>div:first-child]:h-11 [&>div:first-child]:px-3 [&>div:first-child]:text-sm" /></label>
              <label className="block text-xs font-semibold text-dark-text2">Assigned to<CustomDropdown value={workDraft.assignee_id === null ? "" : String(workDraft.assignee_id)} options={workDraft.assignee_id && !dashboard.users.some(user => user.id === workDraft.assignee_id) ? [...assigneeOptions, { value: String(workDraft.assignee_id), label: "Inactive or former team member", icon: <UserRound size={12} className="text-amber-400" /> }] : assigneeOptions} searchable searchPlaceholder="Find a teammate…" disabled={!canWrite || !!busy} onChange={value => updateWork({ assignee_id: value ? Number(value) : null }, true)} className="mt-1.5 [&>div:first-child]:h-11 [&>div:first-child]:px-3 [&>div:first-child]:text-sm" /></label>
            </div>
            <label className="block text-xs font-semibold text-dark-text2" htmlFor={`${id}-notes`}>Shared work notes<textarea id={`${id}-notes`} rows={6} maxLength={20000} className="input-field mt-1.5 w-full resize-y !text-sm leading-6" value={workDraft.notes} disabled={!canWrite || busy === "reload" || busy === "source"} placeholder="Next step, follow-up, customer decision…" onChange={event => updateWork({ notes: event.target.value })} /></label>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-indigo-500/15 pt-4"><p className="text-xs text-dark-text2">{busy === "work" ? <span className="inline-flex items-center gap-1.5"><Loader2 size={13} className="animate-spin" />Saving automatically…</span> : workDirty ? "Waiting to save automatically…" : workBaseline.work.updated_at ? `Saved automatically ${formatOrderTimestamp(workBaseline.work.updated_at)}` : "Changes save automatically."}</p></div>
          </div>
        </section>
      </div>}

      {activeTab === "info" && <form onSubmit={event => { event.preventDefault(); void saveSource(); }} className="space-y-4">
        {editingSource && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/25 bg-indigo-500/[0.06] px-4 py-3"><div><p className="text-xs font-semibold text-dark-text">Editing source fields</p><p className="mt-1 text-[10px] text-dark-text3">Changes write directly to the connected Google Sheet. Protected fields remain read only.</p></div><div className="flex gap-2"><button type="button" className="btn-secondary" disabled={!!busy} onClick={cancelSource}>Cancel</button><button type="submit" className="btn-primary disabled:opacity-50" disabled={!!busy || !canWrite || !sourceDirty || staleSource || awaitingSourceRefresh}>{busy === "source" ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}Save to sheet</button></div></div>}
        <ConfigurableInfoCards
          items={infoItems}
          layout={infoLayout}
          freeform
          canvasMinHeight={680}
          className={embedded
            ? "min-h-[calc(100dvh-14rem)] !rounded-none !border-x-0 !bg-transparent !shadow-none"
            : "-mx-5 w-[calc(100%_+_2.5rem)] min-h-[calc(94dvh-12rem)] !rounded-none !border-x-0 !bg-transparent !shadow-none"}
        />
        {!resolvedInfoHeaders.length && <div className="rounded-xl border border-dashed border-dark-border p-8 text-center"><p className="text-sm font-semibold text-dark-text">No Info cards are visible</p><p className="mt-1 text-xs text-dark-text3">Use Customize view to restore cards. Hidden cards keep their data.</p></div>}
      </form>}

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-dark-border pt-4"><span className="text-xs text-dark-text2">{dirty ? "You have unsaved changes." : "Source facts and team updates are saved separately."}</span><div className="flex gap-2"><button type="button" className="btn-secondary inline-flex items-center gap-2" disabled={!!busy} onClick={() => void reload()}>{busy === "reload" ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}Reload latest</button><button type="button" className="btn-secondary" disabled={!!busy} onClick={close}>Close</button></div></footer>
    </div>
  );
  if (embedded) return content;
  return <OrderDialog wide title={`Order ${record.order_number || "number missing"}`}
    description={[record.queue, record.group, record.sku ? `Item ${record.sku}` : "Item identifier not provided"].filter(Boolean).join(" · ")}
    onClose={close}>
{content}</OrderDialog>;
}
