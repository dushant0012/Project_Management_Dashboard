import ColorableTable from "../table/ColorableTable";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import type { PanelColumnStyle } from "../panelColumns/PanelColumnControls";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { ExternalLink, RefreshCw, Search } from "lucide-react";
import { daysAgoISO, todayISO } from "../../lib/dateRange";
import ColumnPill from "../ColumnPill";
import { PanelColumnControls as PC } from "../panelColumns/PanelColumnControls";
import { inventoryHistoryApi, type CheckStatus, type InventoryCheck, type InventoryGroups, type InventoryPage } from "../../lib/inventoryHistoryApi";
import InventoryStyleWorkspace, { type WorkspaceTab } from "./InventoryStyleWorkspace";
import { button, cell, control, HeadingCell, linkButton, Loading, Message, Pagination, pillClass, recorded, day, safeOrigin, SourceLink, surface } from "./presentation";
import { FilterToolbar, calendarDateFilters } from "../custom-pages/Filters";
import { CustomDropdown } from "../ui/CustomDropdown";
/** Render into the page title row when the page provides one (W List layout), else inline. */
const inHeader = (slot: HTMLElement | null, node: ReactNode) => slot ? createPortal(node, slot) : node;
// Sheet layout: Style first, sheet columns J/L/N, Recorded date last.
const COLUMNS = [["Style", "indigo"], ["What changed", "amber"], ["Requested by", "teal"], ["Variant quantities", "emerald"], ["Operation", "sky"], ["Store / location", "cyan"], ["Result", "slate"], ["Batch ID", "slate"], ["Follow-up", "violet"], ["Recorded date", "rose"]] as const;
const headerCell = "sticky top-0 z-20 border-b border-dark-border bg-dark-bg2 px-3 py-2.5 text-center align-middle font-medium";
const centered = `${cell} text-center`;
export type View = "history" | "checks";
type Selection = { style: string; groupId?: string; initialTab: WorkspaceTab; existingCheck?: InventoryCheck };
const statusLabel = (value: string) => value.replace(/_/g, " ").replace(/^./, first => first.toUpperCase());
const statuses: { key: CheckStatus; label: string }[] = [{ key: "open", label: "Open" }, { key: "in_progress", label: "In progress" }, { key: "completed", label: "Completed" }];
const styleLink = "inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded font-bold text-indigo-700 transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50 dark:text-indigo-300";
// Style column stays put while the table scrolls sideways, as on Products.
const stickyStyle = "sticky left-0 border-r border-dark-border bg-dark-bg2";
const tableRegion = `${surface} min-h-0 max-w-full flex-1 overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent`;

