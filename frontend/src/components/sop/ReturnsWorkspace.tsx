import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { FilterDropdown } from "../custom-pages/Filters";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, RefreshCw, Search, RotateCcw } from "lucide-react";
import { returnsWorkspaceApi, type ReturnCaseFilters, type ReturnConnections, type ReturnsDashboard } from "../../lib/returnsWorkspaceApi";
import ColumnPill, { HEADER_TONE, PILL_LIFT, type HeaderTone } from "../ColumnPill";
import ReturnRecordWindow from "../returns/ReturnRecordWindow";
import { ReturnsWorkspaceSkeleton } from "../loading/SopWorkspaceSkeletons";
import { aggregateMoney, dueLabel, evidenceStatus, resolutionLabel, returnControl, returnDate, returnInput, returnMoney, returnReference, ReturnNotice, ReturnTabs, sourceLabel } from "../returns/returnPresentation";

const INITIAL_FILTERS: ReturnCaseFilters = { q: "", store: "", source: "", stage: "", view: "all", history: "open", page: 1, page_size: 25 };
// Column and stage hues reuse the W List header plate (ColumnPill tones) so they match every other dashboard.
const COLUMNS = [["Return and order", "indigo"], ["Stage", "amber"], ["What to do next", "violet"], ["Due", "rose"], ["Owner", "teal"], ["After fees", "emerald"]] as const;
const STAGE_TONE: Record<string, HeaderTone> = { waiting_customer: "amber", coming_back: "sky", ready_inspect: "violet", finish_resolution: "emerald" };
/** Small rounded-full tag for row metadata; same tone palette as the header pills. */
function MetaPill({ tone, children }: { tone: HeaderTone; children: ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${HEADER_TONE[tone]}`}>{children}</span>;
}
const TABS = [{ key: "all", label: "All returns" }, { key: "attention", label: "Needs attention" }, { key: "mine", label: "My work" }] as const;
type Tab = typeof TABS[number]["key"];

/** Unified operational queue in the existing SOP Returns entry. */
export default function ReturnsWorkspace({ canEdit }: { canEdit: boolean }) {
  const [filters, setFilters] = useState<ReturnCaseFilters>(INITIAL_FILTERS);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const [data, setData] = useState<ReturnsDashboard | null>(null);
  const [connections, setConnections] = useState<ReturnConnections | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const tabId = useId();
  const mounted = useRef(true);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const timeout = window.setTimeout(() => setFilters(value => value.q === search.trim() ? value : { ...value, q: search.trim(), page: 1 }), 250);
    return () => window.clearTimeout(timeout);
  }, [search]);

  const loadedScope = useRef("");
  useEffect(() => {
    const controller = new AbortController();
    // Rows from another search/source/stage must never sit under a new filter;
    // only a same-scope refresh keeps the last-loaded rows while it reloads.
    const scope = JSON.stringify({ ...filters, page: 0 });
    if (loadedScope.current !== scope) setData(null);
    setLoading(true); setError("");
    void returnsWorkspaceApi.cases(filters, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const last = Math.max(1, Math.ceil(result.total / filters.page_size));
      if (filters.page > last) { setFilters(value => ({ ...value, page: last })); return; } // result set shrank
      loadedScope.current = scope; setData(result); setError("");
    }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load returns"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    void returnsWorkspaceApi.connections(controller.signal).then(result => {
      if (!controller.signal.aborted) { setConnections(result); setConnectionError(""); }
    }).catch(err => { if (!controller.signal.aborted) setConnectionError(err instanceof Error ? err.message : "Connection status is unavailable"); });
    return () => controller.abort();
  }, [refresh]);

  const reload = useCallback(() => setRefresh(value => value + 1), []);
  useEffect(() => {
    const visibleRefresh = () => { if (document.visibilityState === "visible") reload(); };
    const interval = window.setInterval(visibleRefresh, 60000);
    window.addEventListener("focus", visibleRefresh);
    window.addEventListener("sop_returns_updated", reload);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", visibleRefresh); window.removeEventListener("sop_returns_updated", reload); };
  }, [reload]);

  const filter = (update: Partial<ReturnCaseFilters>) => setFilters(value => ({ ...value, ...update, page: 1 }));
  const changeTab = (next: Tab) => { setTab(next); filter({ view: next }); };
  const clear = () => { setSearch(""); setFilters({ ...INITIAL_FILTERS }); setTab("all"); };
  const currentStage = data?.stages.find(stage => stage.key === filters.stage)?.label || (filters.stage === "needs_review" ? "Needs review" : "");
  const pages = Math.max(1, Math.ceil((data?.total || 0) / filters.page_size));

  return <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-dark-bg custom-scrollbar">
    <div className="min-w-0 space-y-4 p-4 sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Redo + manual returns</div><h3 className="flex items-center gap-2 text-lg font-bold text-dark-text"><RotateCcw size={18} aria-hidden="true" />Dollars by stage</h3></div>
        <button type="button" onClick={reload} disabled={loading} className={`${returnControl} btn-secondary inline-flex items-center gap-2`}><RefreshCw size={14} className={loading ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden="true" />{loading ? "Refreshing…" : "Refresh"}</button>
      </header>
      <ReturnTabs tabs={TABS} active={tab} onChange={changeTab} id={tabId} label="Returns views" />
      {error && !data && <ReturnNotice alert>Can’t reach the dashboard server right now. <button type="button" onClick={reload} className={`${returnControl} ml-2 font-semibold underline`}>Retry</button></ReturnNotice>}
      <div id={`${tabId}-panel`} role="tabpanel" aria-labelledby={`${tabId}-${tab}`} className="min-w-0 space-y-4">
        <>
          {data ? <>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-300" aria-label="Open return value" title="All open returns in the current search, store and source scope">
              <ColumnPill label="Open return value" tone="emerald" />
              <span className="font-semibold tabular-nums">{data.summary.count && data.summary.unknown_count === data.summary.count ? "Amounts pending source sync" : aggregateMoney(data.summary, true)}</span>
              <span className="font-bold">{data.summary.count.toLocaleString()} returns</span>
            </div>
            <div className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">{data.stages.map(stage => <button type="button" key={stage.key} aria-pressed={filters.stage === stage.key} onClick={() => filter({ stage: filters.stage === stage.key ? "" : stage.key, history: "open" })} className={`${returnControl} min-w-0 !rounded-xl border p-3 text-left shadow-sm sm:p-4 ${filters.stage === stage.key ? "border-indigo-500/40 bg-indigo-500/10 ring-1 ring-indigo-500/20" : "border-dark-border bg-dark-bg2/50 hover:-translate-y-px hover:bg-dark-bg3 hover:shadow-md"}`}>
              <span className={`inline-flex h-7 max-w-full items-center truncate rounded-md border px-3 text-[11px] font-semibold uppercase tracking-wider ring-1 ring-inset ${PILL_LIFT} ${HEADER_TONE[STAGE_TONE[stage.key] ?? "slate"]}`}>{stage.label}</span>
              <span className="mt-2.5 block text-xl font-bold tabular-nums text-dark-text">{stage.count.toLocaleString()} <span className="text-xs font-medium text-dark-text2">returns</span></span>
              <span className="mt-1 block break-words text-sm font-semibold tabular-nums text-dark-text">{aggregateMoney(stage)}</span>
              <span className="mt-2 flex flex-wrap gap-1">{stage.overdue_count > 0 && <MetaPill tone="rose">{stage.overdue_count} overdue</MetaPill>}{stage.due_today_count > 0 && <MetaPill tone="amber">{stage.due_today_count} due today</MetaPill>}{!stage.overdue_count && !stage.due_today_count && <MetaPill tone="emerald">On track</MetaPill>}</span>
            </button>)}</div>
            <div className="flex justify-end" title="Amounts cover returned merchandise after approved customer deductions, excluding tax and original shipping. Exchange value is not a cash refund."><button type="button" aria-pressed={filters.stage === "needs_review"} onClick={() => filter({ stage: filters.stage === "needs_review" ? "" : "needs_review", history: "open" })} className={`${returnControl} shrink-0 border border-dark-border px-3 text-xs font-semibold text-dark-text hover:bg-dark-bg3`}>Needs review · {data.needs_review.count}</button></div>
          </> : loading && !error ? <ReturnsWorkspaceSkeleton /> : null}
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 flex-1 basis-52 text-xs font-medium text-dark-text2">Search returns<div className="relative mt-1"><Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5" /><input type="search" value={search} maxLength={200} onChange={event => setSearch(event.target.value)} placeholder="Return, order, item or SKU" className={`${returnInput} !pl-9`} /></div></label>
            <label className="min-w-0 flex-1 basis-36 text-xs font-medium text-dark-text2">Source<FilterDropdown value={filters.source} onChange={event => filter({ source: event.target.value as ReturnCaseFilters["source"] })} className={`${returnInput} mt-1`}><option value="">All sources</option><option value="redo">Redo</option><option value="manual">Manual</option></FilterDropdown></label>
            <label className="min-w-0 flex-1 basis-36 text-xs font-medium text-dark-text2">Store<FilterDropdown value={filters.store} onChange={event => filter({ store: event.target.value })} className={`${returnInput} mt-1`}><option value="">All stores</option>{data?.stores.map(store => <option key={store} value={store}>{data.store_labels?.[store] || store}</option>)}</FilterDropdown></label>
            <label className="min-w-0 flex-1 basis-40 text-xs font-medium text-dark-text2">History<FilterDropdown value={filters.history} onChange={event => filter({ history: event.target.value as ReturnCaseFilters["history"], stage: "" })} className={`${returnInput} mt-1`}><option value="open">Open returns</option><option value="completed">Completed</option><option value="canceled">Canceled</option><option value="all">All history</option></FilterDropdown></label>
            <button type="button" onClick={clear} className={`${returnControl} btn-secondary`}>Clear filters</button>
          </div>
          {currentStage && <div className="flex flex-wrap items-center gap-2 text-xs text-dark-text2"><span>Table stage: <strong className="text-dark-text">{currentStage}</strong>. Stage card totals retain the full scope.</span><button type="button" onClick={() => filter({ stage: "" })} className={`${returnControl} px-2 text-dark-accent underline`}>Show every stage</button></div>}
          {loading && !data && !error && <ReturnsWorkspaceSkeleton section="table" />}
          {data && <>
            <p className="text-xs text-dark-text2" aria-live="polite"><strong className="text-dark-text">{data.items.length} rows</strong> · {aggregateMoney(data.subtotal)}{loading ? " · Refreshing…" : ""}</p>
            <div className="min-w-0 overflow-x-auto rounded-md border border-dark-border bg-dark-bg2 custom-scrollbar" tabIndex={0} role="region" aria-label="Returns table, scroll horizontally for all columns" aria-busy={loading}>
              <ColorableTable id="ReturnsWorkspace-1"><table className="w-full min-w-[960px] text-xs"><thead><tr>{COLUMNS.map(([label, tone]) => <th key={label} scope="col" className="border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center font-semibold"><ColumnPill label={label} tone={tone} /></th>)}</tr></thead>
                <tbody>{data.items.map(record => <tr key={record.id} className="border-t border-dark-border/50 text-center text-dark-text hover:bg-dark-bg3/50 h-10">
                  <td className="max-w-56 px-2 py-2"><button type="button" onClick={() => setSelectedId(record.id)} className="mb-1 block w-full cursor-pointer text-[10px] font-bold uppercase tracking-wider text-dark-text3 transition-colors duration-150 hover:text-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">{returnReference(record)}</button>{record.source_return_id && <p title={record.source_return_id} className="mx-auto mb-1 max-w-40 truncate font-mono text-[10px] text-dark-text3">{record.source_return_id}</p>}<button type="button" onClick={() => setSelectedId(record.id)} className="inline-flex cursor-pointer items-center gap-1 rounded bg-dark-bg3 px-2 py-0.5 font-mono text-xs font-semibold tracking-tight text-dark-text transition-colors duration-150 hover:text-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">{record.order_number || "Order unknown"}<ArrowUpRight size={12} aria-hidden="true" /></button><div className="mt-1.5 flex flex-wrap justify-center gap-1"><MetaPill tone="sky">{(record.sources?.length ? record.sources : [record.source]).map(sourceLabel).join(" + ")}</MetaPill><MetaPill tone="emerald">{resolutionLabel(record.resolution_types)}</MetaPill>{(record.store_name || record.store_id) && <MetaPill tone="violet">{record.store_name || record.store_id}</MetaPill>}</div>{record.requested_at && <p className="mt-1 text-[11px] text-dark-text3">Requested {returnDate(record.requested_at)}</p>}</td>
                  <td className="px-2 py-2"><span className="inline-flex whitespace-nowrap rounded-full border border-dark-border bg-dark-bg3 px-2 py-0.5 text-[11px] font-semibold">{record.stage_label}</span></td>
                  <td className="max-w-60 px-2 py-2"><p className="font-medium leading-snug">{record.next_action}</p>{record.open_task_count > 0 && <p className="mt-0.5 text-[11px] text-dark-text3">{record.open_task_count} open {record.open_task_count === 1 ? "task" : "tasks"}</p>}</td>
                  <td className="px-2 py-2"><p className={record.overdue ? "font-bold text-rose-600 dark:text-rose-400" : "font-medium"}>{dueLabel(record)}</p>{record.due_at && <p className="mt-0.5 text-[11px] text-dark-text3">{returnDate(record.due_at, data.timezone)}{record.deadline_basis === "task" ? " · Task" : ""}</p>}</td>
                  <td className="px-2 py-2"><p className={record.owner_name ? "font-semibold" : "text-dark-text3"}>{record.owner_name || "Unassigned"}</p>{record.owner_team && <p className="mt-0.5 text-[11px] text-dark-text3">{record.owner_team}</p>}</td>
                  <td className="px-2 py-2 tabular-nums"><button type="button" onClick={() => setSelectedId(record.id)} aria-label={`Open ${returnReference(record)} ${record.order_number || "order unknown"} amount`} title={`${returnMoney(record.money.gross_minor, record.money.currency)} items − ${returnMoney(record.money.deductions_minor, record.money.currency)} deductions`} className="cursor-pointer font-semibold tabular-nums text-dark-text transition-colors duration-150 hover:text-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">{returnMoney(record.money.net_minor, record.money.currency)}</button><p className="mt-0.5 text-[11px] text-dark-text3">{returnMoney(record.money.gross_minor, record.money.currency)} − {returnMoney(record.money.deductions_minor, record.money.currency)} fees</p>{!record.identity_verified && <p className="text-[11px] text-dark-text3">Match unverified</p>}</td>
                </tr>)}</tbody>
              </table></ColorableTable>
              {!data.items.length && <div className="px-4 py-10 text-center text-sm text-dark-text2">No returns match this view. <button type="button" onClick={clear} className={`${returnControl} text-dark-accent underline`}>Clear filters</button></div>}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-dark-text2"><span>{connections?.connections.filter(c => ["redo", "manual"].includes(c.source)).map(c => `${c.name}: ${c.last_successful_fetch ? `synced ${returnDate(c.last_successful_fetch)}` : evidenceStatus(c.status).toLowerCase()}`).join(" · ") || (connectionError ? "Sync status unavailable" : `${data.total.toLocaleString()} matching returns`)}{error && <> · <span className="font-semibold text-rose-600 dark:text-rose-400">Offline</span> <button type="button" onClick={reload} className="cursor-pointer font-semibold text-dark-accent underline">Retry</button></>}</span><div className="flex items-center gap-3"><button type="button" aria-label="Previous returns page" disabled={loading || filters.page <= 1} onClick={() => setFilters(value => ({ ...value, page: value.page - 1 }))} className={`${returnControl} btn-secondary`}><ChevronLeft size={16} /></button><span>Page {filters.page} of {pages}</span><button type="button" aria-label="Next returns page" disabled={loading || filters.page >= pages} onClick={() => setFilters(value => ({ ...value, page: value.page + 1 }))} className={`${returnControl} btn-secondary`}><ChevronRight size={16} /></button></div></div>
          </>}
        </>
      </div>
    </div>
    {selectedId && <ReturnRecordWindow key={selectedId} caseId={selectedId} canEdit={canEdit} onClose={() => setSelectedId(null)} onSaved={reload} />}
  </div>;
}
