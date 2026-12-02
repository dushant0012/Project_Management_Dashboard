import { PopupHeader } from "../../ui/PopupHeader";
import ColorableTable from "../../table/ColorableTable";
import { PRODUCT_TABLE_HEADER_PILL } from "../../ProductTableChrome";
import { TableSkeleton } from "../../ui/Skeleton";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, CheckCircle2, ChevronRight, Download,
  ExternalLink, Inbox, Loader2, MessageSquarePlus, Play, RefreshCw, Search, ShieldCheck,
  Square, Store, UserRound, X, XCircle, ListChecks, FileSpreadsheet,
} from "lucide-react";

import { taskApi, type DirectoryUser } from "../../../store/taskTrackerApi";
import {
  vendorCoverageApi,
  type CoverageOverview,
  type PipelineRun,
  type PipelineStage,
  type ReturnItem,
  type VendorDetail,
  type VendorSummary,
  type WorkBatch,
} from "./api";
import { placeStagePopover, presentPipelineStage } from "./pipelinePresentation";
import VendorCoverageHealth from "./VendorCoverageHealth";
import { ViewSwitch } from "../../task_management/ui";

const formatDate = (value?: string | null) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};
const words = (value: string) => value.replaceAll("_", " ");
const pipelineIsActive = (run?: PipelineRun | null) => Boolean(run && ["queued", "running", "cancelling"].includes(run.status));
const badge = (status: string) => ["failed", "cancelled"].includes(status)
  ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
  : status === "success" || status === "verified_live" || status === "verified" || status === "received_complete" || status === "no_gaps"
  ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
  : status.includes("review") || status.startsWith("awaiting") || ["partial", "ambiguous", "mismatch", "missing", "failed", "cancelling", "overdue", "blocked", "incomplete", "gaps_found", "errors", "stale"].includes(status)
    ? "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
    : "border-slate-200 bg-slate-50 text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text3";

function Status({ value }: { value?: string | null }) {
  const status = value || "unknown";
  return <span className={`inline-flex rounded-md border px-2 py-0.5 text-[10px] font-semibold capitalize ${badge(status)}`}>{words(status)}</span>;
}

const pipelineStageCircle = (status: PipelineStage["status"]) => status === "failed" || status === "cancelled"
  ? "border-rose-500 bg-rose-500 text-white"
  : status === "partial"
    ? "border-amber-500 bg-amber-500 text-white"
    : status === "success"
      ? "border-emerald-500 bg-emerald-500 text-white"
      : status === "running"
        ? "border-indigo-500 bg-indigo-600 text-white"
        : "border-slate-300 bg-white text-slate-500 dark:border-dark-border dark:bg-dark-bg3";

