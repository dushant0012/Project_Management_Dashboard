import { ProductTableView as ColorableTable } from "../table/ProductTableView";
import { FilterDropdown } from "../custom-pages/Filters";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, PackageX, RefreshCw, Search } from "lucide-react";
import { readOperationsLink } from "../../lib/operationsWorkspaceAccess";
import ColumnPill from "../ColumnPill";
import { Badge, calendarRangeError, ConnectionDiagnostics, control, date, input, moneyGroups, OpsTabs, Panel, type SourceDiagnostic } from "../operations/workspacePresentation";
import OosRecordWindow from "../oos/OosRecordWindow";
import OosVendorOverview from "../oos/OosVendorOverview";
import { OosWorkspaceSkeleton, WorkspaceConnectionsSkeleton } from "../loading/SopWorkspaceSkeletons";
import { oosWorkspaceApi, type OosDashboard, type OosFilters, type OosVendor } from "../../lib/oosWorkspaceApi";

const TABS = [{ key: "customers", label: "Customer work" }, { key: "vendors", label: "Vendor checks" }] as const;
const INITIAL: OosFilters = { q: "", channel: "", view: "all", history: "open", page: 1, page_size: 25 };
const CELL = "border-b border-dark-border px-3 py-3 text-center align-middle text-xs text-dark-text";
const IDENTITY = `${CELL} sticky left-0 z-10 whitespace-nowrap border-r bg-dark-bg2`;
const LINK = `${control} inline-flex items-center justify-center gap-1 font-bold text-indigo-700 dark:text-indigo-300 hover:underline`;
function cohortDates(days: number) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const end = new Date(`${today}T12:00:00Z`); end.setUTCDate(end.getUTCDate() - 1);
  const start = new Date(end); start.setUTCDate(start.getUTCDate() - days + 1);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

function VendorTable({ vendors, onOpen, onVendor }: { vendors: OosVendor[]; onOpen: (id: string, kind: "cases" | "investigations") => void; onVendor: (vendor: OosVendor) => void }) {
  return <div className="min-w-0 overflow-x-auto rounded-md border border-dark-border" role="region" tabIndex={0} aria-label="Vendor stock patterns"><ColorableTable id="OosWorkspace-1"><table className="w-full min-w-max text-xs"><thead><tr>
    <th scope="col" className={IDENTITY}><ColumnPill label="Vendor / stock issue rate" tone="indigo" /></th>
    <th scope="col" className={CELL}><ColumnPill label="Affected value / repeated items" tone="emerald" /></th>
    <th scope="col" className={CELL}><ColumnPill label="File received / applied / verified" tone="amber" /></th>
    <th scope="col" className={CELL}><ColumnPill label="Listings investigation" tone="violet" /></th>
  </tr></thead><tbody>{vendors.map(vendor => <tr key={vendor.vendor_key} className="hover:bg-dark-bg3/50 h-10">
    <td className={IDENTITY}><button type="button" onClick={() => onVendor(vendor)} className={`${LINK} max-w-56`}><span className="truncate" title={vendor.vendor_name}>{vendor.vendor_name}</span><ArrowUpRight size={12} className="shrink-0" aria-hidden="true" /></button><p className="mt-1 text-dark-text2" title={vendor.coverage}>{vendor.rate == null ? "Rate unknown" : `${vendor.rate.toFixed(1)}%`}{vendor.affected_units != null && vendor.ordered_units != null ? ` · ${vendor.affected_units} / ${vendor.ordered_units} units` : ""}</p>{vendor.previous_rate != null && <p className="mt-1 text-dark-text2">Previous period: {vendor.previous_rate.toFixed(1)}%</p>}{vendor.change_pp != null && <p className="mt-1 text-dark-text2">{vendor.change_pp > 0 ? "+" : ""}{vendor.change_pp.toFixed(1)} pp</p>}{vendor.low_volume && <Badge tone="warn">Low volume</Badge>}</td>
    <td className={CELL}><p className="font-semibold">{moneyGroups(vendor.affected_value_by_currency)}</p>{vendor.unpriced_lines > 0 && <p className="mt-1 text-amber-800 dark:text-amber-300">Partial value · {vendor.unpriced_lines} unpriced lines</p>}<p className="mt-1">{vendor.affected_orders == null ? "Affected orders not verified" : `${vendor.affected_orders} affected orders`}</p>{!!vendor.repeat_skus.length && <p className="mx-auto mt-1 max-w-64 truncate text-dark-text2" title={vendor.repeat_skus.map(sku => { const count = vendor.sku_counts?.find(item => item.sku === sku); return count ? `${sku}: ${count.orders} orders` : sku; }).join(", ")}>{vendor.repeat_skus.join(", ")}</p>}</td>
    <td className={CELL}>{vendor.file_received_at ? date(vendor.file_received_at) : <span className="text-dark-text2">Not verified</span>}{vendor.applied_at && <p className="mt-1 text-dark-text2">Applied {date(vendor.applied_at)}</p>}{vendor.verified_at && <p className="mt-1 text-dark-text2">Verified {date(vendor.verified_at)}</p>}</td>
    <td className={CELL}>{vendor.investigation_id ? <button type="button" className={LINK} onClick={() => onOpen(vendor.investigation_id!, "investigations")}>{vendor.investigation_status?.replaceAll("_", " ") || "Open investigation"}<ArrowUpRight size={12} aria-hidden="true" /></button> : <span className="text-dark-text2">No linked investigation</span>}{vendor.owner_name && <p className="mt-1 text-dark-text2">{vendor.owner_name}</p>}{!!vendor.investigations?.length && <button type="button" onClick={() => onVendor(vendor)} className={`${control} mt-1 block w-full text-indigo-700 dark:text-indigo-300 hover:underline`}>{vendor.investigations.length} investigation{vendor.investigations.length === 1 ? "" : "s"} · history</button>}</td>
  </tr>)}</tbody></table></ColorableTable>{!vendors.length && <p className="p-6 text-center text-xs text-dark-text2">No vendor evidence for this period.</p>}</div>;
}

