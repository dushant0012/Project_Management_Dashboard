import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, ListFilter } from "lucide-react";
import { ApiError, request } from "../../lib/api";
import { AnchoredPopover } from "../ui/AnchoredPopover";

export interface ListingCheckSummary {
  status: "checked" | "pending" | "unavailable" | "not_listed";
  complete: boolean;
  pending: boolean;
  stale: boolean;
  checked_at: string | null;
  message?: string | null;
  issues: { code: string; label: string; detail: string; severity: "error" | "review" }[];
}

type ListingChecks = Record<string, Record<string, ListingCheckSummary>>;
type ChecksResponse = { products: ListingChecks; pending: boolean };

export const LISTING_ISSUE_OPTIONS = [
  { value: "all", label: "All issue types" },
  { value: "missing_images", label: "Missing images" },
  { value: "small_images", label: "Small / low-resolution images" },
  { value: "missing_tags", label: "Missing tags" },
  { value: "missing_description", label: "Missing description" },
  { value: "missing_sku", label: "Missing SKU" },
  { value: "unresolved_mapping", label: "Missing / unresolved mapping" },
  { value: "deleted_listing", label: "Deleted listing" },
] as const;
export type ListingIssueFilterValue = (typeof LISTING_ISSUE_OPTIONS)[number]["value"];
export type ListingIssueCounts = Partial<Record<ListingIssueFilterValue, number>>;

export function ListingIssueMenu({ value, counts, loading = false, error, onSelect, menuRef, id }: {
  value: ListingIssueFilterValue; counts?: ListingIssueCounts; loading?: boolean; error?: string | null;
  onSelect: (value: ListingIssueFilterValue) => void; menuRef?: RefObject<HTMLDivElement | null>; id?: string;
}) {
  return <>
    <div id={id} ref={menuRef} role="listbox" aria-label="Listing issue types" className="space-y-0.5 p-1.5" onKeyDown={event => {
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="option"]:not(:disabled)'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "ArrowDown" ? (index + 1) % buttons.length : event.key === "ArrowUp" ? (index - 1 + buttons.length) % buttons.length : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); buttons[next]?.focus(); }
    }}>
      {LISTING_ISSUE_OPTIONS.map(option => {
        const selected = option.value === value;
        const count = counts?.[option.value];
        const empty = option.value !== "all" && !loading && !error && count === 0;
        return <button key={option.value} type="button" role="option" aria-selected={selected} aria-disabled={empty} disabled={empty} tabIndex={-1} onClick={() => onSelect(option.value)}
          title={empty ? "No saved findings for the current filters" : undefined}
          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[11px] transition-colors disabled:cursor-default disabled:opacity-45 ${selected ? "bg-indigo-500/10 font-semibold text-indigo-600 dark:text-indigo-300" : "text-dark-text2 hover:bg-dark-bg3 focus:bg-dark-bg3"} focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400`}>
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">{selected && <Check size={13} />}</span>
          <span className="min-w-0 flex-1">{option.label}</span>
          {option.value !== "all" && <span className={`min-w-6 rounded-full px-1.5 py-0.5 text-center text-[10px] tabular-nums ${selected ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-200" : "bg-dark-bg3 text-dark-text3"}`}>{loading ? "…" : error || count === undefined ? "—" : count.toLocaleString()}</span>}
        </button>;
      })}
    </div>
  </>;
}