export default function InventoryHistoryTab({ headerSlot = null, view = "history", toolbarSlot = null, panelKey = "products.inventory_history" }: { headerSlot?: HTMLElement | null; view?: View; toolbarSlot?: HTMLElement | null; panelKey?: string }) {
  const [columnStyles, setColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>(`panel-columns:${panelKey}:styles`, {});
  const [params, setParams] = useSearchParams();
  const requestedStyle = params.get("style")?.trim() || "", requestedGroup = params.get("group") || undefined;
  const origin = safeOrigin(params.get("origin"));
  const [search, setSearch] = useState(requestedStyle), [query, setQuery] = useState(requestedStyle);
  const [from, setFrom] = useState(""), [through, setThrough] = useState("");
  const [page, setPage] = useState(1), [checkPage, setCheckPage] = useState(1), [checkStatus, setCheckStatus] = useState("all");
  const [data, setData] = useState<InventoryGroups | null>(null), [checks, setChecks] = useState<(InventoryPage<InventoryCheck> & { can_create_checks: boolean }) | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState(false), [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<Selection | null>(null), [feedback, setFeedback] = useState("");
  const [updating, setUpdating] = useState<number | null>(null);
  const active = useRef(true), mutationPending = useRef(false);
  const previousLinkedStyle = useRef(requestedStyle);
  const invalidRange = Boolean(from && through && from > through);
  const summaryReady = data !== null && !loading && !error && !invalidRange;
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    if (requestedStyle) { setSearch(requestedStyle); setQuery(requestedStyle); setPage(1); setSelected({ style: requestedStyle, groupId: requestedGroup, initialTab: "overview" }); }
    else if (previousLinkedStyle.current) setSelected(null);
    previousLinkedStyle.current = requestedStyle;
  }, [requestedStyle, requestedGroup]);
  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(search.trim()); setPage(1); setCheckPage(1); }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (view === "history" && invalidRange) return;
    const controller = new AbortController(); let ignore = false;
    setLoading(true); setError(false);
    const request = view === "history"
      ? inventoryHistoryApi.groups({ search: query, recorded_from: from, recorded_to: through, page, page_size: 25 }, controller.signal).then(result => { if (!ignore) { const last = Math.max(1, Math.ceil(result.total / result.page_size)); if (page > last) setPage(last); else setData(result); } })
      : inventoryHistoryApi.checks({ style: query, status: checkStatus, page: checkPage, page_size: 25 }, controller.signal).then(result => { if (!ignore) { const last = Math.max(1, Math.ceil(result.total / result.page_size)); if (checkPage > last) setCheckPage(last); else setChecks(result); } });
    request.catch(() => { if (!ignore) setError(true); }).finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; controller.abort(); };
  }, [view, query, from, through, page, checkPage, checkStatus, revision, invalidRange]);

  function clear() { setSearch(""); setQuery(""); setFrom(""); setThrough(""); setPage(1); setCheckPage(1); setCheckStatus("all"); }
  function close() {
    setSelected(null);
    if (requestedStyle) setParams(previous => { const next = new URLSearchParams(previous); next.delete("style"); next.delete("group"); return next; }, { replace: true });
  }
  function openCheck(check: InventoryCheck) { setSelected({ style: check.style, groupId: check.group_id || undefined, initialTab: "check", existingCheck: check }); }
  async function changeStatus(check: InventoryCheck, status: CheckStatus) {
    if (mutationPending.current || !check.can_complete) return;
    mutationPending.current = true; setUpdating(check.id); setFeedback("");
    try {
      await inventoryHistoryApi.updateCheck(check.id, { status });
      if (active.current) { setRevision(value => value + 1); setFeedback("Check status updated."); }
    } catch { if (active.current) setFeedback("The status could not be updated. Required work may still be pending, or your access may have changed."); }
    finally { mutationPending.current = false; if (active.current) setUpdating(null); }
  }

  return (
    <PC.Provider panelKey={panelKey} baseVisibility columnStyles={columnStyles} onColumnStyleChange={(id, patch) => setColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }))}>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 pb-3 text-xs text-dark-text">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <>
          {/* Controls render into the page: date range + Columns in the title row, search + Clear beside the tabs. */}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 empty:hidden">
            {view === "history" && inHeader(headerSlot, <FilterToolbar
              columns={<PC.MasterToolbar />}
              {...calendarDateFilters(from, through, (start, end) => { setFrom(start); setThrough(end); setPage(1); }, { allowAll: true })}
              refresh={{ onRefresh: () => setRevision(value => value + 1), disabled: loading }}
            />)}
            {/* Search and Clear sit on the right of the tab row. */}
            {inHeader(toolbarSlot, <div className="flex min-w-0 flex-wrap items-center justify-start gap-2">
            <label className="relative min-w-0 flex-[1_1_220px] sm:w-80 sm:flex-none">
              <span className="sr-only">Search style</span>
              <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
              <input type="search" maxLength={200} value={search} onChange={event => setSearch(event.target.value)} placeholder="Search style, e.g. 1415 or RM058260" className={`${control} w-full pl-8`} />
            </label>
            {view === "checks" && (
              <CustomDropdown ariaLabel="Check status" value={checkStatus} onChange={value => { setCheckStatus(value as typeof checkStatus); setCheckPage(1); }} options={[{ value: "all", label: "All checks" }, { value: "open", label: "Open checks" }, { value: "completed", label: "Completed checks" }]} />
            )}
            <button type="button" className={button} onClick={clear}>Clear</button>
            </div>)}
          </div>
          {view === "history" && (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-indigo-500/25 bg-indigo-500/5 px-4 py-3" aria-live="polite">
              <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2"><ColumnPill label="Recorded history" tone="indigo" maxWidthClass="max-w-full" />{summaryReady ? <><span><strong className="tabular-nums">{data.summary.styles.toLocaleString()}</strong> styles</span><span><strong className="tabular-nums">{data.summary.log_entries.toLocaleString()}</strong> variant log entries</span></> : invalidRange ? "Choose a valid recorded date range." : error ? "Recorded history is unavailable." : loading ? "Loading recorded history…" : "No recorded history available."}</span>
              <span className="min-w-0 text-dark-text2">Latest recorded date: <span className="font-semibold tabular-nums text-dark-text">{summaryReady ? day(data.summary.latest_recorded_date) || recorded(data.summary.latest_recorded_date) : loading && !invalidRange && !error ? "…" : "Unavailable"}</span></span>
            </div>
          )}

          {feedback && <p role="status" className="rounded-md border border-dark-border2 bg-dark-bg3 px-3 py-2">{feedback}</p>}
          {view === "history" && data?.source.status !== "connected" && data && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dark-border2 bg-dark-bg3 px-3 py-2">
              <span>{data.source.last_success_at ? "Showing saved history. The latest refresh is unavailable." : "Inventory history is not connected yet."}</span>
              <button type="button" className={linkButton} onClick={() => setParams(previous => { const next = new URLSearchParams(previous); next.set("tab", "sources"); next.delete("style"); next.delete("group"); return next; }, { replace: true })}>View sources</button>
            </div>
          )}

          {invalidRange && view === "history" ? <Message>The recorded start date must be on or before the end date.</Message>
            : loading ? <Loading label={view === "checks" ? "Loading assigned checks…" : undefined} />
            : error ? <Message retry={() => setRevision(value => value + 1)}>Inventory history is temporarily unavailable. Your saved records have not changed.</Message>
            : view === "history" ? data?.items.length ? <>
              <div role="region" aria-label="Recent inventory updates" tabIndex={0} className={tableRegion}>
                <ColorableTable id="InventoryHistoryTab-1"><table className="w-full min-w-[1100px] border-collapse text-xs">
                  <caption className="sr-only">Recent inventory updates grouped by style, recorded date and source</caption>
                  {/* Style first and recorded date last, as on Products. Optional sheet columns can be hidden from Columns. */}
                  <thead><tr><PC.Headers>{COLUMNS.map(([label, tone]) => <th key={label} scope="col" className={label === "Style" ? `${headerCell} ${stickyStyle} !z-30` : headerCell}><ColumnPill label={label} tone={tone} /></th>)}</PC.Headers></tr></thead>
                  <tbody>
                    {data.items.map(group => (
                      <tr key={group.id} className="group border-b border-dark-border/50 bg-dark-bg2 transition-colors duration-150 hover:bg-dark-bg3/50 last:border-0 h-10">
                        <PC.Cells rowId={group.id} sortValues={[group.style, group.reasons.join("; "), group.requested_by.join(", "), group.variant_count, group.operations.join(", "), (group.store_locations ?? []).join(", "), (group.results ?? []).join(", "), (group.batch_ids ?? []).join(", "), group.checks.length, group.recorded_date || group.recorded_date_raw]}>
                          <td className={`${centered} ${stickyStyle} z-10 whitespace-nowrap group-hover:bg-dark-bg3`}><button type="button" className={styleLink} disabled={!group.style} onClick={() => setSelected({ style: group.style, groupId: group.id, initialTab: "overview" })}>{group.style || "Unknown style"}<ExternalLink size={11} aria-hidden="true" className="shrink-0 opacity-70" /></button></td>
                          <td className={`${centered} min-w-60 max-w-lg whitespace-pre-wrap break-words`}>{group.reasons.map(recorded).join("; ") || "Unknown"}</td>
                          <td className={`${centered} min-w-28`}>{group.requested_by.map(recorded).join(", ") || "Unknown"}</td>
                          <td className={centered}>
                            {/* Reference format: count, net change, scope note. No tooltip. */}
                            <div className="flex flex-col items-center gap-1 whitespace-nowrap tabular-nums">
                              <span className="font-semibold text-dark-text">{group.variant_count.toLocaleString()} {group.variant_count === 1 ? "variant" : "variants"}</span>
                              <span className="text-dark-text2">Net change: {group.net_diff == null ? "Unknown" : `${group.net_diff > 0 ? "+" : ""}${group.net_diff}`}</span>
                              <span className="text-[11px] text-dark-text3">Only this source/date group</span>
                            </div>
                          </td>
                          <td className={centered}>{group.operations.map(recorded).join(", ") || "Unknown"}</td>
                          <td className={`${centered} min-w-40 break-words`}>{(group.store_locations ?? []).join("; ") || "Unknown"}</td>
                          <td className={centered}>{(group.results ?? []).join(", ") || "Unknown"}</td>
                          <td className={`${centered} break-all text-[11px]`}>{(group.batch_ids ?? []).join(", ") || "Unknown"}</td>
                          <td className={`${centered} min-w-36`}>
                            {group.checks.length ? group.checks.map(check => (
                              <button type="button" key={check.id} className={`${linkButton} ${pillClass(check.status === "completed" ? "emerald" : check.status === "in_progress" ? "sky" : check.status === "open" ? "amber" : "slate")} my-0.5 justify-center text-center`} onClick={() => openCheck(check)}>{check.assignee_name} · {statuses.find(status => status.key === check.status)?.label || statusLabel(check.status)}</button>
                            )) : <button type="button" disabled={!data.can_create_checks || !group.style} className={`${linkButton} ${pillClass("violet")}`} onClick={() => setSelected({ style: group.style, groupId: group.id, initialTab: "check" })}>Request a check</button>}
                          </td>
                          <td className={`${centered} whitespace-nowrap tabular-nums text-dark-text2`}>{day(group.recorded_date) || recorded(group.recorded_date_raw)}</td>
                        </PC.Cells>
                      </tr>
                    ))}
                  </tbody>
                </table></ColorableTable>
              </div>
              <Pagination page={data.page} pageSize={data.page_size} total={data.total} onChange={setPage} />
            </> : <Message>{query || from || through ? "No recorded updates match these filters." : "No inventory history has been imported yet."}</Message>
            : checks?.items.length ? <>
              <div role="region" aria-label="Assigned inventory checks" tabIndex={0} className={tableRegion}>
                <ColorableTable id="InventoryHistoryTab-2"><table className="w-full min-w-[880px] border-collapse text-xs">
                  <caption className="sr-only">Assigned inventory history checks</caption>
                  <thead><tr><HeadingCell tone="indigo">Style</HeadingCell><HeadingCell tone="amber">Check requested</HeadingCell><HeadingCell tone="teal">Assigned to</HeadingCell><HeadingCell tone="sky">Related section</HeadingCell><HeadingCell tone="violet">Status</HeadingCell></tr></thead>
                  <tbody>
                    {checks.items.map(check => (
                      <tr key={check.id} className="border-b border-dark-border/50 bg-dark-bg2 transition-colors duration-150 hover:bg-dark-bg3/50 last:border-0 h-10">
                        <td className={`${cell} text-center`}><button type="button" className={styleLink} onClick={() => openCheck(check)}>{check.style}</button></td>
                        <td className={`${cell} min-w-64 max-w-lg`}>
                          <button type="button" className={`${linkButton} text-left`} onClick={() => openCheck(check)}>{check.description}</button>
                          <div className="mt-0.5 text-dark-text2">{check.skus.length.toLocaleString()} affected variants</div>
                        </td>
                        <td className={`${cell} text-center`}>{check.assignee_name}</td>
                        <td className={`${cell} text-center`}>{check.destination_label}{check.origin_url && <div><SourceLink href={safeOrigin(check.origin_url)}>Originating work</SourceLink></div>}</td>
                        <td className={`${cell} text-center`}>
                          <select aria-label={`Status for ${check.description}`} value={check.status} disabled={!check.can_complete || updating !== null} className={control} onChange={event => changeStatus(check, event.target.value as CheckStatus)}>
                            {!statuses.some(status => status.key === check.status) && <option value={check.status}>{statusLabel(check.status)}</option>}
                            {statuses.map(status => <option key={status.key} value={status.key}>{status.label}</option>)}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></ColorableTable>
              </div>
              <Pagination page={checks.page} pageSize={checks.page_size} total={checks.total} onChange={setCheckPage} noun="checks" />
            </> : <Message>{query ? "No assigned checks match this style." : "No checks assigned. Open a recorded update to request one."}</Message>}
        </>
      </div>
      {selected && <InventoryStyleWorkspace key={`${selected.style}:${selected.groupId || ""}:${selected.existingCheck?.id || "new"}:${selected.initialTab}`} {...selected} origin={origin} onClose={close} onChanged={() => setRevision(value => value + 1)} />}
    </div>
    </PC.Provider>
  );
}