export default function OosWorkspace({ canEdit, canSync = canEdit }: { canEdit: boolean; canSync?: boolean }) {
  const tabsId = useId();
  const [tab, setTab] = useState<"customers" | "vendors">("customers"); const [filters, setFilters] = useState<OosFilters>(INITIAL); const [search, setSearch] = useState("");
  const [period, setPeriod] = useState("7"); const initialCohort = useMemo(() => cohortDates(7), []); const [range, setRange] = useState(initialCohort);
  const [data, setData] = useState<OosDashboard | null>(null); const [error, setError] = useState(""); const [loading, setLoading] = useState(true); const [syncing, setSyncing] = useState(false); const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<{ id: string; kind: "cases" | "investigations" } | null>(() => { const link = readOperationsLink(window.location.search); return link?.section === "oos_workspace" && link.kind !== "work" ? { id: link.id, kind: link.kind } : null; });
  const [selectedVendor, setSelectedVendor] = useState<{ vendor: OosVendor; cohort: OosDashboard["cohort"] }>();
  const syncLock = useRef(false);
  const shownScope = useRef("");
  const [syncMessage, setSyncMessage] = useState("");
  const alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const reload = useCallback(() => setRefresh(value => value + 1), []);
  const rangeError = calendarRangeError(range.start, range.end, true);
  const rangeValid = !rangeError;
  useEffect(() => { const timer = window.setTimeout(() => setFilters(value => value.q === search.trim() ? value : { ...value, q: search.trim(), page: 1 }), 250); return () => window.clearTimeout(timer); }, [search]);
  useEffect(() => {
    if (!rangeValid) { setData(null); setLoading(false); return; }
    // Only a new scope blanks the view; a background refresh keeps the current rows on screen.
    const scope = JSON.stringify([filters, range.start, range.end]);
    if (scope !== shownScope.current) { setData(null); shownScope.current = scope; }
    const abort = new AbortController(); setLoading(true); setError("");
    void oosWorkspaceApi.cases({ ...filters, start: range.start, end: range.end }, abort.signal).then(value => { if (abort.signal.aborted) return; const last = Math.max(1, Math.ceil(value.total / filters.page_size)); if (filters.page > last) { setFilters(previous => ({ ...previous, page: last })); return; } setData(value); }).catch(reason => { if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load Out of Stock work"); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [filters, range.start, range.end, rangeValid, refresh]);
  // Background refresh at most once a minute (poll or focus), never on every click back into the window.
  useEffect(() => { let last = Date.now(); const visible = () => { if (document.visibilityState === "visible" && Date.now() - last >= 60_000) { last = Date.now(); reload(); } }; const timer = window.setInterval(visible, 60_000); window.addEventListener("focus", visible); return () => { window.clearInterval(timer); window.removeEventListener("focus", visible); }; }, [reload]);
  const filter = (update: Partial<OosFilters>) => setFilters(value => ({ ...value, ...update, page: 1 }));
  const clear = () => { setSearch(""); setFilters(INITIAL); };
  const open = useCallback((id: string, kind: "cases" | "investigations") => { setSelected({ id, kind }); const url = new URL(window.location.href); url.searchParams.delete("oos_case"); url.searchParams.delete("oos_investigation"); url.searchParams.set(kind === "cases" ? "oos_case" : "oos_investigation", id); window.history.replaceState(window.history.state, "", url); }, []);
  const close = useCallback(() => { setSelected(null); const url = new URL(window.location.href); url.searchParams.delete("oos_case"); url.searchParams.delete("oos_investigation"); window.history.replaceState(window.history.state, "", url); }, []);
  const sync = async () => {
    if (!canEdit || !canSync || syncLock.current || !alive.current) return;
    syncLock.current = true; setSyncing(true); setError(""); setSyncMessage("");
    try {
      const result = await oosWorkspaceApi.sync();
      if (alive.current) { setSyncMessage(result.message || "Source check requested. Results update after the check finishes."); reload(); }
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : "Source refresh failed");
    } finally {
      syncLock.current = false;
      if (alive.current) setSyncing(false);
    }
  };
  const summary = rangeValid ? data?.summary : undefined; const pages = Math.max(1, Math.ceil((data?.total || 0) / filters.page_size));
  const automationCoverage = ["victor", "selection"].every(key => data?.health.some(source => source.source === key && source.status === "connected"));
  return <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-dark-bg">
    <header className="shrink-0 space-y-3 border-b border-dark-border px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="flex items-center gap-2 text-base font-bold text-dark-text"><PackageX size={18} aria-hidden="true" />Customers and vendor checks</h3><div className="flex max-w-full flex-wrap items-center gap-2">
        <div className="flex items-center gap-0.5 rounded-lg border border-dark-border bg-dark-bg2 p-0.5" role="group" aria-label="Vendor reporting period">{["7", "30", "90"].map(days => <button key={days} type="button" aria-pressed={period === days} onClick={() => { setPeriod(days); setRange(cohortDates(Number(days))); }} className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-semibold transition-colors duration-150 ${period === days ? "bg-indigo-500/10 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200" : "text-dark-text3 hover:text-dark-text2"}`}>{days}D</button>)}</div>
        <button type="button" onClick={reload} disabled={loading || syncing} aria-label="Reload Out of Stock data" className={`${control} btn-secondary`}><RefreshCw size={13} aria-hidden="true" /></button>{canEdit && canSync && <button type="button" onClick={() => void sync()} disabled={syncing} className={`${control} btn-secondary inline-flex items-center gap-2 text-xs`}><RefreshCw size={13} className={syncing ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden="true" />{syncing ? "Syncing…" : "Sync sources"}</button>}
      </div></div>
      <div className="flex flex-wrap items-center justify-between gap-3"><OpsTabs id={tabsId} panelId={`${tabsId}-panel`} tabs={TABS} active={tab} onChange={setTab} label="Out of Stock sections" /><div className="flex min-w-0 flex-wrap items-center gap-2"><label className="relative min-w-[12rem] flex-1"><span className="sr-only">Search Out of Stock cases</span><Search size={14} className="absolute left-3 top-2.5 text-dark-text2" aria-hidden="true" /><input type="search" maxLength={200} value={search} onChange={event => setSearch(event.target.value)} placeholder="Search order, vendor, style…" className={`${input} !pl-9 text-xs`} /></label><FilterDropdown aria-label="Out of Stock channel" value={filters.channel} onChange={event => filter({ channel: event.target.value })} className={`${input} !w-auto text-xs`}><option value="">All channels</option><option value="retail">Retail</option><option value="wholesale">Wholesale</option>{data?.channels.map(channel => <option key={channel} value={channel}>{channel}</option>)}</FilterDropdown><button type="button" onClick={clear} className={`${control} btn-secondary text-xs`}>Clear</button></div></div>
    </header>
    <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4 custom-scrollbar" aria-busy={loading}>
      {syncMessage && <p role="status" className="text-xs text-dark-text2">{syncMessage}</p>}
      {!rangeValid && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{rangeError}</p>}
      {error && <p role="alert" className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-800 dark:text-rose-300">{error}<button type="button" onClick={reload} className={`${control} ml-2 underline`}>Retry</button></p>}
      {loading && !data && !error && rangeValid && <OosWorkspaceSkeleton tab={tab} />}
      {summary && tab === "customers" && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{[
        { key: "all", title: "Open customer cases", value: summary.open_cases, detail: `${moneyGroups(summary.affected_value_by_currency)} affected item value` },
        { key: "overdue", title: "Overdue next actions", value: summary.unconfigured_deadlines === summary.open_cases && summary.open_cases > 0 ? null : summary.overdue, detail: `${summary.overdue_staff} staff · ${summary.overdue_customer} follow-ups` },
        { key: "choices", title: "Choices awaiting action", value: summary.choices, detail: "Stock recheck before committing" },
        { key: "failures", title: "Automation failures", value: automationCoverage ? summary.automation_failures : null, detail: "Email / selection write-back" },
      ].map(card => <button key={card.key} type="button" aria-pressed={filters.view === card.key} onClick={() => filter({ view: card.key, history: "open" })} className={`${control} min-w-0 border p-3 text-left ${filters.view === card.key ? "border-indigo-500/50 bg-indigo-500/10" : "border-dark-border bg-dark-bg2 hover:bg-dark-bg3"}`}><span className="block text-xs font-bold text-dark-text2">{card.title}</span><strong className="mt-2 block text-2xl tabular-nums text-dark-text">{card.value == null ? "Not checked" : card.value.toLocaleString()}</strong><span className="mt-1 block text-[11px] text-dark-text2">{card.detail}</span></button>)}</div>}
      {data && rangeValid && <section className="min-w-0 space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-bold text-dark-text">Vendor checks · {date(data.cohort.start)} – {date(data.cohort.end)}</h4></div><VendorTable vendors={data.vendors} onOpen={open} onVendor={vendor => setSelectedVendor({ vendor, cohort: data.cohort })} /></section>}
      {data && rangeValid && tab === "customers" && <section className="min-w-0 space-y-3"><h4 className="text-sm font-bold text-dark-text">Customer work · {data.total.toLocaleString()} cases</h4><div className="min-w-0 overflow-x-auto rounded-md border border-dark-border" role="region" tabIndex={0} aria-label="Out of Stock customer cases"><ColorableTable id="OosWorkspace-2"><table className="w-full min-w-max text-xs"><thead><tr>
        <th scope="col" className={IDENTITY}><ColumnPill label="Order / channel" tone="indigo" /></th><th scope="col" className={CELL}><ColumnPill label="Unavailable item" tone="violet" /></th><th scope="col" className={CELL}><ColumnPill label="Stage / next action" tone="amber" /></th><th scope="col" className={CELL}><ColumnPill label="Owner / due" tone="teal" /></th><th scope="col" className={CELL}><ColumnPill label="Affected value" tone="emerald" /></th>
      </tr></thead><tbody>{data.cases.map(item => <tr key={item.id} className="hover:bg-dark-bg3/50 h-10">
        <td className={IDENTITY}><button type="button" onClick={() => open(item.id, "cases")} className={`${LINK} max-w-48`}><span className="truncate" title={item.order_number}>{item.order_number}</span><ArrowUpRight size={12} className="shrink-0" aria-hidden="true" /></button><p className="mt-1 text-[11px] text-dark-text2">{item.channel}</p>{item.customer_name && <p className="mx-auto mt-1 max-w-40 truncate text-dark-text2" title={item.customer_name}>{item.customer_name}</p>}</td>
        <td className={`${CELL} w-56 min-w-56`}><p className="truncate font-semibold" title={item.lines.map(line => line.sku).join(", ")}>{item.lines[0]?.sku || "Item needs mapping"}</p>{(item.lines[0]?.color || item.lines[0]?.size) && <p className="mt-1 text-dark-text2">{[item.lines[0].color, item.lines[0].size].filter(Boolean).join(" · ")}</p>}{item.lines[0]?.vendor_name && <p className="mt-1 text-dark-text2">{item.lines[0].vendor_name}</p>}{item.lines[0]?.affected_quantity != null && <p className="mt-1 text-dark-text2">{item.lines[0].affected_quantity} affected units</p>}{item.lines.length > 1 && <p className="mt-1 text-dark-text2">+ {item.lines.length - 1} more lines</p>}</td>
        <td className={`${CELL} w-72 min-w-72`}><Badge tone={item.stage === "attention" ? "warn" : item.stage === "completed" ? "good" : "neutral"}>{item.stage_label}</Badge><p className="mt-1.5 text-xs">{item.next_action}</p></td>
        <td className={CELL}>{item.owner_name || "Unassigned"}{item.open_task_count > 0 && <p className="mt-1 text-dark-text2">{item.open_task_count} open tasks</p>}{item.due_at && <p className={item.overdue ? "font-bold text-rose-700 dark:text-rose-300" : ""}>{date(item.due_at)}</p>}{item.overdue && <p className="mt-1 font-semibold text-rose-700 dark:text-rose-300">{Math.max(1, Math.floor(item.overdue_hours))}h overdue</p>}</td>
        <td className={CELL}><button type="button" onClick={() => open(item.id, "cases")} className={LINK}>{moneyGroups(item.affected_value_by_currency)}<ArrowUpRight size={12} aria-hidden="true" /></button>{item.unpriced_lines > 0 && <p className="mt-1 text-dark-text2">{item.unpriced_lines} unpriced lines</p>}</td>
      </tr>)}</tbody></table></ColorableTable>{!data.cases.length && <p className="p-8 text-center text-xs text-dark-text2">No cases match these filters.</p>}</div><div className="flex items-center justify-between gap-3 text-xs text-dark-text2"><span>{data.total.toLocaleString()} cases</span><div className="flex items-center gap-3"><button type="button" aria-label="Previous cases page" disabled={loading || filters.page <= 1} onClick={() => setFilters(value => ({ ...value, page: value.page - 1 }))} className={`${control} btn-secondary`}><ChevronLeft size={16} /></button><span>Page {filters.page} of {pages}</span><button type="button" aria-label="Next cases page" disabled={loading || filters.page >= pages} onClick={() => setFilters(value => ({ ...value, page: value.page + 1 }))} className={`${control} btn-secondary`}><ChevronRight size={16} /></button></div></div></section>}
    </div>
    {selected && <OosRecordWindow key={`${selected.kind}-${selected.id}`} recordId={selected.id} kind={selected.kind} cohort={rangeValid ? range : undefined} canEdit={canEdit} onClose={close} onSaved={reload} onOpen={open} />}
    {selectedVendor && <OosVendorOverview vendor={data?.vendors.find(vendor => vendor.vendor_key === selectedVendor.vendor.vendor_key) || selectedVendor.vendor} cohort={selectedVendor.cohort} onClose={() => setSelectedVendor(undefined)} onOpen={id => { setSelectedVendor(undefined); open(id, "investigations"); }} />}
  </div>;
}

export function OosConnections() {
  const [sources, setSources] = useState<SourceDiagnostic[] | null>(null); const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh(value => value + 1), []);
  useEffect(() => {
    const abort = new AbortController(); setSources(null); setError("");
    void oosWorkspaceApi.connections(abort.signal).then(result => { if (!abort.signal.aborted) setSources(result.sources); }).catch(reason => { if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load OOS sources"); });
    return () => abort.abort();
  }, [refresh]);
  useEffect(() => {
    const visible = () => { if (document.visibilityState === "visible") reload(); };
    const timer = window.setInterval(visible, 60_000); window.addEventListener("focus", visible);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", visible); };
  }, [reload]);
  const relationships: Record<string, string> = {
    retail_sheet: "Out-of-stock row → canonical customer case → linked Freshdesk ticket",
    wholesale_sheet: "WDO, KOS, IA/IM and WDO–Faire rows → canonical customer cases",
    freshdesk: "Customer reply → explicit choice evidence → follow-up work",
    victor: "Send attempt → provider result → failure or delivery evidence",
    selection: "Explicit selection → customer case → write-back acknowledgement",
    faire: "Originating order → unavailable quantities → resolution evidence",
    shipstation: "Replacement shipment → fulfillment and tracking evidence",
    inventory_readback: "Vendor → linked investigation → source file, batches and scoped read-back",
  };
  return <section className="space-y-3"><div className="flex items-center justify-between gap-3"><h3 className="text-sm font-bold text-dark-text">Out of Stock</h3><button type="button" onClick={reload} className={`${control} btn-secondary text-xs`} disabled={sources === null && !error}>Reload diagnostics</button></div>{error ? <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{error}<button type="button" onClick={reload} className={`${control} ml-2 underline`}>Retry</button></p> : sources === null ? <WorkspaceConnectionsSkeleton /> : <><ConnectionDiagnostics sources={sources.map(source => ({ ...source, relationship: relationships[source.source] || (source.source.startsWith("shopify_") ? "Store and source order → unavailable line → value and resolution evidence" : undefined) }))} /><Panel title="Linked vendor work"><p className="text-xs text-dark-text2">Customer case → vendor and issue scope → Listings investigation → original file and verification evidence.</p><p className="mt-2 text-xs text-dark-text2">Automated inventory file, batch and scoped read-back evidence is not connected. Staff findings remain separate from source verification; customer cases and investigations close independently.</p></Panel></>}</section>;
}
