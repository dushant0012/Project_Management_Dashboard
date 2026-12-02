import ProductSelect from "../products/ProductSelect";
import { OrdersToolbar } from "../orders/OrdersToolbar";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, FileSpreadsheet, RefreshCw } from "lucide-react";
import { Modal } from "../panel/Modal";
import RedoReturnTab, { type RedoRawDataRes } from "./RedoReturnTab";
import ReturnDateFilter from "./ReturnDateFilter";
import ReturnCompletionSummary from "./ReturnCompletionSummary";
import ReturnInfo from "./ReturnInfo";
import { businessToday, isReturnCompleted, returnDateRange, type ReturnDatePreset, type ReturnDateRange } from "../../lib/returnDates";
import { formatReturnDate } from "../../lib/returnFormatting";
import { notifyReturnsUpdated, returnsWorkspaceApi, type ManualReturnData, type ManualReturnItem, type ReturnQueueState } from "../../lib/returnsWorkspaceApi";

const MANUAL_COLUMNS = ["date", "order_number", "status", "reason", "return_type", "quantity", "price"] as const;

export default function ManualReturnsQueue({ canEdit, range: controlledRange, sourceEditor, canOpenImage = true, canManageColumns = true, canRefresh = true, showSearch = true, showFilters = true, onMetadata }: {
  canEdit: boolean;
  range?: ReturnDateRange;
  sourceEditor?: ReactNode;
  canOpenImage?: boolean;
  canManageColumns?: boolean;
  canRefresh?: boolean;
  showSearch?: boolean;
  showFilters?: boolean;
  onMetadata?: (timezone: string) => void;
}) {
  const [preset, setPreset] = useState<ReturnDatePreset>("all");
  const [localRange, setLocalRange] = useState<ReturnDateRange>({ start: "", end: "" });
  const range = controlledRange || localRange;
  const [state, setState] = useState<ReturnQueueState>("active");
  const [data, setData] = useState<ManualReturnData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showEditor, setShowEditor] = useState(false);
  const [resolving, setResolving] = useState<ManualReturnItem | null>(null);
  const [workType, setWorkType] = useState<"return" | "exchange">("return");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [quantity, setQuantity] = useState("1");
  const [redoId, setRedoId] = useState("");
  const [separateCase, setSeparateCase] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resolveError, setResolveError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeWarnings, setNoticeWarnings] = useState<string[]>([]);
  const [syncing, setSyncing] = useState("");
  const formId = useId();
  const savingRef = useRef(saving);
  savingRef.current = saving;
  const closeResolution = useCallback(() => { if (!savingRef.current) setResolving(null); }, []);
  const revision = useRef(0);
  const editRef = useRef(canEdit);
  editRef.current = canEdit;
  const metadataRef = useRef(onMetadata);
  metadataRef.current = onMetadata;
  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true);
    try {
      const result = await returnsWorkspaceApi.manual(range, state);
      if (request !== revision.current) return;
      setData(result);
      setError("");
      metadataRef.current?.(result.timezone);
    } catch (err) {
      if (request === revision.current) setError(err instanceof Error ? err.message : "Could not load manual returns");
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [range.start, range.end, state]);
  useEffect(() => {
    void load();
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    const interval = window.setInterval(refresh, 60000);
    window.addEventListener("sop_returns_updated", refresh);
    return () => { revision.current++; window.clearInterval(interval); window.removeEventListener("sop_returns_updated", refresh); };
  }, [load]);
  useEffect(() => { if (!canEdit) setResolving(null); }, [canEdit]);
  const timezone = data?.timezone || "America/New_York";
  const canResolve = canEdit && data?.can_resolve !== false;
  const today = businessToday(timezone);
  useEffect(() => {
    if (!controlledRange && preset !== "custom") setLocalRange(returnDateRange(preset, today));
  }, [today, preset, controlledRange]);
  const gridData = useMemo<RedoRawDataRes | null>(() => data ? {
    start_date: range.start, end_date: range.end, days: 0, total_items: data.total_items, total_orders: data.total_orders,
    total_amount: data.total_amount ?? 0, top_reason: "", items: data.items.map(item => ({ ...item, return_id: item.source_id,
      quantity: item.quantity, price: item.price ?? undefined, currency: item.currency,
      return_type: item.type || item.return_type,
    })),
  } : null, [data, range.start, range.end]);
  const startResolve = (item: ManualReturnItem) => {
    if (!editRef.current) return;
    const inferredAmount = item.price != null && item.quantity != null && Number.isFinite(item.price * item.quantity) ? Number((item.price * item.quantity).toFixed(2)) : null;
    const initialAmount = item.amount ?? inferredAmount;
    setResolving(item); setWorkType(item.type || "return"); setAmount(initialAmount == null ? "" : String(initialAmount));
    setCurrency(item.currency || "USD"); setQuantity(String(item.quantity || 1)); setRedoId(""); setSeparateCase(false); setResolveError("");
  };
  const valid = amount.trim() !== "" && Number.isFinite(Number(amount)) && Number(amount) >= 0 && /^[A-Z]{3}$/.test(currency) && Number.isInteger(Number(quantity)) && Number(quantity) >= 1 && (!resolving?.redo_candidates?.length || !!redoId || separateCase);
  const resolve = async () => {
    if (!resolving || !valid || saving || !editRef.current) return;
    setSaving(true); setResolveError("");
    try {
      const result = await returnsWorkspaceApi.resolve(resolving, { revision: resolving.revision, work_type: workType, amount: Number(amount), currency, quantity: Number(quantity), ...(redoId.trim() ? { redo_return_id: redoId.trim() } : {}), ...(separateCase ? { separate_manual_case: true } : {}) });
      setNotice(`Order ${resolving.order_number || resolving.order_id || "record"} resolved.`);
      setNoticeWarnings(result.warnings || []);
      setResolving(null); notifyReturnsUpdated();
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : "Could not resolve return");
    } finally { setSaving(false); }
  };
  const retrySync = async (item: ManualReturnItem) => {
    if (!canResolve || syncing || item.source_missing) return;
    setSyncing(item.source_id);
    try {
      const result = await returnsWorkspaceApi.retrySync(item.source_id);
      setNotice(result.warnings?.length ? "Resolution saved · sync pending." : "Resolution synced to the source sheet.");
      setNoticeWarnings(result.warnings || []);
      notifyReturnsUpdated();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not sync resolution to the sheet"); }
    finally { setSyncing(""); }
  };
  const sourceRowUrl = useMemo(() => {
    if (!data?.sheet_url || !resolving?.sheet_row) return data?.sheet_url;
    const url = new URL(data.sheet_url);
    const fragment = new URLSearchParams(url.hash.slice(1));
    fragment.set("range", `${resolving.sheet_row}:${resolving.sheet_row}`);
    url.hash = fragment.toString();
    return url.toString();
  }, [data?.sheet_url, resolving?.sheet_row]);
  const disabledReason = saving ? "Saving resolution" : !canResolve ? "Edit access is required" : !resolving?.store ? "Set the store in the source sheet before resolving" : !valid ? "Complete the required fields and any matching Redo case decision" : "";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3" role="group" aria-label="Manual returns queue controls">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-dark-text">Manual returns work queue</h3>
          {data?.sheet_url && <a href={data.sheet_url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${data.sheet_name} source sheet`} title={`Open ${data.sheet_name} source sheet`} className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-dark-border bg-dark-bg2 text-emerald-700 transition-colors duration-150 hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent dark:text-emerald-400"><FileSpreadsheet size={15} aria-hidden="true" /></a>}
          {!!data?.warnings.length && <ReturnInfo label="Manual returns data notes">{data.warnings.join(" ")}</ReturnInfo>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!controlledRange && showFilters && <ReturnDateFilter preset={preset} range={range} today={today} timezone={timezone} onChange={(next, dates) => { setPreset(next); setLocalRange(dates); }} />}
          <OrdersToolbar><div className="flex flex-wrap items-center gap-2">
          <ProductSelect aria-label="Manual queue status" value={state} onChange={event => setState(event.target.value as ReturnQueueState)} className="input-field w-auto text-xs"><option value="active">Active work</option><option value="resolved">Resolved history</option><option value="all">All records</option></ProductSelect>
          {sourceEditor && <button type="button" onClick={() => { setShowEditor(value => !value); if (showEditor) void load(); }} className="btn-secondary">{showEditor ? "Back to queue" : "Edit source data"}</button>}
          <button type="button" aria-label="Refresh manual queue" disabled={loading || !canRefresh} onClick={() => void load()} className="btn-secondary disabled:opacity-50"><RefreshCw size={13} /></button>
          </div></OrdersToolbar>
        </div>
      </div>
      {notice && <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400"><span role="status">{notice}</span>{noticeWarnings.length > 0 && <ReturnInfo label="Resolution sync details">{noticeWarnings.join(" ")}</ReturnInfo>}</div>}
      {showEditor ? sourceEditor : <RedoReturnTab data={gridData} loading={loading} error={error || null} fullPageScroll workspacePresentation title="Manual Return Logs" emptyLabel="No manual returns match this queue and date range" columnsPreferenceKey="returns.manualQueue.columns" defaultColumns={MANUAL_COLUMNS} hideKpis canOpenImage={canOpenImage} canManageColumns={canManageColumns} canExport={false}
        customizationKey="returns.manual"
        canCustomize={canEdit}
        showSearch={showSearch}
        showColumns={canManageColumns}
        renderAction={row => {
          const item = data?.items.find(value => value.source_id === row.return_id);
          if (!item) return null;
          if (item.overlap_review_required && !item.is_resolved) return <span className="inline-flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">Review needed<ReturnInfo label="Review requirement">A user with Redo access must review this case.</ReturnInfo></span>;
          return item.is_resolved || item.resolved_at || isReturnCompleted(item.status) ? <div className="flex max-w-72 items-center gap-2 whitespace-nowrap text-xs text-dark-text2"><span className="min-w-0 truncate" title={item.resolved_by || undefined}>{item.resolved_by || "—"}</span><span aria-hidden="true">·</span><span className="shrink-0 tabular-nums">{formatReturnDate(item.resolved_at)}</span>{item.source_missing && <ReturnInfo label="Source row details">Source row missing; completion history is preserved.</ReturnInfo>}{item.sheet_sync_pending && !item.source_missing && <button type="button" disabled={!canResolve || !!syncing} onClick={() => void retrySync(item)} className="shrink-0 cursor-pointer text-amber-700 underline transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 dark:text-amber-300">{syncing === item.source_id ? "Syncing…" : "Retry sheet sync"}</button>}</div> : <button type="button" disabled={!canResolve} onClick={() => startResolve(item)} className="btn-secondary inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-50"><CheckCircle2 size={13} /> Mark as Resolved</button>;
        }} />}
      {!controlledRange && <ReturnCompletionSummary range={range} />}
      {resolving && <Modal formDialog busy={saving} ariaLabel="Resolve manual return" title={`Resolve ${resolving.order_number || "manual return"}`} width={520} onClose={closeResolution}>
        <form className="space-y-4 p-5" onSubmit={event => { event.preventDefault(); void resolve(); }}>
          {!resolving.store && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"><span className="inline-flex items-center gap-1.5"><AlertTriangle size={14} aria-hidden="true" /><span>Store missing; resolution is blocked.</span></span>{sourceRowUrl && <a href={sourceRowUrl} target="_blank" rel="noopener noreferrer" className="inline-flex cursor-pointer items-center gap-1 font-semibold underline transition-colors duration-150">Open source{resolving.sheet_row ? ` row ${resolving.sheet_row}` : " sheet"}<ExternalLink size={12} aria-hidden="true" /></a>}</div>}
          <div className="grid grid-cols-1 gap-4 text-xs text-dark-text2 sm:grid-cols-2">
            <label className="min-w-0 font-medium">Type<ProductSelect aria-label="Resolution type" disabled={saving} value={workType} onChange={event => setWorkType(event.target.value as "return" | "exchange")} className="input-field mt-1.5 w-full"><option value="return">Return</option><option value="exchange">Exchange</option></ProductSelect></label>
            <label className="min-w-0 font-medium">Quantity<input aria-label="Resolved item quantity" disabled={saving} required type="number" min="1" step="1" value={quantity} onChange={event => setQuantity(event.target.value)} className="input-field mt-1.5 w-full tabular-nums" /></label>
            <label className="min-w-0 font-medium sm:col-span-2">Total value<div className="relative mt-1.5"><span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-dark-text2">{currency === "USD" ? "$" : currency}</span><input aria-label={`Resolved total value (${currency})`} disabled={saving} required type="number" min="0" step="0.01" placeholder="0.00" value={amount} onChange={event => setAmount(event.target.value)} className={`input-field w-full tabular-nums ${currency === "USD" ? "!pl-7" : "!pl-14"}`} /></div></label>
            {resolving.redo_candidates?.length ? <div className="min-w-0 rounded-md border border-dark-border bg-dark-bg p-3 sm:col-span-2"><div className="mb-1.5 flex items-center gap-1.5"><label htmlFor={`${formId}-redo`} className="font-medium">Redo Return ID</label><ReturnInfo label="Matching Redo cases">Choose the same completed case to avoid double counting, or confirm this is a separate manual case.</ReturnInfo></div><ProductSelect id={`${formId}-redo`} aria-label="Related Redo return ID" disabled={saving} value={redoId} onChange={event => { setRedoId(event.target.value); setSeparateCase(false); }} className="input-field w-full"><option value="">Choose a matching case</option>{resolving.redo_candidates.map(candidate => <option key={candidate.return_id} value={candidate.return_id}>{candidate.return_id} · {candidate.status}</option>)}</ProductSelect><label className="mt-3 flex cursor-pointer items-center gap-2"><input type="checkbox" disabled={saving} checked={separateCase} onChange={event => { setSeparateCase(event.target.checked); setRedoId(""); }} />This is a separate manual case</label></div> : <div className="min-w-0 sm:col-span-2"><div className="mb-1.5 flex items-center gap-1.5"><label htmlFor={`${formId}-redo`} className="font-medium">Redo Return ID <span className="font-normal text-dark-text3">(optional)</span></label><ReturnInfo label="Related Redo return ID">Link the same completed case to prevent double counting.</ReturnInfo></div><input id={`${formId}-redo`} aria-label="Related Redo return ID" disabled={saving} value={redoId} onChange={event => setRedoId(event.target.value)} className="input-field w-full" /></div>}
          </div>
          {resolveError && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{resolveError}</p>}
          <div className="flex flex-wrap justify-end gap-2 border-t border-dark-border pt-4"><button type="button" disabled={saving} onClick={closeResolution} className="btn-secondary cursor-pointer transition-colors duration-150 disabled:cursor-not-allowed">Cancel</button><span title={disabledReason || undefined}><button type="submit" title={disabledReason || undefined} aria-busy={saving} aria-describedby={disabledReason ? `${formId}-disabled` : undefined} disabled={saving || !valid || !canResolve || !resolving.store} className="btn-primary inline-flex cursor-pointer items-center gap-1.5 transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50">{saving && <RefreshCw size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}{saving ? "Resolving…" : "Confirm resolution"}</button></span></div>
          {disabledReason && <span id={`${formId}-disabled`} className="sr-only">{disabledReason}</span>}
        </form>
      </Modal>}
    </div>
  );
}