function PipelineStageNode({ stage, index, runCreatedAt, retrying, onRetry, compact = false }: {
  stage: PipelineStage;
  index: number;
  runCreatedAt: string;
  retrying: boolean;
  onRetry: () => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const id = useId();
  const content = presentPipelineStage(stage);
  const clearClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const closeSoon = () => {
    clearClose();
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  };

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = triggerRef.current?.getBoundingClientRect();
      const box = popoverRef.current;
      if (!anchor || !box) return;
      setPosition(placeStagePopover(anchor, { width: 320, height: box.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, stage.status]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      clearClose();
    };
  }, [open]);

  const circle = pipelineStageCircle(stage.status);
  const attemptedAt = content.attemptedAt || runCreatedAt;
  const timeLabel = stage.status === "failed" ? "Failed" : stage.status === "cancelled" ? "Stopped" : stage.status === "success" ? "Completed" : "Last attempted";

  return <div className="flex min-w-0 flex-1 flex-col items-center text-center">
    <button
      ref={triggerRef}
      type="button"
      aria-label={`${stage.label}: ${words(stage.status)}. Open details`}
      aria-expanded={open}
      aria-controls={`${id}-popover`}
      aria-describedby={open ? `${id}-summary` : undefined}
      onClick={() => setOpen(true)}
      onFocus={() => { clearClose(); setOpen(true); }}
      onBlur={event => {
        const target = event.relatedTarget as Node | null;
        if (!target || (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target))) closeSoon();
      }}
      onPointerEnter={event => { if (event.pointerType !== "touch") { clearClose(); setOpen(true); } }}
      onPointerLeave={event => { if (event.pointerType !== "touch") closeSoon(); }}
      className={`relative z-10 grid shrink-0 place-items-center rounded-full border-2 shadow-sm outline-none transition focus:ring-4 focus:ring-indigo-200 dark:focus:ring-indigo-900 ${compact ? "h-5 w-5" : "h-8 w-8"} ${circle}`}
    >
      {stage.status === "failed" || stage.status === "cancelled" ? <X className={compact ? "h-3 w-3" : "h-4 w-4"} aria-hidden="true" /> : stage.status === "success" ? <CheckCircle2 className={compact ? "h-3 w-3" : "h-4 w-4"} aria-hidden="true" /> : stage.status === "running" ? <Loader2 className={`${compact ? "h-3 w-3" : "h-4 w-4"} animate-spin`} aria-hidden="true" /> : stage.status === "partial" ? <AlertTriangle className={compact ? "h-3 w-3" : "h-4 w-4"} aria-hidden="true" /> : <span className={`${compact ? "text-[8px]" : "text-[10px]"} font-bold`}>{index + 1}</span>}
    </button>
    <strong title={stage.label} className={`${compact ? "mt-0.5 max-w-[120px] truncate text-[8px] leading-3" : "mt-2 text-[11px]"} text-slate-800 dark:text-dark-text2`}>{stage.label}</strong>
    <span className={`${compact ? "text-[8px] leading-3" : "mt-0.5 text-[10px]"} capitalize ${stage.status === "failed" || stage.status === "cancelled" ? "text-rose-600 dark:text-rose-300" : stage.status === "partial" ? "text-amber-600 dark:text-amber-300" : "text-slate-500"}`}>{words(stage.status)}</span>
    {open && typeof document !== "undefined" && createPortal(<div
      ref={popoverRef}
      id={`${id}-popover`}
      role="dialog"
      aria-label={`${stage.label} details`}
      onPointerEnter={event => { if (event.pointerType !== "touch") clearClose(); }}
      onPointerLeave={event => { if (event.pointerType !== "touch") closeSoon(); }}
      onBlur={event => {
        const target = event.relatedTarget as Node | null;
        if (!target || (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target))) closeSoon();
      }}
      style={{ position: "fixed", left: position?.left ?? -9999, top: position?.top ?? -9999, width: position?.width ?? 320, visibility: position ? "visible" : "hidden" }}
      className={`z-[10050] rounded-lg border bg-white p-3 text-left text-xs shadow-xl dark:bg-dark-bg2 ${stage.status === "failed" ? "border-rose-200 dark:border-rose-900" : stage.status === "partial" ? "border-amber-200 dark:border-amber-900" : "border-slate-200 dark:border-dark-border"}`}
    >
      <div className="flex items-center justify-between gap-2"><strong>{stage.label}</strong><Status value={stage.status} /></div>
      {content.currentVendor && <p className="mt-2 break-words text-[11px] text-slate-600 dark:text-dark-text3"><strong>Vendor:</strong> {content.currentVendor}</p>}
      <p id={`${id}-summary`} className="mt-2 break-words text-slate-700 dark:text-dark-text2">{content.reason || content.summary}</p>
      <p className="mt-2 text-[11px] text-slate-500"><strong>{timeLabel}:</strong> {formatDate(attemptedAt)}</p>
      <p className="mt-1 break-words text-[11px] text-slate-600 dark:text-dark-text3"><strong>Next:</strong> {content.nextAction}</p>
      {(stage.status === "failed" || stage.status === "cancelled") && <button type="button" disabled={retrying} onClick={onRetry} className="mt-3 w-full rounded-md border border-indigo-600 bg-indigo-600 px-3 py-2 text-[11px] font-semibold text-white disabled:opacity-50">{retrying ? <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 inline h-3.5 w-3.5" />}{stage.status === "cancelled" ? "Resume this stage" : "Retry this stage"}</button>}
      {!!content.details.length && <details className="mt-2 border-t border-slate-100 pt-2 dark:border-dark-border"><summary className="cursor-pointer text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">View details</summary><dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">{content.details.map(detail => <div key={detail.label} className="contents"><dt className="text-slate-500">{detail.label}</dt><dd className="text-right font-semibold">{detail.value}</dd></div>)}</dl></details>}
    </div>, document.body)}
  </div>;
}

const pipelineConnector = (stage: PipelineStage, next: PipelineStage) => ["failed", "cancelled"].includes(stage.status) || next.status === "pending" || next.status === "skipped"
  ? "bg-slate-200 dark:bg-dark-border"
  : next.status === "failed" || next.status === "cancelled"
    ? "bg-rose-400"
    : stage.status === "partial" || next.status === "partial"
      ? "bg-amber-400"
      : "bg-indigo-500";

function PipelineProgressBody({ pipeline, retryingStage, onRetry, compact = false }: {
  pipeline: PipelineRun | null;
  retryingStage: PipelineStage["id"] | null;
  onRetry: (stageId: PipelineStage["id"]) => void;
  compact?: boolean;
}) {
  if (!pipeline) return <p className={`${compact ? "mt-2 p-3" : "mt-4 p-4"} rounded-md bg-slate-50 text-xs text-slate-500 dark:bg-dark-bg3`}>No pipeline run has been recorded yet. Use Run pipeline above or beside a vendor.</p>;

  return <>
    <p className="sr-only" aria-live="polite">{pipeline.current_stage ? `${words(pipeline.current_stage)} stage is ${pipeline.status}.` : `Pipeline ${pipeline.status}.`}</p>
    <div className={`${compact ? "mt-1" : "mt-3"} overflow-x-auto`}><div className={`mx-auto flex min-w-[520px] max-w-3xl items-start ${compact ? "px-1" : "px-3"}`}>{pipeline.stages.map((stage, index) => <div key={stage.id} className="contents">
      <PipelineStageNode compact={compact} stage={stage} index={index} runCreatedAt={pipeline.created_at} retrying={retryingStage === stage.id} onRetry={() => onRetry(stage.id)} />
      {index < pipeline.stages.length - 1 && <div aria-hidden="true" className={`${compact ? "mt-2.5" : "mt-4"} h-0.5 min-w-10 flex-1 transition-colors ${pipelineConnector(stage, pipeline.stages[index + 1])}`} />}
    </div>)}</div></div>
    {pipeline.replace_existing && <p className={`${compact ? "mt-1" : "mt-2"} text-[10px] text-slate-500`}>Replacement is committed only after Shopify verifies the staged JSON. Earlier failures keep the prior active vendor data.</p>}
  </>;
}

function BatchCard({ batch, assignees, busy, onAction }: {
  batch: WorkBatch;
  assignees: DirectoryUser[];
  busy: string;
  onAction: (key: string, action: () => Promise<unknown>) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const linkedBusy = busy.startsWith(`${batch.id}:`);
  const isActionBusy = (action: string) => busy === `${batch.id}:${action}`;
  const patch = (values: Record<string, unknown>) => onAction(`${batch.id}:patch`, () => vendorCoverageApi.patchBatch(batch.id, { version: batch.version, ...values }));
  const createTask = () => onAction(`${batch.id}:task`, () => taskApi.create({
    title: `${batch.vendor_name}: ${words(batch.work_type)} review`,
    description: `Vendor Coverage batch #${batch.id}. ${batch.counts.changes} expected change(s), ${batch.counts.issues} issue(s).`,
    assignee_id: batch.owner_id,
    due_date: batch.due_date,
    priority: batch.counts.issues ? "High" : "Medium",
    tag_process: "Vendor Coverage",
    tag_store: "Shopify",
    tag_system: "Viktor",
    source_system: "vendor_coverage_batch",
    source_record_id: String(batch.id),
  }));

  return <section className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 p-3 dark:border-dark-border">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="text-sm text-slate-900 dark:text-white">{words(batch.work_type)}</strong>
          <Status value={batch.status} /><Status value={batch.comparison_status} /><Status value={batch.verification_status} />
        </div>
        <p className="mt-1 text-[10px] text-slate-500">Batch #{batch.id} · {batch.counts.baseline_checked}/{batch.counts.comparison_total} checked · {batch.counts.baseline_matches} matched · {batch.counts.baseline_mismatches} gaps · {batch.counts.baseline_missing} missing · {batch.counts.executed} Viktor done</p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <label className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-slate-500">Owner
          <select value={batch.owner_id || ""} onChange={event => {
            const person = assignees.find(item => item.id === Number(event.target.value));
            void patch({ owner_id: person?.id || null, owner_name: person?.name || null });
          }} className="h-8 w-44 rounded-lg border border-slate-200 bg-white px-2 text-xs font-normal normal-case text-slate-700 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text2">
            <option value="">Unassigned</option>{assignees.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-[9px] font-semibold uppercase text-slate-500">Due date
          <input type="date" value={batch.due_date || ""} onChange={event => void patch({ due_date: event.target.value || null })} className="h-8 w-40 rounded-lg border border-slate-200 bg-white px-2 text-xs font-normal normal-case text-slate-700 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text2" />
        </label>
      </div>
    </div>
    {batch.blocker && <p className="mx-3 mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">Blocker: {batch.blocker}</p>}
    <div className="max-h-56 overflow-auto p-3">
      <ColorableTable id="VendorCoverageTab-1"><table className="w-full min-w-[900px] text-left text-xs"><thead className="text-slate-400"><tr><th className="pb-2">SKU / style</th><th>Shopify before</th><th>Vendor expected</th><th>Issue</th><th>Viktor</th><th>Final Shopify</th></tr></thead>
        <tbody>{batch.changes.map(change => <tr key={change.id} className="border-t border-dark-border/50 align-top h-10"><td className="py-2 pr-2 font-medium text-slate-700 dark:text-dark-text2">{change.sku || change.style || "Missing ID"}<div className="font-normal text-slate-400">{[change.color, change.size].filter(Boolean).join(" / ")}</div></td><td className="max-w-[190px] py-2 pr-2"><Status value={change.baseline_status} /><div className="mt-1 break-words text-slate-500">{change.current_value || change.baseline_error || "Not checked"}</div></td><td className="py-2 pr-2 text-slate-600 dark:text-dark-text3">{change.field_name}: {change.expected_value || "—"}</td><td className="py-2 pr-2 text-amber-600">{change.issue_text || "—"}</td><td className="py-2 pr-2"><Status value={change.execution_status} /></td><td className="py-2"><Status value={change.verification_status} />{change.verification_error && <div className="mt-1 text-rose-500">{change.verification_error}</div>}</td></tr>)}</tbody>
      </table></ColorableTable>
    </div>
    <div className="flex flex-wrap gap-2 border-t border-slate-100 p-3 dark:border-dark-border">
      {batch.approval_status !== "approved" && !batch.excluded && <button disabled={linkedBusy} aria-busy={isActionBusy("approve")} onClick={() => void onAction(`${batch.id}:approve`, () => vendorCoverageApi.decide(batch.id, batch.version, "approved"))} className="rounded-lg bg-indigo-600 px-3 py-2 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40">{isActionBusy("approve") ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Processing...</> : <><CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />Approve work</>}</button>}
      {!batch.excluded && <button disabled={linkedBusy || batch.approval_status !== "approved" || batch.viktor_status === "running"} aria-busy={isActionBusy("viktor")} onClick={() => void onAction(`${batch.id}:viktor`, () => vendorCoverageApi.sendToViktor(batch.id))} className="rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-dark-border dark:text-dark-text2">{isActionBusy("viktor") ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Processing...</> : <><Play className="mr-1 inline h-3.5 w-3.5" />Send to Viktor</>}</button>}
      {!batch.excluded && <button disabled={linkedBusy} aria-busy={isActionBusy("baseline")} onClick={() => void onAction(`${batch.id}:baseline`, () => vendorCoverageApi.baseline(batch.id))} className="rounded-lg border border-sky-200 px-3 py-2 text-[11px] font-semibold text-sky-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-sky-800 dark:text-sky-300">{isActionBusy("baseline") ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Processing...</> : <><RefreshCw className="mr-1 inline h-3.5 w-3.5" />Recheck Shopify baseline</>}</button>}
      {!batch.excluded && <button disabled={linkedBusy || batch.approval_status !== "approved" || batch.viktor_status !== "completed"} aria-busy={isActionBusy("verify")} onClick={() => void onAction(`${batch.id}:verify`, () => vendorCoverageApi.verify(batch.id))} className="rounded-lg border border-emerald-200 px-3 py-2 text-[11px] font-semibold text-emerald-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-emerald-800 dark:text-emerald-300">{isActionBusy("verify") ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Processing...</> : <><ShieldCheck className="mr-1 inline h-3.5 w-3.5" />Verify final Shopify</>}</button>}
      {!batch.excluded && <button disabled={linkedBusy} aria-busy={isActionBusy("exclude")} onClick={() => void onAction(`${batch.id}:exclude`, () => vendorCoverageApi.decide(batch.id, batch.version, "excluded"))} className="rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-500 disabled:cursor-not-allowed disabled:opacity-40 dark:border-dark-border">{isActionBusy("exclude") ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Processing...</> : <><XCircle className="mr-1 inline h-3.5 w-3.5" />Exclude</>}</button>}
      <button disabled={linkedBusy} aria-busy={isActionBusy("task")} onClick={() => void createTask()} className="rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-dark-border dark:text-dark-text3">{isActionBusy("task") ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Processing...</> : <><UserRound className="mr-1 inline h-3.5 w-3.5" />Create task</>}</button>
    </div>
    <div className="flex gap-2 px-3 pb-3"><input value={note} onChange={event => setNote(event.target.value)} placeholder="Add an audit note…" className="h-8 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-dark-border dark:bg-dark-bg dark:text-dark-text2" /><button disabled={linkedBusy || !note.trim()} aria-busy={isActionBusy("note")} aria-label={isActionBusy("note") ? "Adding note" : "Add note"} onClick={() => void onAction(`${batch.id}:note`, async () => { await vendorCoverageApi.note(batch.id, note); setNote(""); })} className="rounded-lg border border-slate-200 px-3 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 dark:border-dark-border">{isActionBusy("note") ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MessageSquarePlus className="h-3.5 w-3.5" />}</button></div>
  </section>;
}

type MainView = "vendors" | "returns" | "connections";
type DetailSection = "overview" | "work" | "notes" | "checks";
type ReturnSection = "overview" | "content" | "verification" | "notes" | "checks";
type SortDirection = "asc" | "desc";
type VendorSortKey = "vendor" | "last_received" | "latest_verified_at" | "open_work" | "next_action" | "status";
type ReturnSortKey = "physical_item" | "vendor" | "pricing" | "shopify";
const UNASSIGNED_VENDOR = "Unassigned vendor";

const compareSortValues = (left: string | number | null | undefined, right: string | number | null | undefined, direction: SortDirection) => {
  if (left === null || left === undefined || left === "") return right === null || right === undefined || right === "" ? 0 : 1;
  if (right === null || right === undefined || right === "") return -1;
  const result = typeof left === "number" && typeof right === "number"
    ? left - right
    : String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: "base" });
  return direction === "asc" ? result : -result;
};

const dateValue = (value?: string | null) => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

const vendorPriority = (vendor: VendorSummary) => vendor.vendor === UNASSIGNED_VENDOR ? 1 : ({
  needs_review: 0,
  open: 2,
  received: 3,
  unknown: 4,
  received_complete: 5,
  verified_live: 6,
  awaiting_freshdesk: 2,
}[vendor.status] ?? 4);

function SortableHeader({ label, active, direction, onSort }: {
  label: string;
  active: boolean;
  direction: SortDirection;
  onSort: () => void;
}) {
  const Icon = !active ? ArrowUpDown : direction === "asc" ? ArrowUp : ArrowDown;
  return <th scope="col" aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"} className="px-2 py-2.5">
    <button type="button" onClick={onSort} className="group inline-flex cursor-pointer items-center gap-1.5 text-left">
      <span>{label}</span><Icon className={`h-3 w-3 shrink-0 ${active ? "text-indigo-500" : "opacity-30 group-hover:opacity-70"}`} />
    </button>
  </th>;
}

const vendorAction = (vendor: VendorSummary) => {
  if (vendor.next_action) return vendor.next_action;
  if (vendor.confirmed_missing_files) return `${vendor.confirmed_missing_files} confirmed missing file${vendor.confirmed_missing_files === 1 ? "" : "s"} need follow-up`;
  if (vendor.ambiguous_files) return `${vendor.ambiguous_files} source file${vendor.ambiguous_files === 1 ? "" : "s"} need matching review`;
  if (vendor.request_issues) return `${vendor.request_issues} source file issue${vendor.request_issues === 1 ? "" : "s"} need review`;
  if (vendor.issues) return `${vendor.issues} content issue${vendor.issues === 1 ? "" : "s"} need review`;
  if (vendor.baseline_errors) return `${vendor.baseline_errors} Shopify check${vendor.baseline_errors === 1 ? "" : "s"} failed`;
  if (vendor.baseline_missing) return `${vendor.baseline_missing} Shopify item${vendor.baseline_missing === 1 ? " is" : "s are"} missing`;
  if (vendor.baseline_mismatches) return `${vendor.baseline_mismatches} Shopify gap${vendor.baseline_mismatches === 1 ? "" : "s"} need work`;
  if (vendor.comparison_status === "incomplete") return `${vendor.baseline_checked}/${vendor.changes} Shopify checks complete`;
  if (vendor.comparison_status === "no_gaps") return "No Shopify gaps found";
  if (vendor.open_batches) return `${vendor.open_batches} work batch${vendor.open_batches === 1 ? "" : "es"} still open`;
  if (vendor.status === "verified_live") return "No received-file work outstanding";
  if (vendor.files) return "Review the received source file";
  return "No Freshdesk attachment received";
};

export default function VendorCoverageTab() {
  const [overview, setOverview] = useState<CoverageOverview | null>(null);
  const [returnItems, setReturnItems] = useState<ReturnItem[]>([]);
  const [detail, setDetail] = useState<VendorDetail | null>(null);
  const [selectedReturn, setSelectedReturn] = useState<ReturnItem | null>(null);
  const [assignees, setAssignees] = useState<DirectoryUser[]>([]);
  const [view, setView] = useState<MainView>("vendors");
  const [layout, setLayout] = useState<"health" | "classic">("health");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [workType, setWorkType] = useState("all");
  const [vendorSort, setVendorSort] = useState<{ key: VendorSortKey; direction: SortDirection }>({ key: "status", direction: "asc" });
  const [returnSort, setReturnSort] = useState<{ key: ReturnSortKey; direction: SortDirection }>({ key: "physical_item", direction: "asc" });
  const [section, setSection] = useState<DetailSection>("overview");
  const [returnSection, setReturnSection] = useState<ReturnSection>("overview");
  const [vendorNote, setVendorNote] = useState("");
  const [followupTitle, setFollowupTitle] = useState("");
  const [loading, setLoading] = useState(true);
  const [pipeline, setPipeline] = useState<PipelineRun | null>(null);
  const [pipelineVisible, setPipelineVisible] = useState(false);
  const [retryingStage, setRetryingStage] = useState<PipelineStage["id"] | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const syncing = pipelineIsActive(pipeline);
  const globalSyncing = syncing && pipeline?.scope === "all";

  const loadOverview = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) {
      setLoading(true);
      setError("");
    }
    try {
      const [coverage, returns] = await Promise.all([
        vendorCoverageApi.overview(signal),
        vendorCoverageApi.returns(signal),
      ]);
      setOverview(coverage);
      setReturnItems(returns);
    } catch (reason) {
      if (!signal?.aborted && !silent) setError(reason instanceof Error ? reason.message : "Vendor Coverage failed to load");
    } finally {
      if (!signal?.aborted && !silent) setLoading(false);
    }
  }, []);
  const loadVendor = useCallback(async (vendor: string) => {
    setError("");
    try {
      const vendorDetail = await vendorCoverageApi.vendor(vendor);
      setDetail(vendorDetail);
      if (pipelineIsActive(vendorDetail.pipeline)) {
        setPipeline(vendorDetail.pipeline);
        setPipelineVisible(true);
      }
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Vendor failed to load"); }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadOverview(controller.signal);
    void vendorCoverageApi.pipelineStatus(undefined, controller.signal).then(run => {
      if (controller.signal.aborted) return;
      setPipeline(run);
      setPipelineVisible(visible => visible || pipelineIsActive(run));
    }).catch(() => undefined);
    void taskApi.meta().then(meta => setAssignees(meta.assignees)).catch(() => undefined);
    return () => controller.abort();
  }, [loadOverview]);
  useEffect(() => {
    if (!pipeline || !pipelineIsActive(pipeline)) return;
    const controller = new AbortController();
    let timer = 0;
    const poll = async () => {
      try {
        const updated = await vendorCoverageApi.pipelineStatus(pipeline.id, controller.signal);
        if (!updated || controller.signal.aborted) return;
        setPipeline(updated);
        await loadOverview(controller.signal, true);
        if (detail) await loadVendor(detail.vendor);
        if (controller.signal.aborted) return;
        if (pipelineIsActive(updated)) {
          timer = window.setTimeout(poll, 1500);
        } else {
          await loadOverview();
          if (detail) await loadVendor(detail.vendor);
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Pipeline status failed to load");
          timer = window.setTimeout(poll, 3000);
        }
      }
    };
    timer = window.setTimeout(poll, 1000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [pipeline?.id, pipeline?.status, detail?.vendor, loadOverview, loadVendor]);
  useEffect(() => {
    if (!detail && !selectedReturn) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setDetail(null);
      setSelectedReturn(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [detail, selectedReturn]);

  const rows = useMemo(() => (overview?.vendors || []).filter(row => {
    if (filter === "complete" && !row.received_work_complete && row.status !== "verified_live") return false;
    if (filter === "open" && !row.open_batches && !row.open_changes && !row.open_items) return false;
    if (filter === "missing" && !row.confirmed_missing_files) return false;
    if (filter === "matched" && !row.baseline_matches) return false;
    if (filter === "gaps" && !row.baseline_mismatches) return false;
    if (filter === "shopify-missing" && !row.baseline_missing) return false;
    if (filter === "blocked" && !row.baseline_blocked) return false;
    if (filter === "errors" && !row.baseline_errors) return false;
    if (workType === "styles" && !row.new_styles) return false;
    if (workType === "colors" && !row.new_colors) return false;
    if (workType === "inventory" && (!row.inventory_mode || row.inventory_mode === "unknown")) return false;
    const needle = search.trim().toLowerCase();
    return !needle || `${row.vendor} ${row.latest_file || ""} ${row.shopify_store || ""}`.toLowerCase().includes(needle);
  }).sort((left, right) => {
    const direction = vendorSort.direction;
    switch (vendorSort.key) {
      case "last_received": return compareSortValues(dateValue(left.last_received), dateValue(right.last_received), direction);
      case "latest_verified_at": return compareSortValues(dateValue(left.latest_verified_at), dateValue(right.latest_verified_at), direction);
      case "open_work": return compareSortValues(left.open_batches, right.open_batches, direction)
        || compareSortValues(left.open_changes ?? left.open_items ?? 0, right.open_changes ?? right.open_items ?? 0, direction);
      case "next_action": return compareSortValues(vendorAction(left), vendorAction(right), direction)
        || compareSortValues(left.owner_name, right.owner_name, direction);
      case "status": return compareSortValues(vendorPriority(left), vendorPriority(right), direction)
        || compareSortValues(left.vendor, right.vendor, direction);
      default: return compareSortValues(left.vendor, right.vendor, direction);
    }
  }), [overview, search, filter, workType, vendorSort]);
  const sortedReturnItems = useMemo(() => [...returnItems].sort((left, right) => {
    const direction = returnSort.direction;
    switch (returnSort.key) {
      case "vendor": return compareSortValues(left.vendor_name, right.vendor_name, direction)
        || compareSortValues(left.sku, right.sku, direction);
      case "pricing": return compareSortValues(Number(left.cost), Number(right.cost), direction)
        || compareSortValues(Number(left.expected_price), Number(right.expected_price), direction);
      case "shopify": return compareSortValues(left.verification_status, right.verification_status, direction)
        || compareSortValues(left.shopify_store, right.shopify_store, direction);
      default: return compareSortValues(left.physical_item_id, right.physical_item_id, direction)
        || compareSortValues(dateValue(left.created_at), dateValue(right.created_at), direction);
    }
  }), [returnItems, returnSort]);
  const stores = useMemo(() => [...new Set((overview?.vendors || []).map(item => item.shopify_store).filter(Boolean))], [overview]);
  const currentVendor = detail ? overview?.vendors.find(item => item.vendor === detail.vendor) : null;
  const detailPipeline = detail && pipeline?.vendor_name?.toLowerCase() === detail.vendor.toLowerCase()
    && (!detail.pipeline || pipeline.id >= detail.pipeline.id)
    ? pipeline
    : detail?.pipeline || null;
  const openDetailBatches = detail?.batches.filter(batch => !batch.excluded && batch.status !== "verified_live") || [];
  const totalDetailChanges = detail?.batches.reduce((total, batch) => total + batch.counts.comparison_total, 0) || 0;
  const baselineDetailChanges = detail?.batches.reduce((total, batch) => total + batch.counts.baseline_checked, 0) || 0;
  const baselineDetailMatches = detail?.batches.reduce((total, batch) => total + batch.counts.baseline_matches, 0) || 0;
  const baselineDetailMismatches = detail?.batches.reduce((total, batch) => total + batch.counts.baseline_mismatches, 0) || 0;
  const baselineDetailMissing = detail?.batches.reduce((total, batch) => total + batch.counts.baseline_missing, 0) || 0;
  const baselineDetailErrors = detail?.batches.reduce((total, batch) => total + batch.counts.baseline_errors, 0) || 0;
  const baselineDetailBlocked = detail?.batches.reduce((total, batch) => total + batch.counts.baseline_blocked, 0) || 0;
  const baselineDetailPending = detail?.batches.reduce((total, batch) => total + batch.counts.baseline_pending, 0) || 0;
  const verifiedDetailChanges = detail?.batches.reduce((total, batch) => total + batch.counts.verified, 0) || 0;
  const receivedWorkComplete = overview?.summary.received_work_complete ?? overview?.summary.verified_live ?? 0;
  const vendorsWithOpenWork = overview?.summary.vendors_with_open_work
    ?? overview?.vendors.filter(item => item.open_batches > 0 || (item.open_changes || item.open_items || 0) > 0).length
    ?? 0;
  const confirmedMissingFiles = overview?.summary.confirmed_missing_files
    ?? overview?.vendors.reduce((total, item) => total + (item.confirmed_missing_files || 0), 0)
    ?? 0;
  const trackerReference = detail?.tracker || detail?.reference || currentVendor?.tracker || currentVendor?.reference || currentVendor || null;
  const noteBatch = openDetailBatches[0] || detail?.batches[0] || null;
  const currentNotes = detail?.events.filter(event => event.event_type === "note") || [];
  const sourceIssues = Object.entries(overview?.sources || {}).filter(([, source]) =>
    Boolean(source.error || source.reason || source.failed || ["error", "failed", "issues", "not_configured", "not_synced"].includes(source.status)),
  );

  const act = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError("");
    try {
      const result = await action();
      if (result && typeof result === "object" && "stages" in result && "progress_percent" in result) {
        setPipeline(result as PipelineRun);
        setPipelineVisible(true);
        return;
      }
      if (detail) await loadVendor(detail.vendor);
      await loadOverview();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Action failed");
    } finally {
      setBusy("");
    }
  };
  const verifyReturn = async (item: ReturnItem) => {
    const key = `return:${item.id}`;
    setBusy(key);
    setError("");
    try {
      const updated = await vendorCoverageApi.verifyReturn(item.id);
      setSelectedReturn(current => current?.id === item.id ? updated : current);
      await loadOverview();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Return verification failed");
    } finally {
      setBusy("");
    }
  };
  const addVendorNote = async () => {
    const message = vendorNote.trim();
    if (!noteBatch || !message) return;
    await act("vendor-note", async () => {
      await vendorCoverageApi.note(noteBatch.id, message);
      setVendorNote("");
    });
  };
  const addFollowupTask = async () => {
    const title = followupTitle.trim();
    if (!detail || !noteBatch || !title) return;
    await act("vendor-task", async () => {
      await taskApi.create({
        title,
        description: `Vendor Coverage follow-up for ${detail.vendor}, batch #${noteBatch.id}.`,
        assignee_id: noteBatch.owner_id,
        due_date: noteBatch.due_date,
        priority: noteBatch.counts.issues ? "High" : "Medium",
        tag_process: "Vendor Coverage",
        tag_store: "Shopify",
        tag_system: "Viktor",
        source_system: "vendor_coverage_batch",
        source_record_id: String(noteBatch.id),
      });
      setFollowupTitle("");
    });
  };
  const startPipeline = async (vendor?: string) => {
    setError("");
    try {
      const run = vendor ? await vendorCoverageApi.syncVendor(vendor) : await vendorCoverageApi.sync();
      setPipeline(run);
      setPipelineVisible(true);
      if (detail && vendor?.toLowerCase() === detail.vendor.toLowerCase()) {
        setDetail({ ...detail, pipeline: run });
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pipeline could not be started");
    }
  };
  const stopPipeline = async (target: PipelineRun | null) => {
    if (!pipelineIsActive(target) || !target || stoppingRunId) return;
    const label = target.vendor_name ? `${target.vendor_name} pipeline` : "all-vendors pipeline";
    if (!window.confirm(`Stop the ${label}? Completed work will be preserved and remaining stages will be skipped.`)) return;
    setError("");
    setStoppingRunId(target.id);
    try {
      const updated = await vendorCoverageApi.cancelPipeline(target.id);
      setPipeline(updated);
      setPipelineVisible(true);
      setDetail(current => current && updated.vendor_name?.toLowerCase() === current.vendor.toLowerCase()
        ? { ...current, pipeline: updated }
        : current);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pipeline could not be stopped");
    } finally {
      setStoppingRunId(null);
    }
  };
  const retryPipelineStage = async (stageId: PipelineStage["id"], target = pipeline) => {
    if (!target) return;
    setError("");
    setRetryingStage(stageId);
    try {
      const updated = await vendorCoverageApi.retryPipelineStage(target.id, stageId);
      setPipeline(updated);
      setPipelineVisible(true);
      if (detail && updated.vendor_name?.toLowerCase() === detail.vendor.toLowerCase()) {
        setDetail({ ...detail, pipeline: updated });
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pipeline stage could not be retried");
    } finally {
      setRetryingStage(null);
    }
  };
  const openVendor = (vendor: string) => {
    setSection("overview");
    setVendorNote("");
    setFollowupTitle("");
    setSelectedReturn(null);
    void loadVendor(vendor);
  };
  const openReturn = (item: ReturnItem) => {
    setReturnSection("overview");
    setDetail(null);
    setSelectedReturn(item);
  };
  const clearFilters = () => {
    setSearch("");
    setFilter("all");
    setWorkType("all");
  };
  const toggleVendorSort = (key: VendorSortKey) => setVendorSort(current => current.key === key
    ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
    : { key, direction: "asc" });
  const toggleReturnSort = (key: ReturnSortKey) => setReturnSort(current => current.key === key
    ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
    : { key, direction: "asc" });
  const detailTabs = [
    ["overview", "Overview"], ["work", "Files and work"],
    ["notes", "Notes and tasks"], ["checks", "Checks and tools"],
  ] as const;
  const returnTabs = [
    ["overview", "Overview"], ["content", "Content"], ["verification", "Live verification"],
    ["notes", "Notes and tasks"], ["checks", "Checks and tools"],
  ] as const;
  const cardClass = "rounded-lg border border-slate-200 bg-white px-3 py-2 text-left transition hover:border-indigo-300 dark:border-dark-border dark:bg-dark-bg2";

  const layoutSwitch = null;
  const healthOn = layout === "health";

  return <div className="relative h-full min-h-0 overflow-hidden bg-slate-50 text-slate-900 dark:bg-dark-bg dark:text-dark-text">
    {healthOn && <div className="h-full min-h-0 overflow-auto px-3 pb-3 sm:px-5 sm:pb-5">
      {error && <div role="alert" className="mt-3 flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300"><AlertTriangle className="h-4 w-4 shrink-0" />{error}</div>}
      {pipelineVisible && pipeline && <section aria-label={`Pipeline progress for ${pipeline.vendor_name || "all vendors"}`} className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-dark-border dark:bg-dark-bg2">
        <div className="flex items-center justify-between gap-2 text-[10px] font-semibold text-slate-600 dark:text-dark-text3"><span>{pipeline.vendor_name ? `${pipeline.vendor_name} pipeline` : "All vendors pipeline"}</span><span className="flex items-center gap-1.5"><Status value={pipeline.status} />{pipelineIsActive(pipeline) && <button type="button" disabled={stoppingRunId === pipeline.id || pipeline.status === "cancelling"} onClick={() => void stopPipeline(pipeline)} className="rounded border border-rose-300 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 disabled:opacity-50 dark:border-rose-800 dark:text-rose-300"><Square className="mr-1 inline h-2.5 w-2.5 fill-current" />{stoppingRunId === pipeline.id || pipeline.status === "cancelling" ? "Stopping..." : "Stop"}</button>}</span></div>
        <PipelineProgressBody compact pipeline={pipeline} retryingStage={retryingStage} onRetry={stageId => void retryPipelineStage(stageId)} />
      </section>}
      {loading && !overview ? <div role="status" aria-label="Loading vendor coverage" className="mt-3 min-h-[420px]"><TableSkeleton rows={8} cols={7} /></div>
        : <VendorCoverageHealth rows={overview?.vendors || []} onOpen={row => openVendor(row.vendor)} actionOf={vendorAction}
          fetchedAt={overview?.generated_at ?? null} refreshing={loading} onRefresh={() => void loadOverview()}
          headerActions={<>
            {layoutSwitch}
            <button type="button" className="tm-btn tm-cta" disabled={syncing} title={syncing && pipeline?.vendor_name ? `${pipeline.vendor_name} pipeline is running` : "Run the pipeline for all managed vendors"} onClick={() => void startPipeline()}><RefreshCw size={14} className={globalSyncing ? "animate-spin" : ""} />{globalSyncing ? "Running all vendors" : "Run vendor"}</button>
          </>} />}
    </div>}
    {!healthOn && <div className="flex h-full min-h-0 flex-col">
    <div className="shrink-0 border-b border-slate-200 bg-slate-50 px-3 pt-2 dark:border-dark-border dark:bg-dark-bg sm:px-4 sm:pt-3">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="flex flex-wrap items-center gap-2 text-lg font-bold tracking-tight text-slate-900 dark:text-white">
          <Store className="h-4 w-4 text-indigo-600" />Product Listings · Vendor coverage
          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300">
            {stores.length === 1 ? stores[0] : stores.length ? `${stores.length} stores` : "Store not configured"}
          </span>
        </h2>
        <p className="mt-0.5 text-[11px] text-slate-500">Managed vendors, Freshdesk attachments, parsed listing work, Viktor execution, and Shopify proof.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {pipelineVisible && pipeline && <section aria-label={`Pipeline progress for ${pipeline.vendor_name || "all vendors"}: ${words(pipeline.current_stage || pipeline.status)} is ${words(pipeline.status)}`} className="w-[480px] max-w-full px-1">
          <div className="flex items-center justify-between gap-2 text-[10px] font-semibold text-slate-600 dark:text-dark-text3"><span>{pipeline.vendor_name ? `${pipeline.vendor_name} pipeline` : "All vendors pipeline"}</span><span className="flex items-center gap-1.5"><Status value={pipeline.status} />{pipelineIsActive(pipeline) && <button type="button" disabled={stoppingRunId === pipeline.id || pipeline.status === "cancelling"} onClick={() => void stopPipeline(pipeline)} className="rounded border border-rose-300 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 disabled:opacity-50 dark:border-rose-800 dark:text-rose-300"><Square className="mr-1 inline h-2.5 w-2.5 fill-current" />{stoppingRunId === pipeline.id || pipeline.status === "cancelling" ? "Stopping..." : "Stop"}</button>}</span></div>
          <div className="mt-0.5 flex items-start px-1">{pipeline.stages.map((stage, index) => <div key={stage.id} className="contents">
            <PipelineStageNode compact stage={stage} index={index} runCreatedAt={pipeline.created_at} retrying={retryingStage === stage.id} onRetry={() => void retryPipelineStage(stage.id)} />
            {index < pipeline.stages.length - 1 && <div aria-hidden="true" className={`mt-2.5 h-0.5 min-w-4 flex-1 ${pipelineConnector(stage, pipeline.stages[index + 1])}`} />}
          </div>)}</div>
        </section>}
        {layoutSwitch}
        <button disabled={syncing} title={syncing && pipeline?.vendor_name ? `${pipeline.vendor_name} pipeline is running` : "Run the pipeline for all managed vendors"} onClick={() => void startPipeline()} className="rounded-md border border-indigo-600 bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"><RefreshCw className={`mr-1 inline h-3.5 w-3.5 ${globalSyncing ? "animate-spin" : ""}`} />{globalSyncing ? "Running all vendors" : "Run vendor"}</button>
      </div>
    </header>

    <nav className="mt-2 flex gap-2 overflow-x-auto pb-2" aria-label="Vendor Coverage views">
      {([[
        "vendors", "All vendors",
      ], ["returns", `Return sale items${returnItems.length ? ` (${returnItems.length})` : ""}`], ["connections", "Connections"]] as const).map(([key, label]) => <button key={key} onClick={() => setView(key)} className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold ${view === key ? "bg-indigo-600 text-white" : "border border-slate-200 bg-white text-slate-600 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text3"}`}>{label}</button>)}
    </nav>
    </div>
    <div className="min-h-0 flex-1 overflow-auto px-3 pb-3 sm:px-5 sm:pb-5">

    {error && <div role="alert" className="mt-3 flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300"><AlertTriangle className="h-4 w-4 shrink-0" />{error}</div>}
    {loading ? <div role="status" aria-label="Loading vendor coverage" className="mt-3 min-h-[420px]"><TableSkeleton rows={8} cols={7} /></div> : view === "vendors" ? <>
      {!!sourceIssues.length && <button type="button" onClick={() => setView("connections")} className="mt-3 flex w-full items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-left text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"><span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />{sourceIssues.map(([name]) => words(name)).join(", ")} need attention. Open connection health for details.</span><ChevronRight className="h-4 w-4 shrink-0" /></button>}
      <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-3">
        <button onClick={() => setFilter(filter === "complete" ? "all" : "complete")} className={`${cardClass} ${filter === "complete" ? "ring-2 ring-indigo-500" : ""}`}><span className="text-[11px] font-medium text-slate-600 dark:text-dark-text3">Received work complete</span><strong className="mt-0.5 block text-xl leading-tight text-slate-900 dark:text-white">{receivedWorkComplete} / {overview?.summary.vendors || 0}</strong><small className="block truncate text-[10px] leading-4 text-slate-500">Received changes verified live</small></button>
        <button onClick={() => setFilter(filter === "open" ? "all" : "open")} className={`${cardClass} ${filter === "open" ? "ring-2 ring-indigo-500" : ""}`}><span className="text-[11px] font-medium text-slate-600 dark:text-dark-text3">Vendors with open work</span><strong className="mt-0.5 block text-xl leading-tight text-slate-900 dark:text-white">{vendorsWithOpenWork}</strong><small className="block truncate text-[10px] leading-4 text-slate-500">Received batches still in progress</small></button>
        <button onClick={() => setFilter(filter === "missing" ? "all" : "missing")} className={`${cardClass} ${filter === "missing" ? "ring-2 ring-indigo-500" : ""}`}><span className="text-[11px] font-medium text-slate-600 dark:text-dark-text3">Confirmed missing files</span><strong className="mt-0.5 block text-xl leading-tight text-slate-900 dark:text-white">{confirmedMissingFiles}</strong><small className="block truncate text-[10px] leading-4 text-slate-500">Missing only when evidence confirms it</small></button>
      </div>
      <section className="mt-2 rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-dark-border dark:bg-dark-bg2" aria-label="Shopify comparison summary">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-xs font-bold text-slate-900 dark:text-white">Shopify comparison</h3><p className="text-[10px] leading-4 text-slate-500">Parsed inventory, style, color, size and listing expectations compared with live Shopify.</p></div><Status value={(overview?.summary.comparison_total || 0) > 0 && !(overview?.summary.baseline_pending || 0) && !(overview?.summary.baseline_blocked || 0) && !(overview?.summary.baseline_errors || 0) && !(overview?.summary.baseline_mismatches || 0) && !(overview?.summary.baseline_missing || 0) ? "no_gaps" : (overview?.summary.baseline_errors || 0) ? "errors" : (overview?.summary.baseline_blocked || 0) ? "blocked" : (overview?.summary.baseline_pending || 0) ? "incomplete" : (overview?.summary.baseline_mismatches || 0) || (overview?.summary.baseline_missing || 0) ? "gaps_found" : "not_started"} /></div>
        <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3 xl:grid-cols-6">
          <div className="rounded-md bg-slate-50 px-2 py-1.5 dark:bg-dark-bg3"><span className="text-[9px] uppercase text-slate-500">Checked</span><strong className="block text-base leading-tight">{overview?.summary.baseline_checked || 0} / {overview?.summary.comparison_total || 0}</strong></div>
          <button onClick={() => setFilter(filter === "matched" ? "all" : "matched")} className={`rounded-md bg-emerald-50 px-2 py-1.5 text-left dark:bg-emerald-950/30 ${filter === "matched" ? "ring-2 ring-emerald-500" : ""}`}><span className="text-[9px] uppercase text-emerald-700 dark:text-emerald-300">Matched</span><strong className="block text-base leading-tight text-emerald-700 dark:text-emerald-300">{overview?.summary.baseline_matches || 0}</strong></button>
          <button onClick={() => setFilter(filter === "gaps" ? "all" : "gaps")} className={`rounded-md bg-amber-50 px-2 py-1.5 text-left dark:bg-amber-950/30 ${filter === "gaps" ? "ring-2 ring-amber-500" : ""}`}><span className="text-[9px] uppercase text-amber-700 dark:text-amber-300">Gaps</span><strong className="block text-base leading-tight text-amber-700 dark:text-amber-300">{overview?.summary.baseline_mismatches || 0}</strong></button>
          <button onClick={() => setFilter(filter === "shopify-missing" ? "all" : "shopify-missing")} className={`rounded-md bg-rose-50 px-2 py-1.5 text-left dark:bg-rose-950/30 ${filter === "shopify-missing" ? "ring-2 ring-rose-500" : ""}`}><span className="text-[9px] uppercase text-rose-700 dark:text-rose-300">Missing</span><strong className="block text-base leading-tight text-rose-700 dark:text-rose-300">{overview?.summary.baseline_missing || 0}</strong></button>
          <button onClick={() => setFilter(filter === "blocked" ? "all" : "blocked")} className={`rounded-md bg-slate-50 px-2 py-1.5 text-left dark:bg-dark-bg3 ${filter === "blocked" ? "ring-2 ring-slate-500" : ""}`}><span className="text-[9px] uppercase text-slate-500">Blocked</span><strong className="block text-base leading-tight">{overview?.summary.baseline_blocked || 0}</strong></button>
          <button onClick={() => setFilter(filter === "errors" ? "all" : "errors")} className={`rounded-md bg-rose-50 px-2 py-1.5 text-left dark:bg-rose-950/30 ${filter === "errors" ? "ring-2 ring-rose-500" : ""}`}><span className="text-[9px] uppercase text-rose-700 dark:text-rose-300">Errors</span><strong className="block text-base leading-tight text-rose-700 dark:text-rose-300">{overview?.summary.baseline_errors || 0}</strong></button>
        </div>
      </section>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-3 text-xs text-slate-600 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text3"><span>{overview?.summary.vendors || 0} managed vendors · {overview?.summary.files || 0} stored Freshdesk files · {overview?.summary.batches || 0} parsed batches · {overview?.summary.comparison_clean || 0} clean vendor comparisons</span><span className="flex items-center gap-1.5"><ShieldCheck className="h-4 w-4 text-indigo-500" />A clean result requires every expected row to be checked.</span></div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <label className="relative min-w-[220px] flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" /><input value={search} onChange={event => setSearch(event.target.value)} aria-label="Search vendor coverage" placeholder="Search vendor, file or store…" className="h-9 w-full rounded-md border border-slate-200 bg-white pl-9 pr-3 text-xs dark:border-dark-border dark:bg-dark-bg2" /></label>
        <select value={workType} onChange={event => setWorkType(event.target.value)} aria-label="Listing work type" className="h-9 rounded-md border border-slate-200 bg-white px-3 text-xs dark:border-dark-border dark:bg-dark-bg2"><option value="all">All work types</option><option value="styles">New styles</option><option value="colors">New colors</option><option value="inventory">Configured inventory</option></select>
        <button onClick={clearFilters} className="h-9 rounded-md border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text3">Clear filters</button>
      </div>
      <p className="my-2 text-[11px] text-slate-500">{rows.length} vendor{rows.length === 1 ? "" : "s"} shown · select a vendor to inspect files, work, issues, assignments, and evidence</p>
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-dark-border dark:bg-dark-bg2">
        <ColorableTable id="VendorCoverageTab-2"><table className="w-full min-w-[1040px] border-collapse text-left text-xs [&_tr>th:last-child]:text-center [&_tr>td:last-child]:text-center">
          <thead className="bg-dark-bg2 text-[10px] uppercase tracking-wide text-indigo-700 dark:text-indigo-300"><tr>
            <SortableHeader label="Vendor" active={vendorSort.key === "vendor"} direction={vendorSort.direction} onSort={() => toggleVendorSort("vendor")} />
            <SortableHeader label="Latest file received" active={vendorSort.key === "last_received"} direction={vendorSort.direction} onSort={() => toggleVendorSort("last_received")} />
            <SortableHeader label="Shopify comparison" active={vendorSort.key === "latest_verified_at"} direction={vendorSort.direction} onSort={() => toggleVendorSort("latest_verified_at")} />
            <SortableHeader label="Open work" active={vendorSort.key === "open_work"} direction={vendorSort.direction} onSort={() => toggleVendorSort("open_work")} />
            <SortableHeader label="Next action / owner" active={vendorSort.key === "next_action"} direction={vendorSort.direction} onSort={() => toggleVendorSort("next_action")} />
            <SortableHeader label="Work status" active={vendorSort.key === "status"} direction={vendorSort.direction} onSort={() => toggleVendorSort("status")} />
            <th scope="col" className="px-2 py-2.5"><span className={PRODUCT_TABLE_HEADER_PILL}>Action</span></th>
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.vendor} className="border-t border-dark-border/50 align-middle hover:bg-dark-bg3/50 h-10">
            <td className="max-w-[280px] px-2 py-2"><div className="flex items-center gap-1"><button onClick={() => openVendor(row.vendor)} className="flex items-center gap-1 font-semibold text-indigo-600 hover:underline dark:text-indigo-300">{row.vendor}<ChevronRight className="h-3.5 w-3.5" /></button>{row.latest_ticket_url && <a href={row.latest_ticket_url} target="_blank" rel="noreferrer" aria-label={`Open ${row.vendor} Freshdesk ticket #${row.latest_ticket_id}`} title={`Open Freshdesk ticket #${row.latest_ticket_id}`} className="rounded p-1 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-300"><ExternalLink className="h-3.5 w-3.5" /></a>}</div><p className={`mt-1 text-[11px] ${row.vendor === UNASSIGNED_VENDOR ? "text-amber-600" : "text-slate-500"}`}>{row.vendor === UNASSIGNED_VENDOR ? "Freshdesk attachments need vendor mapping" : "Managed in Sheet1"}</p>{row.latest_failure && <p className="mt-1 flex items-start gap-1 text-[10px] leading-4 text-rose-600 dark:text-rose-300"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{row.latest_failure}</p>}</td>
            <td className="max-w-[220px] px-2 py-2"><span>{formatDate(row.last_received)}</span>{row.latest_file_id && row.latest_download_url ? <button type="button" title={`Open ${row.latest_file}`} onClick={() => void vendorCoverageApi.openFile(row.latest_file_id!).catch(reason => setError(reason instanceof Error ? reason.message : "Attachment could not be opened"))} className="mt-1 block max-w-full truncate text-left text-[11px] text-indigo-600 hover:underline dark:text-indigo-300">{row.latest_file}</button> : <p className="mt-1 truncate text-[11px] text-slate-500">No Freshdesk attachment received</p>}</td>
            <td className="min-w-[220px] px-2 py-2"><Status value={row.comparison_status} /><p className="mt-1 text-[11px] text-slate-600 dark:text-dark-text3">{row.baseline_checked}/{row.changes} checked · {row.baseline_matches} matched</p><p className="mt-1 text-[10px] text-slate-500">{row.baseline_mismatches} gaps · {row.baseline_missing} missing · {row.baseline_blocked} blocked · {row.baseline_errors} errors</p><p className="mt-1 text-[10px] text-slate-400">Final proof: {row.verified}/{row.changes} · {formatDate(row.latest_verified_at)}</p></td>
            <td className="px-2 py-2"><div className="flex flex-wrap items-center gap-x-1.5 text-[11px] font-semibold"><span className="text-violet-700 dark:text-violet-300">{row.open_batches} batch{row.open_batches === 1 ? "" : "es"}</span><span className="text-slate-300 dark:text-slate-600">·</span><span className="text-blue-700 dark:text-blue-300">{row.open_changes ?? row.open_items ?? Math.max(row.changes - row.verified, 0)} item{(row.open_changes ?? row.open_items ?? Math.max(row.changes - row.verified, 0)) === 1 ? "" : "s"}</span></div><div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px]"><span className="text-indigo-600 dark:text-indigo-300">{row.open_styles ?? row.new_styles} styles</span><span className="text-slate-300 dark:text-slate-600">·</span><span className="text-cyan-700 dark:text-cyan-300">{row.open_colors ?? row.new_colors} colors</span><span className="text-slate-300 dark:text-slate-600">·</span><span className={row.issues ? "text-rose-600 dark:text-rose-300" : "text-emerald-600 dark:text-emerald-300"}>{row.issues} issues</span></div></td>
            <td className="max-w-[260px] px-2 py-2"><span>{vendorAction(row)}</span><p className="mt-1 text-[11px] text-slate-500">Owner: {row.owner_name || "Unassigned"}</p></td>
            <td className="px-2 py-2"><Status value={row.status} /></td>
            <td className="px-2 py-2"><button type="button" disabled={syncing || !row.has_sender_email || row.vendor === UNASSIGNED_VENDOR} title={!row.has_sender_email ? "Add a verified sender email in vendor settings first" : syncing ? pipeline?.vendor_name === row.vendor ? `${row.vendor} pipeline is running` : `${pipeline?.vendor_name || "All vendors"} pipeline is already running` : "Replace this vendor's active data only after Shopify verifies the staged JSON"} onClick={() => void startPipeline(row.vendor)} className="whitespace-nowrap rounded-md border border-indigo-200 px-3 py-2 text-[11px] font-semibold text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-indigo-800 dark:text-indigo-300">{syncing && pipeline?.vendor_name === row.vendor ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Running</> : <><Play className="mr-1 inline h-3.5 w-3.5" />Run pipeline</>}</button></td>
          </tr>)}</tbody>
        </table></ColorableTable>
        {!rows.length && <div className="grid h-40 place-items-center text-xs text-slate-400"><span className="text-center"><Inbox className="mx-auto mb-2 h-6 w-6" />{overview?.summary.vendors ? "No vendors match these filters." : "No managed vendors were returned from Sheet1."}</span></div>}
      </div>
    </> : view === "returns" ? <>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-3 text-xs text-slate-600 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text3"><strong>{returnItems.length} returned sale item{returnItems.length === 1 ? "" : "s"}</strong><span>Open a vendor workspace to add a returned item with that vendor's configured Shopify store.</span></div>
      <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-dark-border dark:bg-dark-bg2">
        <ColorableTable id="VendorCoverageTab-3"><table className="w-full min-w-[760px] border-collapse text-left text-xs [&_tr>th:last-child]:text-center [&_tr>td:last-child]:text-center">
          <thead className="bg-dark-bg2 text-[10px] uppercase tracking-wide text-indigo-700 dark:text-indigo-300"><tr>
            <SortableHeader label="Physical item" active={returnSort.key === "physical_item"} direction={returnSort.direction} onSort={() => toggleReturnSort("physical_item")} />
            <SortableHeader label="Vendor / SKU" active={returnSort.key === "vendor"} direction={returnSort.direction} onSort={() => toggleReturnSort("vendor")} />
            <SortableHeader label="Pricing" active={returnSort.key === "pricing"} direction={returnSort.direction} onSort={() => toggleReturnSort("pricing")} />
            <SortableHeader label="Shopify" active={returnSort.key === "shopify"} direction={returnSort.direction} onSort={() => toggleReturnSort("shopify")} />
            <th scope="col" className="px-2 py-2.5"><span className={PRODUCT_TABLE_HEADER_PILL}>Action</span></th>
          </tr></thead>
          <tbody>{sortedReturnItems.map(item => <tr key={item.id} role="button" tabIndex={0} onClick={() => openReturn(item)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") openReturn(item); }} className="cursor-pointer border-t border-dark-border/50 hover:bg-dark-bg3/50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500 h-10"><td className="px-2 py-2 font-semibold">{item.physical_item_id}<p className="mt-1 text-[11px] font-normal text-slate-500">{formatDate(item.created_at)}</p></td><td className="px-2 py-2">{item.vendor_name}<p className="mt-1 text-[11px] text-slate-500">{item.sku || "SKU not linked"}</p></td><td className="px-2 py-2">Cost ${item.cost}<p className="mt-1 text-[11px] text-slate-500">Expected ${item.expected_price} · observed {item.observed_price ? `$${item.observed_price}` : "—"}</p></td><td className="px-2 py-2"><Status value={item.verification_status} /><p className="mt-1 text-[11px] text-slate-500">{item.shopify_store}</p></td><td className="px-2 py-2"><button disabled={!item.sku || busy === `return:${item.id}`} onClick={event => { event.stopPropagation(); void verifyReturn(item); }} className="rounded-md border border-emerald-200 px-3 py-2 text-[11px] font-semibold text-emerald-700 disabled:opacity-40 dark:border-emerald-800 dark:text-emerald-300"><ShieldCheck className="mr-1 inline h-3.5 w-3.5" />Verify Shopify</button></td></tr>)}</tbody>
        </table></ColorableTable>
        {!returnItems.length && <div className="grid h-40 place-items-center text-xs text-slate-400">No returned sale items have been recorded.</div>}
      </div>
    </> : <>
      <section className="mt-4 rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-dark-border dark:bg-dark-bg2" aria-label="Vendor Coverage pipeline progress">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h3 className="text-sm font-bold">Pipeline progress</h3><p className="mt-1 text-xs text-slate-500">Freshdesk attachment → Viktor JSON → Shopify verification → database commit.</p></div>
          {pipeline && <div className="text-right"><Status value={pipeline.status} /><p className="mt-1 text-[10px] text-slate-400">Run #{pipeline.id} · {pipeline.vendor_name || "All managed vendors"}</p></div>}
        </div>
        <PipelineProgressBody pipeline={pipeline} retryingStage={retryingStage} onRetry={stageId => void retryPipelineStage(stageId)} />
      </section>
      <div className="mt-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><h3 className="text-sm font-bold">Integration health</h3><p className="mt-1 text-xs text-slate-500">Sheet1 defines managed vendors. The backend downloads the latest verified Freshdesk attachment, Viktor normalizes it to JSON, and Shopify verifies it before database commit.</p><div className="mt-3 divide-y divide-slate-100 dark:divide-dark-border">{Object.entries(overview?.sources || {}).map(([name, source]) => <div key={name} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><strong className="text-xs capitalize">{words(name)}</strong><p className="mt-1 text-[11px] text-slate-500">{source.last_synced_at ? `Last synced ${formatDate(source.last_synced_at)}` : "No sync timestamp reported"}{source.vendors !== undefined ? ` · ${source.vendors} vendors` : ""}{source.tickets !== undefined ? ` · ${source.tickets} tickets` : ""}{source.attachments !== undefined ? ` · ${source.attachments} attachments` : ""}{source.stores !== undefined ? ` · ${source.stores} stores` : ""}{source.files !== undefined ? ` · ${source.files} files` : ""}{source.failed !== undefined ? ` · ${source.failed} failed` : ""}</p>{(source.error || source.reason) && <p className="mt-1 text-[11px] text-rose-600">{words(source.error || source.reason || "")}</p>}</div><Status value={source.status} /></div>)}</div></div>
      <div className="mt-3 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-3 text-xs text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/30 dark:text-indigo-300"><strong>Evidence chain:</strong> Sheet1 vendor → Freshdesk lookup and download → Viktor JSON → live Shopify verification → database commit → Viktor / Listing Queue execution → final Shopify read-back.</div>
    </>}

    <footer className="mt-4 flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-3 text-[11px] text-slate-500 dark:border-dark-border"><span>Generated {formatDate(overview?.generated_at)}</span><span>Completing a task does not mark a Shopify change verified.</span></footer>
    </div>
    </div>}

    {detail && <section role="dialog" aria-modal="true" aria-label={`${detail.vendor} vendor workspace`} className="absolute inset-2 z-20 flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50 shadow-2xl dark:border-dark-border dark:bg-dark-bg sm:inset-4">
      <PopupHeader crumbs="Vendor coverage" title={<h2 className="tm-ttl">{detail.vendor}</h2>} subtitle={<>{detail.vendor === UNASSIGNED_VENDOR ? "Not matched to a Sheet1 vendor" : "Sheet1 managed vendor"} · {detail.files.length} stored files · {detail.batches.length} work batches · {detail.tasks.length} linked tasks</>} review={{ kind: "vendor_workspace", label: "Vendor workspace" }} status={<Status value={currentVendor?.status || "unknown"} />} actions={<button aria-label="Close vendor workspace" onClick={() => setDetail(null)} className="rounded-md border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 dark:border-dark-border dark:hover:bg-dark-bg3"><X className="h-4 w-4" /></button>} />
      <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2 dark:border-dark-border dark:bg-dark-bg2">{detailTabs.map(([key, label]) => <button key={key} onClick={() => setSection(key)} className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-[11px] font-semibold ${section === key ? "bg-indigo-600 text-white" : "text-slate-500 hover:bg-slate-50 dark:hover:bg-dark-bg3"}`}>{label}</button>)}</nav>
      <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4">
        {error && <div role="alert" className="mb-3 flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300"><AlertTriangle className="h-4 w-4 shrink-0" />{error}</div>}
        {section === "overview" && <div className="grid gap-3 lg:grid-cols-[1.3fr_1fr]">
          <section className="rounded-lg border border-slate-200 bg-white p-3 dark:border-dark-border dark:bg-dark-bg2 lg:col-span-2" aria-label={`${detail.vendor} pipeline progress`}>
            <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="text-sm font-bold">Pipeline progress</h3><p className="mt-0.5 text-[11px] text-slate-500">Freshdesk attachment → Viktor JSON → Shopify verification and database commit.</p></div><div className="flex items-center gap-2"><Status value={detailPipeline?.status || "not_started"} />{pipelineIsActive(detailPipeline) && <button type="button" disabled={stoppingRunId === detailPipeline?.id || detailPipeline?.status === "cancelling"} onClick={() => void stopPipeline(detailPipeline)} className="rounded-md border border-rose-300 px-3 py-1.5 text-[11px] font-semibold text-rose-600 disabled:opacity-50 dark:border-rose-800 dark:text-rose-300"><Square className="mr-1 inline h-3 w-3 fill-current" />{stoppingRunId === detailPipeline?.id || detailPipeline?.status === "cancelling" ? "Stopping..." : "Stop"}</button>}<button type="button" disabled={syncing || !currentVendor?.has_sender_email || detail.vendor === UNASSIGNED_VENDOR} title={!currentVendor?.has_sender_email ? "Add a verified sender email before running this vendor" : "Run this vendor pipeline"} onClick={() => void startPipeline(detail.vendor)} className="rounded-md border border-indigo-200 px-3 py-1.5 text-[11px] font-semibold text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-indigo-800 dark:text-indigo-300"><Play className="mr-1 inline h-3.5 w-3.5" />Run vendor pipeline</button></div></div>
            <PipelineProgressBody compact pipeline={detailPipeline} retryingStage={retryingStage} onRetry={stageId => void retryPipelineStage(stageId, detailPipeline)} />
          </section>
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2">
              <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold">Vendor status</h3><Status value={currentVendor?.comparison_status || "not_started"} /></div>
              <div className="mt-3 divide-y divide-slate-100 text-xs dark:divide-dark-border">
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Latest file received</span><strong className="text-right">{detail.files[0] ? formatDate(detail.files[0].received_at) : "No Freshdesk attachment"}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Shopify checked</span><strong>{baselineDetailChanges} / {totalDetailChanges}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Matched</span><strong className="text-emerald-600">{baselineDetailMatches}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Gaps / missing</span><strong className="text-amber-600">{baselineDetailMismatches} / {baselineDetailMissing}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Blocked / errors / pending</span><strong>{baselineDetailBlocked} / {baselineDetailErrors} / {baselineDetailPending}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Final Shopify proof</span><strong>{verifiedDetailChanges} / {totalDetailChanges}</strong></div>
              </div>
              {currentVendor?.comparison_status === "no_gaps" && <div className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300"><ShieldCheck className="mr-1 inline h-4 w-4" />No gaps found — {baselineDetailChanges}/{totalDetailChanges} expected rows match Shopify.</div>}
              {currentVendor?.comparison_status !== "no_gaps" && totalDetailChanges > 0 && <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"><AlertTriangle className="mr-1 inline h-4 w-4" />Comparison {words(currentVendor?.comparison_status || "incomplete")}: {baselineDetailChanges}/{totalDetailChanges} checked, {baselineDetailMismatches} gaps, {baselineDetailMissing} missing.</div>}
              <div className="mt-3 rounded-md bg-slate-50 p-3 text-xs dark:bg-dark-bg3"><strong>Next action</strong><p className="mt-1 text-slate-600 dark:text-dark-text3">{currentVendor ? vendorAction(currentVendor) : "Review the connected source records."}</p><p className="mt-1 text-[11px] text-slate-500">Owner: {currentVendor?.owner_name || "Unassigned"}</p></div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><h3 className="text-sm font-bold">Outstanding work</h3><div className="mt-2 divide-y divide-slate-100 dark:divide-dark-border">{openDetailBatches.map(batch => <button key={batch.id} onClick={() => setSection("work")} className="flex w-full items-center justify-between gap-3 py-3 text-left"><span className="text-xs"><strong>{words(batch.work_type)}</strong><span className="mt-1 block text-[11px] text-slate-500">{batch.owner_name || "Unassigned"} · {batch.due_date || "No due date"}</span></span><Status value={batch.status} /></button>)}{!openDetailBatches.length && <p className="py-4 text-xs text-slate-500">No received-file work is outstanding.</p>}</div></div>
          </div>
          <div className="space-y-3">
            {detail.vendor === UNASSIGNED_VENDOR ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"><h3 className="text-sm font-bold">Assign these attachments</h3><p className="mt-2">Review the sender, subject, and filename under Files and work. Then open the intended Sheet1 vendor, choose Checks and tools, and add that sender email, domain, or alias. Saving the rule remaps matching unassigned attachments.</p></div> : <>
            <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2">
              <h3 className="text-sm font-bold">Sheet1 vendor reference</h3>
              <div className="mt-3 divide-y divide-slate-100 text-xs dark:divide-dark-border">
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Active products</span><strong>{trackerReference?.active_products ?? "—"}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Available inventory</span><strong>{trackerReference?.available_inventory ?? trackerReference?.total_available_inventory ?? "—"}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Last new listing</span><strong className="text-right">{formatDate(trackerReference?.last_new_listing_added || trackerReference?.last_new_listing_created)}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Last inventory update</span><strong className="text-right">{formatDate(trackerReference?.last_inventory_update)}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Inventory movement</span><strong>{trackerReference?.inventory_change ?? "—"}</strong></div>
                <div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Last listing update</span><strong className="text-right">{formatDate(trackerReference?.last_listing_updated)}</strong></div>
              </div>
              <p className="mt-3 rounded-md bg-slate-50 p-3 text-xs text-slate-600 dark:bg-dark-bg3 dark:text-dark-text3">{trackerReference?.tracker_notes || trackerReference?.notes || "No tracker notes."}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><h3 className="text-sm font-bold">Source matching & rules</h3><div className="mt-3 space-y-2 text-xs"><p><span className="text-slate-500">Inventory:</span> {words(detail.settings.inventory_mode)}</p><p><span className="text-slate-500">Shopify store:</span> {detail.settings.shopify_store || "Not configured"}</p><p><span className="text-slate-500">Aliases:</span> {detail.settings.aliases.join(", ") || "None configured"}</p><p><span className="text-slate-500">Sender emails:</span> {detail.settings.sender_emails.join(", ") || "None configured"}</p></div><button onClick={() => setSection("checks")} className="mt-3 rounded-md border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-600 dark:border-dark-border dark:text-dark-text3">Open checks and tools</button></div>
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/30 dark:text-indigo-300"><ShieldCheck className="mr-1 inline h-4 w-4" />Sheet1 reference, Freshdesk receipt, Viktor completion, and Shopify proof remain separate.</div>
            </>}
          </div>
        </div>}
        {section === "work" && <div className="space-y-5">
          <section>
            <h3 className="mb-2 text-xs font-bold">Freshdesk attachments</h3>
            <div className="space-y-2">{detail.files.map(file => <div key={file.id} className="rounded-lg border border-slate-200 bg-white p-3 dark:border-dark-border dark:bg-dark-bg2">
              <div className="flex items-start justify-between gap-3"><div className="min-w-0">{file.download_url ? <button type="button" title={`Open ${file.original_name}`} onClick={() => void vendorCoverageApi.openFile(file.id).catch(reason => setError(reason instanceof Error ? reason.message : "Attachment could not be opened"))} className="block max-w-full truncate text-left text-xs font-bold text-indigo-600 hover:underline dark:text-indigo-300">{file.original_name}</button> : <strong className="block truncate text-xs text-slate-800 dark:text-dark-text2">{file.original_name}</strong>}<p className="mt-1 text-[10px] text-slate-500">Ticket #{file.ticket_id || "—"} · revision {file.revision} · {formatDate(file.received_at)}</p><p className="mt-1 text-[10px] text-slate-400">{file.sender_email || "Unknown sender"}{file.subject ? ` · ${file.subject}` : ""}</p></div>{file.download_url && <button aria-label={`Download ${file.original_name}`} onClick={() => void vendorCoverageApi.downloadFile(file.id, file.original_name).catch(reason => setError(reason instanceof Error ? reason.message : "Download failed"))} className="rounded-md border border-slate-200 p-2 text-slate-500 dark:border-dark-border"><Download className="h-3.5 w-3.5" /></button>}</div>
              <div className="mt-2 flex flex-wrap gap-2"><Status value={file.parse_status} /><Status value={file.classification} /><Status value={file.parser_method || "viktor"} />{typeof file.parser_metadata?.mapping?.confidence === "number" && <span className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-700">{Math.round(file.parser_metadata.mapping.confidence * 100)}% parser confidence</span>}</div>
              {file.parser_metadata?.mapping?.warnings?.map(warning => <p key={warning} className="mt-2 text-[11px] text-amber-600">{warning}</p>)}
              {!!file.conversation?.messages.length && <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-dark-border dark:bg-dark-bg3">
                <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-xs text-slate-800 dark:text-dark-text2">Freshdesk conversation</strong><span className="text-[10px] text-slate-500">{file.conversation.messages.length} public message{file.conversation.messages.length === 1 ? "" : "s"}</span></div>
                <div className="mt-2 divide-y divide-slate-200 dark:divide-dark-border">{file.conversation.messages.map((message, index) => <article key={`${message.id || "message"}-${index}`} className="py-2 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500"><span><strong className="capitalize text-slate-700 dark:text-dark-text2">{message.direction === "incoming" ? "Vendor message" : "Freshdesk reply"}</strong>{message.sender ? ` · ${message.sender}` : ""}</span><span>{formatDate(message.created_at)}</span></div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-slate-700 dark:text-dark-text2">{message.body_text}</p>
                </article>)}</div>
              </div>}
              {file.parse_error && <><p className="mt-2 text-[11px] text-rose-600">{file.parse_error}</p><div className="mt-2 flex flex-wrap gap-2"><button onClick={() => void act(`file:${file.id}`, file.download_url ? () => vendorCoverageApi.retryFile(file.id) : vendorCoverageApi.sync)} className="rounded-md border border-indigo-200 px-3 py-1.5 text-[10px] font-semibold text-indigo-700">Retry with Viktor</button></div></>}
            </div>)}{!detail.files.length && <p className="rounded-lg border border-slate-200 bg-white p-6 text-center text-xs text-slate-400 dark:border-dark-border dark:bg-dark-bg2">No Freshdesk attachment has been downloaded for this vendor.</p>}</div>
          </section>
          <section><h3 className="mb-2 text-xs font-bold">Parsed work</h3><div className="space-y-3">{detail.batches.map(batch => <BatchCard key={batch.id} batch={batch} assignees={assignees} busy={busy} onAction={act} />)}{!detail.batches.length && <p className="rounded-lg border border-slate-200 bg-white p-8 text-center text-xs text-slate-400 dark:border-dark-border dark:bg-dark-bg2">No parsed work yet.</p>}</div></section>
        </div>}
        {section === "notes" && <div className="space-y-3">
          <div className="grid gap-3 lg:grid-cols-2">
            <section className="flex min-h-[320px] flex-col rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><div><h3 className="text-sm font-bold text-slate-900 dark:text-white">Internal notes</h3><p className="mt-1 text-[11px] text-slate-500">Notes are saved to this vendor's current work batch audit history.</p></div><div className="mt-3 max-h-48 flex-1 space-y-2 overflow-auto">{currentNotes.map(note => <div key={note.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs dark:border-dark-border dark:bg-dark-bg3"><p className="text-slate-700 dark:text-dark-text2">{note.message}</p><p className="mt-1 text-[10px] text-slate-400">{note.actor_name || "System"} · {formatDate(note.created_at)}</p></div>)}{!currentNotes.length && <p className="rounded-lg border border-dashed border-slate-200 p-5 text-center text-xs text-slate-400 dark:border-dark-border">No internal notes yet.</p>}</div><label className="mt-3 text-[10px] font-semibold uppercase text-slate-500">Add internal note<textarea rows={3} value={vendorNote} onChange={event => setVendorNote(event.target.value)} placeholder="Write a note for this vendor…" className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-normal normal-case text-slate-700 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text2" /></label><button disabled={!noteBatch || !vendorNote.trim() || busy === "vendor-note"} onClick={() => void addVendorNote()} className="mt-2 self-start rounded-lg bg-indigo-600 px-3 py-2 text-[11px] font-semibold text-white disabled:opacity-40"><MessageSquarePlus className="mr-1 inline h-3.5 w-3.5" />Add note</button>{!noteBatch && <p className="mt-2 text-[11px] text-amber-600">A parsed work batch is required before a note can be added.</p>}</section>
            <section className="flex min-h-[320px] flex-col rounded-xl border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><div><h3 className="text-sm font-bold text-slate-900 dark:text-white">Follow-up tasks</h3><p className="mt-1 text-[11px] text-slate-500">Tasks stay linked to this vendor's current work batch.</p></div><div className="mt-3 max-h-48 flex-1 space-y-2 overflow-auto">{detail.tasks.map(task => <div key={task.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs dark:border-dark-border dark:bg-dark-bg3"><strong className="text-slate-800 dark:text-dark-text2">{task.display_id}: {task.title}</strong><p className="mt-1 text-slate-500">{task.status} · due {task.due_date || "not set"}</p></div>)}{!detail.tasks.length && <p className="rounded-lg border border-dashed border-slate-200 p-5 text-center text-xs text-slate-400 dark:border-dark-border">No follow-up tasks yet.</p>}</div><label className="mt-3 text-[10px] font-semibold uppercase text-slate-500">New follow-up task<input value={followupTitle} onChange={event => setFollowupTitle(event.target.value)} placeholder="Task title" className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-normal normal-case text-slate-700 dark:border-dark-border dark:bg-dark-bg dark:text-dark-text2" /></label><button disabled={!noteBatch || !followupTitle.trim() || busy === "vendor-task"} onClick={() => void addFollowupTask()} className="mt-2 self-start rounded-lg bg-indigo-600 px-3 py-2 text-[11px] font-semibold text-white disabled:opacity-40"><UserRound className="mr-1 inline h-3.5 w-3.5" />Add task</button>{!noteBatch && <p className="mt-2 text-[11px] text-amber-600">A parsed work batch is required before a task can be linked.</p>}</section>
          </div>
          <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/30 dark:text-indigo-300"><ShieldCheck className="mr-1 inline h-4 w-4" />Completing a task does not mark a Shopify change verified. Final status only changes after live Shopify verification.</div>
        </div>}
        {section === "checks" && <div className="space-y-4">
          <section><h3 className="mb-2 text-xs font-bold">Shopify checks</h3><div className="space-y-3">{detail.batches.map(batch => <div key={batch.id} className="rounded-lg border border-slate-200 bg-white p-3 dark:border-dark-border dark:bg-dark-bg2"><div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-xs">Batch #{batch.id} · {words(batch.work_type)}</strong><div className="flex gap-2"><Status value={batch.comparison_status} /><Status value={batch.verification_status} /></div></div><div className="mt-3 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4"><div className="rounded bg-slate-50 p-2 dark:bg-dark-bg3"><span className="text-slate-500">Checked</span><strong className="mt-1 block">{batch.counts.baseline_checked}/{batch.counts.comparison_total}</strong></div><div className="rounded bg-emerald-50 p-2 dark:bg-emerald-950/30"><span className="text-emerald-700 dark:text-emerald-300">Matched</span><strong className="mt-1 block text-emerald-700 dark:text-emerald-300">{batch.counts.baseline_matches}</strong></div><div className="rounded bg-amber-50 p-2 dark:bg-amber-950/30"><span className="text-amber-700 dark:text-amber-300">Gaps / missing</span><strong className="mt-1 block text-amber-700 dark:text-amber-300">{batch.counts.baseline_mismatches} / {batch.counts.baseline_missing}</strong></div><div className="rounded bg-slate-50 p-2 dark:bg-dark-bg3"><span className="text-slate-500">Blocked / errors</span><strong className="mt-1 block">{batch.counts.baseline_blocked} / {batch.counts.baseline_errors}</strong></div></div>{batch.comparison_status === "no_gaps" ? <p className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 p-2 text-[11px] font-semibold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">No gaps found. Every expected row matches Shopify.</p> : <p className="mt-3 text-[11px] text-slate-500">{batch.counts.baseline_pending} checks pending · Final proof {batch.counts.verified}/{batch.counts.comparison_total} · Viktor {words(batch.viktor_status)}.</p>}<div className="mt-3 flex flex-wrap gap-2"><button onClick={() => void act(`${batch.id}:baseline`, () => vendorCoverageApi.baseline(batch.id))} className="rounded-md border border-sky-200 px-3 py-2 text-[11px] font-semibold text-sky-700"><RefreshCw className="mr-1 inline h-3.5 w-3.5" />Recheck baseline</button><button disabled={batch.approval_status !== "approved" || batch.viktor_status !== "completed"} onClick={() => void act(`${batch.id}:verify`, () => vendorCoverageApi.verify(batch.id))} className="rounded-md border border-emerald-200 px-3 py-2 text-[11px] font-semibold text-emerald-700 disabled:opacity-40"><ShieldCheck className="mr-1 inline h-3.5 w-3.5" />Verify final Shopify</button></div></div>)}{!detail.batches.length && <p className="rounded-lg border border-slate-200 bg-white p-6 text-center text-xs text-slate-400 dark:border-dark-border dark:bg-dark-bg2">No parsed batches to check.</p>}</div></section>
        </div>}
      </div>
    </section>}

    {selectedReturn && <section role="dialog" aria-modal="true" aria-label={`${selectedReturn.physical_item_id} listing workspace`} className="absolute inset-2 z-20 flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50 shadow-2xl dark:border-dark-border dark:bg-dark-bg sm:inset-4">
      <PopupHeader crumbs="Return listing workspace" title={<h2 className="tm-ttl">{selectedReturn.physical_item_id}</h2>} subtitle={<>{selectedReturn.vendor_name} · {selectedReturn.sku || "SKU not linked"} · created {formatDate(selectedReturn.created_at)}</>} review={{ kind: "return_listing", label: "Return listing" }} status={<Status value={selectedReturn.verification_status} />} actions={<button aria-label="Close listing workspace" onClick={() => setSelectedReturn(null)} className="rounded-md border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 dark:border-dark-border dark:hover:bg-dark-bg3"><X className="h-4 w-4" /></button>} />
      <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2 dark:border-dark-border dark:bg-dark-bg2">{returnTabs.map(([key, label]) => <button key={key} onClick={() => setReturnSection(key)} className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-[11px] font-semibold ${returnSection === key ? "bg-indigo-600 text-white" : "text-slate-500 hover:bg-slate-50 dark:hover:bg-dark-bg3"}`}>{label}</button>)}</nav>
      <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4">
        {returnSection === "overview" && <div className="grid gap-3 lg:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><h3 className="text-sm font-bold">Listing status</h3><div className="mt-3 divide-y divide-slate-100 text-xs dark:divide-dark-border"><div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Vendor</span><strong>{selectedReturn.vendor_name}</strong></div><div className="flex justify-between gap-3 py-2"><span className="text-slate-500">SKU</span><strong>{selectedReturn.sku || "Not linked"}</strong></div><div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Inspection</span><Status value={selectedReturn.inspection_status} /></div><div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Shopify verification</span><Status value={selectedReturn.verification_status} /></div></div></div>
          <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><h3 className="text-sm font-bold">Pricing evidence</h3><div className="mt-3 divide-y divide-slate-100 text-xs dark:divide-dark-border"><div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Cost</span><strong>${selectedReturn.cost}</strong></div><div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Expected sale price</span><strong>${selectedReturn.expected_price}</strong></div><div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Observed Shopify price</span><strong>{selectedReturn.observed_price ? `$${selectedReturn.observed_price}` : "Not checked"}</strong></div><div className="flex justify-between gap-3 py-2"><span className="text-slate-500">Store</span><strong>{selectedReturn.shopify_store}</strong></div></div></div>
        </div>}
        {returnSection === "content" && <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><h3 className="text-sm font-bold">Return listing content</h3><div className="mt-3 grid gap-3 text-xs sm:grid-cols-2"><div><span className="text-slate-500">Physical item ID</span><strong className="mt-1 block">{selectedReturn.physical_item_id}</strong></div><div><span className="text-slate-500">Vendor</span><strong className="mt-1 block">{selectedReturn.vendor_name}</strong></div><div><span className="text-slate-500">SKU</span><strong className="mt-1 block">{selectedReturn.sku || "Not linked"}</strong></div><div><span className="text-slate-500">Inspection status</span><div className="mt-1"><Status value={selectedReturn.inspection_status} /></div></div><div><span className="text-slate-500">Cost</span><strong className="mt-1 block">${selectedReturn.cost}</strong></div><div><span className="text-slate-500">Expected sale price</span><strong className="mt-1 block">${selectedReturn.expected_price}</strong></div></div></div>}
        {returnSection === "verification" && <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-sm font-bold">Live Shopify verification</h3><p className="mt-1 text-xs text-slate-500">Compares the expected sale price with the current Shopify price for the linked SKU.</p></div><Status value={selectedReturn.verification_status} /></div><div className="mt-3 grid gap-3 text-xs sm:grid-cols-3"><div><span className="text-slate-500">Store</span><strong className="mt-1 block">{selectedReturn.shopify_store}</strong></div><div><span className="text-slate-500">Expected</span><strong className="mt-1 block">${selectedReturn.expected_price}</strong></div><div><span className="text-slate-500">Observed</span><strong className="mt-1 block">{selectedReturn.observed_price ? `$${selectedReturn.observed_price}` : "Not checked"}</strong></div></div><button disabled={!selectedReturn.sku || busy === `return:${selectedReturn.id}`} onClick={() => void verifyReturn(selectedReturn)} className="mt-4 rounded-md border border-emerald-200 px-3 py-2 text-[11px] font-semibold text-emerald-700 disabled:opacity-40 dark:border-emerald-800 dark:text-emerald-300"><ShieldCheck className="mr-1 inline h-3.5 w-3.5" />Verify Shopify price</button>{!selectedReturn.sku && <p className="mt-2 text-[11px] text-amber-600">A Shopify SKU is required before live verification.</p>}</div>}
        {returnSection === "notes" && <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-dark-border dark:bg-dark-bg2"><MessageSquarePlus className="mx-auto mb-2 h-5 w-5 text-slate-400" />No notes or tasks are linked to this returned item.</div>}
        {returnSection === "checks" && <div className="space-y-3"><div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-dark-border dark:bg-dark-bg2"><h3 className="text-sm font-bold">Available checks and tools</h3><p className="mt-1 text-xs text-slate-500">Live Shopify price verification is available when this item has a SKU.</p><button disabled={!selectedReturn.sku || busy === `return:${selectedReturn.id}`} onClick={() => void verifyReturn(selectedReturn)} className="mt-3 rounded-md border border-emerald-200 px-3 py-2 text-[11px] font-semibold text-emerald-700 disabled:opacity-40 dark:border-emerald-800 dark:text-emerald-300"><ShieldCheck className="mr-1 inline h-3.5 w-3.5" />Verify Shopify price</button></div><div className="rounded-lg border border-slate-200 bg-white p-4 text-xs dark:border-dark-border dark:bg-dark-bg2"><span className="text-slate-500">Current inspection status</span><div className="mt-2"><Status value={selectedReturn.inspection_status} /></div></div></div>}
      </div>
    </section>}
  </div>;
}
