import ColorableTable from "../table/ColorableTable";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, ChevronRight, Clock3, ExternalLink, RefreshCw, Search, X } from "lucide-react";
import { PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL, ProductTablePagination } from "../ProductTableChrome";
import PageSkeleton from "../ui/PageSkeleton";
import { SkTable } from "../ui/SkeletonPrimitives";
import { TableLoadingBoundary } from "../ui/TableLoadingBoundary";
import { api } from "../../lib/api";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { friendlySyncError, syncLogStoreMessages } from "./syncLogMessage";
import { SYNC_TOOLTIP_WIDTH, syncTooltipPosition } from "./syncTooltipPosition";

type SyncField = "stock" | "retail" | "wholesale" | "google_label" | "tags";
type SyncIssueType = "all" | SyncField;
type StoreFilter = "all" | "wdo" | "kos" | "im" | "tdo";
type SyncStatusFilter = "all" | Exclude<StoreResult["status"], "synced">;
type StoreResult = {
  store: string;
  status: "synced" | "failed" | "missing" | "pending";
  fields?: string[];
  message?: string;
};
type SyncHistoryItem = {
  id: number;
  style_number: string;
  status: string;
  payload?: {
    store?: string;
    pushed_by?: string;
    sync_fields?: Partial<Record<SyncField, string | number | string[]>>;
    store_results?: StoreResult[];
  };
  actor_user_id?: number | null;
  pushed_by?: string | null;
  result_message?: string | null;
  admin_link?: string | null;
  created_at?: string | null;
  processed_at?: string | null;
  image_url?: string | null;
};
type SyncHistoryResponse = { history: SyncHistoryItem[]; summary?: { total?: number } };