export function ListingIssueFilter({ value, onChange, counts, loading = false, error, onOpen }: {
  value: ListingIssueFilterValue; onChange: (value: ListingIssueFilterValue) => void;
  counts?: ListingIssueCounts; loading?: boolean; error?: string | null; onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const selected = LISTING_ISSUE_OPTIONS.find(option => option.value === value) || LISTING_ISSUE_OPTIONS[0];
  const count = counts?.[selected.value];
  const toggle = () => { if (!open) onOpen?.(); setOpen(previous => !previous); };
  useEffect(() => {
    if (open) (menuRef.current?.querySelector<HTMLButtonElement>('button[aria-selected="true"]:not(:disabled)') || menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
  }, [open, loading]);
  return <>
    <button ref={anchorRef} type="button" aria-label="Filter listing issues" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={toggle}
      onKeyDown={event => { if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); onOpen?.(); setOpen(true); } }}
      title={selected.label} className={`input-field flex h-9 w-full min-w-0 items-center gap-2 px-2.5 text-left text-[11px] ${value !== "all" ? "border-indigo-400/60 text-indigo-600 dark:text-indigo-200" : "text-dark-text2"}`}>
      <ListFilter size={13} className="shrink-0 text-dark-text3" /><span className="min-w-0 flex-1 truncate">{selected.label}</span>
      {value !== "all" && count !== undefined && !loading && <span className="rounded-full bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">{count.toLocaleString()}</span>}
      <ChevronDown size={13} className={`shrink-0 text-dark-text3 transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
    {open && <AnchoredPopover anchorRef={anchorRef} width={0} placement="bottom" onClose={() => setOpen(false)} className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div className="max-h-72 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); anchorRef.current?.focus(); } }}>
        <ListingIssueMenu id={menuId} menuRef={menuRef} value={value} counts={counts} loading={loading} error={error} onSelect={next => { onChange(next); setOpen(false); anchorRef.current?.focus(); }} />
      </div>
    </AnchoredPopover>}
  </>;
}

export function retryableListingCheckError(error: unknown) {
  return !(error instanceof ApiError) || error.status === 429 || error.status >= 500;
}

export function useListingChecks(styles: string[], enabled: boolean, scope: string) {
  const styleKey = JSON.stringify([...new Set(styles)]);
  const key = `${scope}:${styleKey}`;
  const [version, setVersion] = useState(0);
  const forceRefresh = useRef(false);
  const [state, setState] = useState<{ key: string; rows: ListingChecks; checking: boolean; retrying: boolean; error: string | null }>({ key: "", rows: {}, checking: false, retrying: false, error: null });
  useEffect(() => {
    if (!enabled) return;
    const requested: string[] = JSON.parse(styleKey);
    if (!requested.length) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    let failures = 0;
    const controller = new AbortController();
    const refresh = forceRefresh.current;
    forceRefresh.current = false;
    setState(previous => ({ key, rows: previous.key === key ? previous.rows : {}, checking: refresh, retrying: false, error: null }));
    const load = async () => {
      try {
        let pending = false;
        const rows: ListingChecks = {};
        for (let i = 0; i < requested.length; i += 100) {
          if (cancelled) return;
          const result = await request<ChecksResponse>("/products/listing-checks", {
            method: "POST", body: JSON.stringify({ styles: requested.slice(i, i + 100), refresh: refresh && polls === 0 }),
            signal: controller.signal, timeoutMs: 15000,
          });
          Object.assign(rows, result.products);
          pending ||= result.pending;
        }
        if (cancelled) return;
        polls += 1;
        failures = 0;
        const keepPolling = pending && polls < 90;
        setState({ key, rows, checking: keepPolling, retrying: false, error: null });
        if (keepPolling) timer = setTimeout(load, 2000);
      } catch (error) {
        if (cancelled) return;
        failures += 1;
        const retrying = retryableListingCheckError(error) && failures <= 5;
        setState(previous => ({ ...previous, key, checking: retrying, retrying, error: error instanceof Error ? error.message : "Listing checks could not be loaded." }));
        if (retrying) timer = setTimeout(load, Math.min(3000 * 2 ** (failures - 1), 15000));
      }
    };
    void load();
    return () => { cancelled = true; clearTimeout(timer); controller.abort(); };
  }, [enabled, key, styleKey, version]);
  return {
    rows: enabled && state.key === key ? state.rows : {},
    checking: enabled && state.key === key && state.checking,
    error: state.key === key ? state.error : null,
    retrying: enabled && state.key === key && state.retrying,
    refresh: () => { forceRefresh.current = true; setVersion(value => value + 1); },
  };
}

export function ListingIssues({ summary, loading, error, retrying = false, issueFilter = "all" }: { summary?: ListingCheckSummary; loading: boolean; error: string | null; retrying?: boolean; issueFilter?: ListingIssueFilterValue }) {
  const checkedAt = summary?.checked_at ? `Checked ${new Date(summary.checked_at).toLocaleString()}` : undefined;
  const waiting = summary?.pending || loading;
  const unavailable = !!error || summary?.status === "unavailable";
  const clean = issueFilter === "all" && summary?.status === "checked" && summary.complete && !summary.stale && !summary.pending && !error && !retrying && !summary.issues.length;
  const issues = summary?.issues.filter(issue => issueFilter === "all" || issue.code === issueFilter) || [];
  const noSelectedIssue = issueFilter !== "all" && summary?.status === "checked" && summary.complete && !summary.stale && !summary.pending && !error && !retrying && issues.length === 0;
  const status = retrying ? "Refresh delayed — retrying…"
    : error ? "Checks unavailable"
    : summary?.status === "not_listed" ? "Not listed"
    : unavailable ? "Not checked"
    : waiting ? "Checking…"
    : summary?.stale ? "Checks outdated"
    : noSelectedIssue ? "—"
    : clean ? "No Issue"
    : summary?.complete === false ? "Some checks incomplete"
    : !summary ? "Not checked" : "";
  return (
    <div className="min-w-0 space-y-1 py-1 text-left" title={checkedAt}>
      {issues.map(issue => (
        <div key={issue.code} title={issue.detail} className={`mx-auto flex min-h-[40px] w-full max-w-full flex-col justify-center rounded-md border px-0 py-1 ${issue.severity === "review" ? "border-amber-300/60 bg-amber-50 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200" : "border-red-300/60 bg-red-50 text-red-700 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-200"}`}>
          <div className="text-center text-[11px] font-bold leading-snug">
            <AlertTriangle size={12} className="mr-0.5 inline-block align-[-2px]" aria-hidden="true" />
            <span className="whitespace-normal break-words">{issue.label.replace(/^Missing\b/i, "No")}</span>
          </div>
        </div>
      ))}
      {status && <span title={error || summary?.message || checkedAt} className={`mx-auto flex min-h-[40px] w-full max-w-full items-center justify-center gap-1 rounded-md border px-0 py-1 text-center text-[11px] font-semibold ${clean ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300" : unavailable || retrying ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200" : "border-dark-border bg-dark-bg3 text-dark-text3"}`}>
        {clean ? <CheckCircle2 size={13} className="shrink-0" /> : unavailable ? <AlertTriangle size={13} className="shrink-0" /> : null}
        {status}
      </span>}
    </div>
  );
}