/* Soft tinted pills (light surface, saturated text) instead of solid fills. */
const FIELD_COLUMNS: Array<{ key: SyncField; label: string; tone: string; dot: string }> = [
  { key: "retail", label: "Retail", tone: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300", dot: "bg-emerald-500" },
  { key: "wholesale", label: "Wholesale", tone: "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300", dot: "bg-sky-500" },
  { key: "google_label", label: "Google Label", tone: "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300", dot: "bg-violet-500" },
  { key: "tags", label: "Tags", tone: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300", dot: "bg-amber-500" },
];
/** One store's outcome: chip colours, progress-segment colour and icon. */
const STORE_TONE: Record<StoreResult["status"], { chip: string; bar: string; label: string }> = {
  synced: { chip: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300", bar: "bg-emerald-400", label: "Synced" },
  failed: { chip: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300", bar: "bg-rose-400", label: "Failed" },
  missing: { chip: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300", bar: "bg-amber-400", label: "Not connected" },
  pending: { chip: "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300", bar: "bg-sky-300", label: "Pending" },
};
/** Spatial lift shared by chips and cards: hairline top highlight + soft drop. */
const LIFT = "shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(15,23,42,0.06)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]";
const PAGE_SIZE = 50;
const SYNC_LOG_FIELDS = "retail,wholesale,google_label,tags";
const SKELETON_COLUMNS = [
  { key: "image", label: "Image", kind: "image" as const, width: 64 },
  { key: "style", label: "Style #", kind: "link" as const, width: 128 },
  { key: "type", label: "Issue Type", kind: "pill" as const, width: 144 },
  { key: "wdo", label: "WDO Status", kind: "text" as const, width: 160 },
  { key: "kos", label: "KOS Status", kind: "text" as const, width: 160 },
  { key: "im", label: "IM Status", kind: "text" as const, width: 160 },
  { key: "tdo", label: "TDO Status", kind: "text" as const, width: 160 },
  { key: "changed_by", label: "Changed By", kind: "text" as const, width: 128 },
  { key: "last_sync", label: "Last Synced", kind: "text" as const, width: 144 },
];

const STORE_COLUMNS: Array<{ key: Exclude<StoreFilter, "all">; label: string }> = [
  { key: "wdo", label: "WDO" },
  { key: "kos", label: "KOS" },
  { key: "im", label: "IM" },
  { key: "tdo", label: "TDO" },
];

function today(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function syncTime(value?: string | null) {
  if (!value) return "—";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function syncDateParts(value?: string | null): { date: string; time: string } {
  if (!value) return { date: "—", time: "" };
  const parsed = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  if (Number.isNaN(parsed.getTime())) return { date: value, time: "" };
  return {
    date: parsed.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }),
    time: parsed.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
  };
}

function storeName(store: string): string {
  return ({ tdo: "TDO", wdo: "WDO", kos: "KOS", im: "IM", faire: "Faire", faire_im: "Faire IM" } as Record<string, string>)[store.toLowerCase()] || store.toUpperCase();
}

function fieldValue(field: SyncField, value: string | number | string[]): string {
  if (Array.isArray(value)) return value.join(", ") || "Empty";
  if (field === "retail" || field === "wholesale") {
    const amount = Number(String(value).replace(/[$,]/g, ""));
    return Number.isFinite(amount) ? `$${amount.toFixed(2)}` : String(value);
  }
  if (field === "google_label" && String(value).startsWith("__cleared_google_label__:")) {
    return `${String(value).slice("__cleared_google_label__:".length)} cleared`;
  }
  if (field === "google_label" && String(value) === "") return "Cleared";
  return String(value);
}

function TagChips({ value }: { value: string | number | string[] }) {
  const [expanded, setExpanded] = useState(false);
  const tags = (Array.isArray(value) ? value : String(value).split(",")).map(tag => tag.trim()).filter(Boolean);
  const visible = expanded ? tags : tags.slice(0, 3);
  return (
    <div className="flex w-full flex-wrap items-center justify-center gap-1.5 text-center">
      {visible.map((tag, index) => (
        <span key={`${tag}-${index}`} title={tag} className={`max-w-full truncate rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-slate-700 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text ${LIFT}`}>{tag}</span>
      ))}
      {!tags.length && <span className="text-xs text-dark-text2">No added tags</span>}
      {tags.length > 3 && <button type="button" onClick={() => setExpanded(current => !current)} className="cursor-pointer rounded-full px-2 py-0.5 text-[11.5px] font-semibold text-indigo-600 transition-colors duration-150 hover:bg-indigo-50 focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-300 dark:hover:bg-indigo-500/10" aria-expanded={expanded}>{expanded ? "Show less" : `+${tags.length - 3} more`}</button>}
    </div>
  );
}

function SyncValue({ field, value, results, timestamp }: {
  field: SyncField;
  value: string | number | string[] | undefined;
  results: StoreResult[];
  timestamp?: string | null;
}) {
  const [tooltip, setTooltip] = useState<{ left: number; top: number; above: boolean; arrow: number } | null>(null);
  if (value === undefined || value === null) return <span className="text-dark-text3">—</span>;

  const fieldResults = results.filter(result => !result.fields?.length || result.fields.includes(field));
  const synced = fieldResults.filter(result => result.status === "synced");
  const issues = fieldResults.filter(result => result.status !== "synced");
  const firstIssue = issues[0];
  const time = syncTime(timestamp);
  const syncedStores = synced.map(result => storeName(result.store)).join(", ");
  const issueStores = issues.map(result => storeName(result.store)).join(", ");
  const issueMessage = issues.find(result => result.message)?.message;
  const storeMessages = syncLogStoreMessages({ [field]: value }, fieldResults);
  const tooltipTitle = !firstIssue
    ? "Stores synced successfully"
    : firstIssue.status === "missing"
      ? "Product is missing from stores"
      : firstIssue.status === "failed"
        ? "Store sync failed"
        : "Store sync is pending";
  const tooltipDescription = firstIssue
    ? `${issueStores} ${firstIssue.status === "missing" ? `${issues.length === 1 ? "does" : "do"} not have this product` : firstIssue.status === "failed" ? "could not sync this change" : `${issues.length === 1 ? "is" : "are"} waiting to sync`}.${issueMessage ? ` ${friendlySyncError(issueMessage).replace(/\.$/, "")}.` : ""}${syncedStores ? ` ${syncedStores} synced successfully.` : ""}`
    : `${syncedStores} synced successfully.`;
  const showTooltip = (element: HTMLDivElement) => {
    if (fieldResults.length === 0) return;
    const rect = element.getBoundingClientRect();
    setTooltip(syncTooltipPosition(rect, fieldResults.length, {
      width: window.innerWidth,
      height: window.innerHeight,
    }));
  };

  return (
    <div className="relative flex w-full min-w-0 flex-col items-center gap-2">
      {field === "tags" ? <TagChips value={value} /> : <div className="max-w-full break-words text-center text-[13.5px] font-semibold tracking-tight text-slate-800 dark:text-dark-text" title={fieldValue(field, value)}>
        {fieldValue(field, value)}
      </div>}
      <div className="flex cursor-help flex-wrap items-center justify-center gap-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
        tabIndex={fieldResults.length ? 0 : undefined}
        onMouseEnter={event => showTooltip(event.currentTarget)}
        onMouseLeave={() => setTooltip(null)}
        onFocus={event => showTooltip(event.currentTarget)}
        onBlur={() => setTooltip(null)}
        aria-label={`${fieldValue(field, value)}. ${tooltipDescription}`}>
        {fieldResults.map(result => {
          const tone = STORE_TONE[result.status] || STORE_TONE.pending;
          return (
            <span key={result.store} title={`${storeName(result.store)}: ${tone.label}`}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold tracking-wide ${tone.chip} ${LIFT}`}>
              {result.status === "synced" ? <CheckCircle2 size={11} /> : result.status === "pending" ? <Clock3 size={11} /> : <AlertTriangle size={11} />}
              {storeName(result.store)}
            </span>
          );
        })}
      </div>

      {tooltip && typeof document !== "undefined" && createPortal(
        <div role="tooltip" style={{ left: tooltip.left, top: tooltip.top, width: SYNC_TOOLTIP_WIDTH }}
          className="pointer-events-none fixed z-[12000] rounded-md border border-slate-200/90 bg-white/95 shadow-[0_12px_32px_-8px_rgba(15,23,42,0.18),0_2px_6px_rgba(15,23,42,0.06)] ring-1 ring-black/[0.02] backdrop-blur-md dark:border-dark-border dark:bg-dark-bg2">
          <span style={{ left: tooltip.arrow - 6 }} className={`absolute h-3 w-3 rotate-45 bg-white dark:bg-dark-bg2 ${tooltip.above ? "-bottom-1.5 border-b border-r border-slate-200/90 dark:border-dark-border" : "-top-1.5 border-l border-t border-slate-200/90 dark:border-dark-border"}`} />
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-3.5 py-2.5 dark:border-dark-border">
            <span className="flex min-w-0 items-center gap-2">
              <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full ${firstIssue ? "bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300" : "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300"}`}>
                {firstIssue ? <AlertTriangle size={13} /> : <CheckCircle2 size={13} />}
              </span>
              <span className="truncate text-[12.5px] font-semibold text-slate-800 dark:text-dark-text">{tooltipTitle}</span>
            </span>
            <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold tabular-nums ${firstIssue ? STORE_TONE.failed.chip : STORE_TONE.synced.chip}`}>{synced.length}/{fieldResults.length} synced</span>
          </div>
          <ul className="space-y-0.5 p-1.5">
            {fieldResults.map((result, index) => {
              const tone = STORE_TONE[result.status] || STORE_TONE.pending;
              const text = (storeMessages[index]?.text || "").replace(/^[^:]+:\s*/, "");
              return (
                <li key={`${result.store}-${index}`} className={`flex items-start gap-2.5 rounded-md px-2 py-1.5 ${result.status === "synced" ? "" : "bg-rose-50/60 dark:bg-rose-500/5"}`}>
                  <span className="mt-0.5 w-10 shrink-0 rounded border border-slate-200 bg-slate-50 py-px text-center font-mono text-[10px] font-bold text-slate-700 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text">{storeName(result.store)}</span>
                  <span className="min-w-0 flex-1">
                    <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${result.status === "synced" ? "text-emerald-700 dark:text-emerald-300" : result.status === "pending" ? "text-sky-700 dark:text-sky-300" : "text-rose-700 dark:text-rose-300"}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${tone.bar}`} />{tone.label}
                    </span>
                    {text && <span className="mt-0.5 block line-clamp-2 break-words text-[11px] leading-snug text-slate-500 dark:text-dark-text2">{text}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2 text-[10.5px] dark:border-dark-border">
            <span className="inline-flex items-center gap-1 text-slate-500 dark:text-dark-text2"><Clock3 size={11} />{time}</span>
            {firstIssue && <span className="font-semibold text-indigo-600 dark:text-indigo-300">Fix the affected store, then re-sync</span>}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Per-store breakdown in a floating card, so opening it never stretches the table row. */
function StoreDetails({ styleNumber, results, messages, synced }: {
  styleNumber: string;
  results: StoreResult[];
  messages: ReturnType<typeof syncLogStoreMessages>;
  synced: number;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={anchor} type="button" onClick={() => setOpen(value => !value)} aria-haspopup="dialog" aria-expanded={open}
      className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-full border border-indigo-200 bg-white/80 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-600 transition-colors duration-150 hover:bg-indigo-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-indigo-500/30 dark:bg-transparent dark:text-indigo-300 dark:hover:bg-indigo-500/10">
      Store details <ChevronRight size={12} className={`transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
    </button>
    {open && <AnchoredPopover anchorRef={anchor} width={360} onClose={() => setOpen(false)}
      className="rounded-md border border-slate-200 bg-white/95 shadow-2xl shadow-slate-900/10 ring-1 ring-black/[0.02] backdrop-blur-md dark:border-dark-border dark:bg-dark-bg2">
      <div role="dialog" aria-label={`Store results for style ${styleNumber}`}>
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-dark-border">
          <div>
            <p className="text-[13px] font-semibold text-slate-800 dark:text-dark-text">Store results</p>
            <p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-dark-text2">Style {styleNumber}</p>
          </div>
          <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tabular-nums ${synced === results.length ? STORE_TONE.synced.chip : STORE_TONE.failed.chip}`}>{synced}/{results.length} synced</span>
        </div>
        <ul className="divide-y divide-slate-100 p-1.5 dark:divide-dark-border">
          {results.map((result, index) => {
            const tone = STORE_TONE[result.status] || STORE_TONE.pending;
            const text = (messages[index]?.text || "").replace(/^[^:]+:\s*/, "");
            return (
              <li key={`${result.store}-${index}`} className="flex items-start gap-3 rounded-md px-2.5 py-2.5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-dark-bg3">
                <span className="mt-0.5 w-11 shrink-0 rounded-md border border-slate-200 bg-slate-50 py-0.5 text-center font-mono text-[10.5px] font-bold text-slate-700 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text">{storeName(result.store)}</span>
                <div className="min-w-0 flex-1">
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${tone.chip}`}>
                    {result.status === "synced" ? <CheckCircle2 size={11} /> : result.status === "pending" ? <Clock3 size={11} /> : <AlertTriangle size={11} />}{tone.label}
                  </span>
                  {text && <p className="mt-1 break-words text-[12px] leading-snug text-slate-600 dark:text-dark-text2">{text}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </AnchoredPopover>}
  </>;
}

/** A compact, fixed-height status card keeps all store columns comparable. */
function StoreStatusCell({ store, result, detailMessage }: { store: string; result?: StoreResult; detailMessage?: string }) {
  const status = result?.status || "missing";
  const tone = STORE_TONE[status];
  const message = result?.message ? friendlySyncError(result.message) : detailMessage?.replace(/^[^:]+:\s*/, "")
    || (status === "synced" ? "Updated successfully" : status === "missing" ? "Missing from store" : status === "failed" ? "Update could not be completed" : "Waiting to sync");
  const card = status === "synced"
    ? "border-emerald-100 bg-emerald-50/70 dark:border-emerald-500/20 dark:bg-emerald-500/10"
    : status === "pending"
      ? "border-sky-100 bg-sky-50/70 dark:border-sky-500/20 dark:bg-sky-500/10"
      : status === "missing"
        ? "border-rose-100 bg-rose-50/70 dark:border-rose-500/20 dark:bg-rose-500/10"
        : "border-amber-100 bg-amber-50/70 dark:border-amber-500/20 dark:bg-amber-500/10";

  return (
    <div className={`mx-auto flex min-h-[58px] min-w-0 w-full max-w-[148px] flex-col items-center justify-center overflow-hidden rounded-lg border px-2 py-2 text-center ${card}`}>
      <span className={`inline-flex items-center gap-1 text-[11px] font-bold ${tone.chip.split(" ").find(token => token.startsWith("text-")) || "text-slate-600"}`}>
        {status === "synced" ? <CheckCircle2 size={13} /> : status === "pending" ? <Clock3 size={13} /> : <AlertTriangle size={13} />}
        {tone.label}
      </span>
      <span className="mt-1 block w-full min-w-0 overflow-hidden break-words text-[10.5px] leading-snug text-slate-500 dark:text-dark-text2 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]">{message}</span>
    </div>
  );
}

function SyncMessage({ item, fields, results }: {
  item: SyncHistoryItem;
  fields: Partial<Record<SyncField, string | number | string[]>>;
  results: StoreResult[];
}) {
  const messages = syncLogStoreMessages(fields, results, item.result_message);
  const synced = results.filter(result => result.status === "synced").length;
  const hasFailure = item.status.toLowerCase() === "failed" || results.some(result => result.status === "failed" || result.status === "missing");
  const isPending = !hasFailure && (item.status.toLowerCase() === "pending" || results.some(result => result.status === "pending"));
  const summary = item.result_message?.trim() ? friendlySyncError(item.result_message) : (results.length ? `${synced} of ${results.length} stores synced` : hasFailure ? "Sync failed" : "Sync completed");

  const tone = hasFailure
    ? { card: "border-rose-200/80 bg-gradient-to-b from-rose-50/90 to-white dark:border-rose-500/25 dark:from-rose-500/10 dark:to-transparent", icon: "bg-rose-100 text-rose-600 dark:bg-rose-500/20 dark:text-rose-300", text: "text-rose-700 dark:text-rose-300" }
    : isPending
      ? { card: "border-sky-200/80 bg-gradient-to-b from-sky-50/90 to-white dark:border-sky-500/25 dark:from-sky-500/10 dark:to-transparent", icon: "bg-sky-100 text-sky-600 dark:bg-sky-500/20 dark:text-sky-300", text: "text-sky-700 dark:text-sky-300" }
      : { card: "border-emerald-200/80 bg-gradient-to-b from-emerald-50/90 to-white dark:border-emerald-500/25 dark:from-emerald-500/10 dark:to-transparent", icon: "bg-emerald-100 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300", text: "text-emerald-700 dark:text-emerald-300" };
  const problem = messages.find(message => message.status === "failed" || message.status === "missing");
  const problemTone = problem?.status === "failed"
    ? "border-rose-200 bg-rose-100/80 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300"
    : "border-amber-200 bg-amber-100/80 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300";

  return (
    <div className={`mx-auto w-full max-w-[300px] rounded-md border px-3 py-2.5 text-left transition-shadow duration-200 hover:shadow-md ${tone.card} ${LIFT}`}>
      <div className="flex items-start gap-2.5">
        <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full ${tone.icon}`}>
          {hasFailure ? <AlertTriangle size={14} /> : isPending ? <Clock3 size={14} /> : <CheckCircle2 size={14} />}
        </span>
        <p className={`min-w-0 pt-1 text-[12.5px] font-semibold leading-snug ${tone.text}`} title={summary}><span className="line-clamp-2 break-words">{summary}</span></p>
      </div>
      {results.length > 0 && (
        <div className="mt-2.5 flex items-center gap-2" aria-label={`${synced} of ${results.length} stores synced`}>
          <div className="flex flex-1 gap-1">
            {results.map(result => <span key={result.store} title={`${storeName(result.store)}: ${(STORE_TONE[result.status] || STORE_TONE.pending).label}`} className={`h-1.5 flex-1 rounded-full ${(STORE_TONE[result.status] || STORE_TONE.pending).bar}`} />)}
          </div>
          <span className="shrink-0 font-mono text-[10.5px] font-semibold tabular-nums text-slate-500 dark:text-dark-text2">{synced}/{results.length}</span>
        </div>
      )}
      {hasFailure && problem && (
        <div className={`mt-2 flex items-start gap-1.5 rounded-md border px-2 py-1.5 ${problemTone}`} title={problem.text}>
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span className="line-clamp-2 break-words text-[11.5px] font-semibold leading-snug">{problem.text}</span>
        </div>
      )}
      {results.length > 0 && <StoreDetails styleNumber={item.style_number} results={results} messages={messages} synced={synced} />}
    </div>
  );
}

export default function ProductSyncTab({ active, isAdmin }: { active: boolean; isAdmin: boolean }) {
  const [date, setDate] = useState("");
  const [search, setSearch] = useState("");
  const [issueType, setIssueType] = useState<SyncIssueType>("all");
  const [storeFilter, setStoreFilter] = useState<StoreFilter>("all");
  const [statusFilter, setStatusFilter] = useState<SyncStatusFilter>("all");
  const [timeSort, setTimeSort] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<SyncHistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [enlargedImg, setEnlargedImg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setHistory(await api.getShopifyPushHistory({
        date: date || "all",
        limit: 1000,
        sync_fields: SYNC_LOG_FIELDS,
      }) as SyncHistoryResponse);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Failed to load sync log");
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    if (!active) return;
    void loadData();
    const interval = window.setInterval(() => void loadData(), 30_000);
    return () => window.clearInterval(interval);
  }, [active, loadData]);

  useEffect(() => setPage(1), [date, search, issueType, storeFilter, statusFilter]);

  // A previously open tab can preserve the old "synced" selection through
  // hot reload. Sync Log is exceptions-only, so reset it to the default.
  useEffect(() => {
    if ((statusFilter as string) === "synced") setStatusFilter("all");
  }, [statusFilter]);

  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (history?.history || []).filter(item => {
      const fields = item.payload?.sync_fields;
      const matchesSearch = item.style_number.toLowerCase().includes(query) || (isAdmin && String(item.pushed_by || "").toLowerCase().includes(query));
      const matchesIssueType = issueType === "all" || fields?.[issueType] !== undefined;
      const results = Array.isArray(item.payload?.store_results) ? item.payload.store_results : [];
      const selectedStore = storeFilter === "all" ? undefined : results.find(result => result.store.toLowerCase() === storeFilter);
      const matchesStore = storeFilter === "all" || Boolean(selectedStore);
      // The Sync Log is an exceptions queue: completed runs with every store
      // synced successfully do not need attention and stay out of this list.
      const hasStoreProblem = results.some(result => result.status !== "synced");
      const matchesStatus = statusFilter === "all"
        ? hasStoreProblem
        : (storeFilter === "all"
          ? results.some(result => result.status === statusFilter)
          : selectedStore?.status === statusFilter);
      return hasStoreProblem && FIELD_COLUMNS.some(column => fields?.[column.key] !== undefined) && matchesIssueType && matchesStore && matchesStatus && (!query || matchesSearch);
    }).sort((a, b) => {
      const aTime = a.processed_at || a.created_at || "";
      const bTime = b.processed_at || b.created_at || "";
      return timeSort === "asc" ? aTime.localeCompare(bTime) : bTime.localeCompare(aTime);
    });
  }, [history, isAdmin, issueType, search, statusFilter, storeFilter, timeSort]);
  const loadedCount = history?.history.length ?? 0;
  const availableCount = history?.summary?.total ?? loadedCount;
  const truncated = !date && availableCount > loadedCount;
  const displayRows = rows.flatMap(item => {
    const fields = item.payload?.sync_fields || {};
    const changedKeys = FIELD_COLUMNS
      .filter(column => fields[column.key] !== undefined)
      .map(column => column.key);
    const priceKeys = changedKeys.filter(key => key === "retail" || key === "wholesale");
    if (issueType === "all" && priceKeys.length === 2) {
      const otherFields = changedKeys.filter(key => key !== "retail" && key !== "wholesale");
      return [
        ...priceKeys.map(field => ({ item, field })),
        ...(otherFields.length ? [{ item, field: undefined }] : []),
      ];
    }
    return [{ item, field: issueType === "all" ? undefined : issueType }];
  });
  const totalPages = Math.max(1, Math.ceil(displayRows.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageRows = displayRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  if (!active) return null;

  const columnCount = 9;
  const skeletonColumns = SKELETON_COLUMNS;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg2 p-3">
        <div>
          <h2 className="text-base font-bold text-dark-text">Sync Log <span className="ml-2 rounded-full bg-dark-bg3 px-2 py-1 text-xs font-medium text-dark-text2">{displayRows.length.toLocaleString()} records</span></h2>
          <p className="mt-1 text-xs leading-5 text-dark-text2">
            Only price, Google Label, and tag changes that need store attention are shown.
            {date ? " Filtered to the selected date." : " Showing every date."}
            {truncated ? ` Latest ${loadedCount.toLocaleString()} of ${availableCount.toLocaleString()}.` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
            <input value={search} onChange={event => setSearch(event.target.value)} placeholder={isAdmin ? "Search style or user..." : "Search by style #..."} className="input-field h-9 w-48 pl-8 text-xs" />
          </div>
          <select
            value={issueType}
            onChange={event => setIssueType(event.target.value as SyncIssueType)}
            className="input-field h-9 w-36 text-xs"
            aria-label="Filter by issue type"
            title="Filter by issue type"
          >
            <option value="all">All Issue Types</option>
            {FIELD_COLUMNS.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}
          </select>
          <select value={storeFilter} onChange={event => setStoreFilter(event.target.value as StoreFilter)} className="input-field h-9 w-28 text-xs" aria-label="Filter by store">
            <option value="all">All Stores</option>
            {STORE_COLUMNS.map(store => <option key={store.key} value={store.key}>{store.label}</option>)}
          </select>
          <select value={statusFilter} onChange={event => setStatusFilter(event.target.value as SyncStatusFilter)} className="input-field h-9 w-28 text-xs" aria-label="Filter by status">
            <option value="all">All Statuses</option>
            <option value="failed">Failed</option>
            <option value="missing">Not connected</option>
            <option value="pending">Pending</option>
          </select>
          <input type="date" value={date} max={today()} onChange={event => setDate(event.target.value)} className="input-field h-9 text-xs" aria-label="Sync log date" title="Leave empty to show every date" />
          <button
            type="button"
            onClick={() => setDate("")}
            disabled={!date}
            className="btn-secondary inline-flex h-9 items-center gap-1 px-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Clear date"
            title="Clear the date and show every record"
          >
            <X size={12} /> Clear date
          </button>
          <button type="button" onClick={() => void loadData()} disabled={loading} className="btn-secondary inline-flex h-9 items-center gap-1.5 px-3 text-xs">
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Refresh
          </button>
        </div>
      </div>

      <div className="card overflow-hidden p-0">
        <div key={currentPage} className="custom-scrollbar max-h-[542px] w-full overflow-auto">
          <ColorableTable id="ProductSyncTab-1"><table className="w-full min-w-[1500px] table-fixed border-separate border-spacing-0 text-xs">
            <thead className="sticky top-0 z-30 bg-dark-bg2">
              <tr>
                <th className={`${PRODUCT_TABLE_HEADER_CELL} left-0 z-40 w-16 border-r border-dark-border`}><span className={PRODUCT_TABLE_HEADER_PILL}>Image</span></th>
                <th className={`${PRODUCT_TABLE_HEADER_CELL} left-16 z-40 w-32 border-r border-dark-border`} style={{ boxShadow: "6px 0 8px -6px rgba(0,0,0,0.30)" }}><span className={PRODUCT_TABLE_HEADER_PILL}>Style #</span></th>
                <th className={`${PRODUCT_TABLE_HEADER_CELL} w-36`}><span className={PRODUCT_TABLE_HEADER_PILL}>Issue Type</span></th>
                {STORE_COLUMNS.map(store => <th key={store.key} className={`${PRODUCT_TABLE_HEADER_CELL} w-40`}><span className={PRODUCT_TABLE_HEADER_PILL}>{store.label} Status</span></th>)}
                <th className={`${PRODUCT_TABLE_HEADER_CELL} w-32`}><span className={PRODUCT_TABLE_HEADER_PILL}>Changed By</span></th>
                <th className={`${PRODUCT_TABLE_HEADER_CELL} w-44`} aria-sort={timeSort === "asc" ? "ascending" : "descending"}>
                  <button type="button" onClick={() => setTimeSort(current => current === "desc" ? "asc" : "desc")} className={`${PRODUCT_TABLE_HEADER_PILL} cursor-pointer hover:bg-indigo-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500`} title="Sort by last sync time">
                    Last Synced {timeSort === "desc" ? <ArrowDown size={10} /> : <ArrowUp size={10} />}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              <TableLoadingBoundary
                loading={loading && !history}
                colSpan={columnCount}
                skeleton={<PageSkeleton name="sync log" variant="detail" className="!h-auto !min-h-0"><SkTable rows={6} rowHeight={58} columns={skeletonColumns} /></PageSkeleton>}
              >
              {error ? (
                <tr><td colSpan={columnCount} className="px-4 py-10 text-center text-red-300">{error}</td></tr>
              ) : displayRows.length === 0 ? (
                <tr><td colSpan={columnCount} className="px-4 py-12 text-center text-dark-text3">No store sync issues found{date ? " for this date" : ""}.</td></tr>
              ) : pageRows.map(({ item, field: rowField }, rowIndex) => {
                const timestamp = item.processed_at || item.created_at;
                const fields = item.payload?.sync_fields || {};
                const results = Array.isArray(item.payload?.store_results)
                  ? [...item.payload.store_results].sort((left, right) =>
                      Number(right.status === "failed") - Number(left.status === "failed")
                    )
                  : [];
                const rowFields = rowField ? { [rowField]: fields[rowField] } : fields;
                const changedFields = FIELD_COLUMNS.filter(column => rowFields[column.key] !== undefined);
                const rowResults = rowField
                  ? results
                    .filter(result => !result.fields?.length || result.fields.includes(rowField))
                    .map(result => ({ ...result, fields: result.fields?.filter(resultField => resultField === rowField) }))
                  : results;
                return (
                  <tr key={`${item.id}-${rowField || "other"}-${rowIndex}`} className="group/row transition-colors duration-150 hover:bg-dark-bg3/50 [&>td]:border-b [&>td]:border-b-slate-100 dark:[&>td]:border-b-dark-border/50 [&>td]:text-center [&>td]:align-middle [&>td]:py-3.5 h-[52px]">
                    <td className="sticky left-0 z-20 w-16 border-r border-dark-border bg-dark-bg2 px-2 py-1">
                      {item.image_url ? (
                        <button type="button" onClick={() => setEnlargedImg(item.image_url || null)} className="mx-auto block h-14 w-11 overflow-hidden rounded-md ring-1 ring-slate-200 shadow-sm dark:ring-dark-border" title="View image">
                          <img src={item.image_url} alt={item.style_number} className="h-full w-full object-cover" loading="lazy" />
                        </button>
                      ) : (
                        <div className="mx-auto flex h-14 w-11 items-center justify-center rounded-md bg-slate-50 text-[8px] font-bold text-slate-400 ring-1 ring-slate-200 dark:bg-dark-bg3 dark:text-dark-text3 dark:ring-dark-border">NO IMG</div>
                      )}
                    </td>
                    <td className="sticky left-16 z-20 w-32 border-r border-dark-border bg-dark-bg2 px-2 py-2" style={{ boxShadow: "6px 0 8px -6px rgba(0,0,0,0.30)" }}>
                      {item.admin_link?.startsWith("http") ? (
                        <a href={item.admin_link} target="_blank" rel="noreferrer" className={`inline-flex max-w-full items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-[12.5px] font-semibold text-indigo-700 transition-colors duration-150 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 ${LIFT}`} title="Open in Shopify admin">
                          <span className="min-w-0 truncate">{item.style_number}</span><ExternalLink size={10} className="shrink-0" />
                        </a>
                      ) : (
                        <span className={`inline-flex rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-[12.5px] font-semibold text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 ${LIFT}`}>{item.style_number}</span>
                      )}
                    </td>
                    <td className="w-36 p-0">
                      {changedFields.map(column => (
                        <div key={column.key} className="flex min-h-[52px] items-center justify-center border-b border-dark-border/50 px-2 py-2 last:border-b-0">
                          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${column.tone} ${LIFT}`}><span className={`h-1.5 w-1.5 rounded-full ${column.dot}`} />{column.label}</span>
                        </div>
                      ))}
                    </td>
                    {STORE_COLUMNS.map(store => (
                      (() => {
                        const resultIndex = rowResults.findIndex(result => result.store.toLowerCase() === store.key);
                        const result = resultIndex >= 0 ? rowResults[resultIndex] : undefined;
                        const detailMessage = resultIndex >= 0 ? syncLogStoreMessages(rowFields, rowResults, item.result_message)[resultIndex]?.text : undefined;
                        return <td key={store.key} className="px-2 py-2"><StoreStatusCell store={store.key} result={result} detailMessage={detailMessage} /></td>;
                      })()
                    ))}
                    <td className="px-2 py-2">
                      <span className="inline-flex max-w-full items-center gap-2 text-[12.5px] font-medium text-slate-700 dark:text-dark-text">
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-gradient-to-br from-indigo-100 to-violet-100 text-[10px] font-bold text-indigo-700 ring-1 ring-white dark:from-indigo-500/20 dark:to-violet-500/20 dark:text-indigo-200 dark:ring-dark-border">
                          {(item.pushed_by || "System").split(/\s+/).map(part => part[0]).join("").slice(0, 2).toUpperCase()}
                        </span>
                        <span className="flex min-w-0 flex-col items-start leading-tight">
                          <span className="max-w-full truncate">{item.pushed_by || "System"}</span>
                          <span className="text-[10px] font-medium text-slate-500 dark:text-dark-text3">{isAdmin ? "Admin" : "User"}</span>
                        </span>
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      <div className="inline-flex flex-col items-center gap-0.5 rounded-md px-2 py-1 leading-tight">
                        <span className="text-[12.5px] font-semibold text-slate-700 dark:text-dark-text">{syncDateParts(timestamp).date}</span>
                        {syncDateParts(timestamp).time && <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-dark-text2"><Clock3 size={11} />{syncDateParts(timestamp).time}</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              </TableLoadingBoundary>
            </tbody>
          </table></ColorableTable>
        </div>
        <ProductTablePagination
          page={currentPage}
          totalPages={totalPages}
          pageSize={PAGE_SIZE}
          totalCount={rows.length}
          noun="sync records"
          onPageChange={setPage}
        />
      </div>
      {enlargedImg && createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/75 p-8" onClick={() => setEnlargedImg(null)}>
          <div className="relative max-h-[80vh] max-w-lg overflow-hidden rounded-2xl border border-dark-border shadow-2xl" onClick={event => event.stopPropagation()}>
            <img src={enlargedImg} alt="Enlarged" className="max-h-[80vh] max-w-full bg-black object-contain" />
            <button type="button" onClick={() => setEnlargedImg(null)} className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80" title="Close image">
              <X size={14} />
            </button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
