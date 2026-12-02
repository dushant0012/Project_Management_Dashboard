import { FilterDropdown } from "../custom-pages/Filters";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { readOperationsLink } from "../../lib/operationsWorkspaceAccess";
import { ChevronLeft, ChevronRight, RefreshCw, Search } from "lucide-react";
import { marketplaceWorkspaceApi as api, type MarketplaceConnection, type MarketplaceFinance, type MarketplaceOverview, type MarketplaceView } from "../../lib/marketplaceWorkspaceApi";
import { PanelColumnControls as PC } from "../panelColumns/PanelColumnControls";
import { Badge, ConnectionDiagnostics, OpsTabs, Panel, control, input, sectionTitle } from "../operations/workspacePresentation";
import { MarketplaceChannelTable, MarketplaceFinanceTable, MarketplaceWorkTable } from "../marketplaces/MarketplaceTables";
import MarketplaceRecordWindow from "../marketplaces/MarketplaceRecordWindow";
import { MarketplaceWorkspaceSkeleton, WorkspaceConnectionsSkeleton } from "../loading/SopWorkspaceSkeletons";
import { marketplaceCheckComplete, marketplaceConnectionStatus, marketplaceDate, marketplaceDateRangeError, marketplaceIsoDay, marketplaceMoney } from "../marketplaces/marketplacePresentation";

const tabs = [{ key: "health", label: "Marketplace health" }, { key: "finance", label: "Sales & payouts" }] as const;
type Tab = typeof tabs[number]["key"];
const button = `${control} inline-flex items-center justify-center gap-1.5 border border-dark-border bg-dark-bg2 px-3 text-xs font-bold text-dark-text hover:bg-dark-bg3`;
function businessValue(finance: MarketplaceFinance, key: "net_sales_minor" | "contribution_minor") {
  return finance.by_currency.map(row => marketplaceMoney(row[key], row.currency)).join(" · ") || "Not verified";
}
function Payout({ finance }: { finance: MarketplaceFinance }) {
  const payout = finance.next_payout;
  return payout ? <span>{marketplaceMoney(payout.amount_minor, payout.currency)}<span className="mt-1 block text-xs text-dark-text3">{payout.channel} · {marketplaceDate(payout.due_at)} · {payout.status.replaceAll("_", " ")}</span></span> : <span>Not connected</span>;
}
function BusinessPulse({ finance, weekly }: { finance: MarketplaceFinance; weekly: boolean }) {
  const comparisons = finance.by_currency.filter(row => row.change_percent != null);
  return <Panel title={weekly ? "Weekly business pulse" : "Business pulse · selected period"}><dl className="divide-y divide-dark-border text-sm">
    <div className="flex flex-wrap justify-between gap-3 py-3"><dt className="text-dark-text2">Net sales</dt><dd className="font-semibold text-dark-text">{businessValue(finance, "net_sales_minor")}</dd></div>
    <div className="flex flex-wrap justify-between gap-3 py-3"><dt className="text-dark-text2">Versus comparable period</dt><dd className="font-semibold text-dark-text">{comparisons.length ? comparisons.map(row => `${row.currency} ${(row.change_percent ?? 0) > 0 ? "+" : ""}${row.change_percent?.toFixed(1)}%`).join(" · ") : "Not verified"}</dd></div>
    <div className="flex flex-wrap justify-between gap-3 py-3"><dt className="text-dark-text2">Contribution</dt><dd className="font-semibold text-dark-text">{businessValue(finance, "contribution_minor")}</dd></div>
    <div className="flex justify-between gap-3 py-3"><dt className="text-dark-text2">Catalog batches open</dt><dd className="font-semibold text-dark-text">{finance.catalog_open ?? "Not verified"}</dd></div>
    <div className="flex justify-between gap-3 py-3"><dt className="text-dark-text2">Verified products</dt><dd className="font-semibold text-dark-text">{finance.verified_products != null && finance.requested_products != null ? `${finance.verified_products} / ${finance.requested_products}` : "Not verified"}</dd></div>
    <div className="flex flex-wrap justify-between gap-3 py-3"><dt className="text-dark-text2">Next payout</dt><dd className="text-right font-semibold text-dark-text"><Payout finance={finance} /></dd></div>
  </dl></Panel>;
}

export function MarketplaceConnections() {
  const [connections, setConnections] = useState<MarketplaceConnection[] | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    void api.connections(controller.signal).then(data => { if (!controller.signal.aborted) setConnections(data.connections); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load connections."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => { const visible = () => { if (document.visibilityState === "visible") refresh(); }; const timer = window.setInterval(visible, 60_000); window.addEventListener("focus", visible); return () => { window.clearInterval(timer); window.removeEventListener("focus", visible); }; }, [refresh]);
  useEffect(() => {
    const expiry = Math.min(...(connections || []).map(source => Date.parse(source.expires_at || "")).filter(value => Number.isFinite(value) && value > Date.now()));
    if (!Number.isFinite(expiry)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, expiry - Date.now() + 1));
    return () => window.clearTimeout(timer);
  }, [connections, now]);
  return <div className="space-y-3" aria-busy={loading}><div className="flex justify-end"><button className={button} disabled={loading} onClick={refresh}><RefreshCw size={14} />Reload connections</button></div>{error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p> : connections === null ? <WorkspaceConnectionsSkeleton /> : <ConnectionDiagnostics sources={connections.map(source => ({ source: source.id, title: source.name, status: marketplaceConnectionStatus(source), message: source.message, relationship: `${source.coverage_complete ? "Required evidence coverage complete" : "Evidence coverage incomplete"}${source.checked_at ? ` · Checked ${marketplaceDate(source.checked_at)}` : " · No dated evidence"}`, last_attempt_at: source.last_attempt_at, last_success_at: source.last_success_at, record_count: source.records_count, used_in: source.used_in }))} />}</div>;
}

export default function MarketplaceWorkspace({ canEdit, canVerify = false, canSync = canEdit }: { canEdit: boolean; canVerify?: boolean; canSync?: boolean }) {
  const tabsId = useId();
  const [tab, setTab] = useState<Tab>("health");
  const [channel, setChannel] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<MarketplaceView>("all");
  const [preset, setPreset] = useState("7");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(4);
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ scope: string; value: MarketplaceOverview } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const syncLock = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [selected, setSelected] = useState(() => {
    const link = readOperationsLink(window.location.search);
    return link?.section === "marketplace_workspace" ? link.id : null;
  });
  const requestScope = JSON.stringify({ channel, query, view, tab, start, end, page, pageSize });
  const data = snapshot?.scope === requestScope ? snapshot.value : null;
  const [evidenceNow, setEvidenceNow] = useState(Date.now);
  useEffect(() => {
    const nextExpiry = Math.min(...(data?.channels.flatMap(item => [item.shipping, item.inventory, item.health]) || [])
      .map(check => Date.parse(check.expires_at || "")).filter(value => Number.isFinite(value) && value > Date.now()));
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setEvidenceNow(Date.now()), Math.min(2_147_483_647, nextExpiry - Date.now() + 1));
    return () => window.clearTimeout(timer);
  }, [data, evidenceNow]);
  useEffect(() => { const timer = window.setTimeout(() => setQuery(search.trim()), 250); return () => window.clearTimeout(timer); }, [search]);
  useEffect(() => {
    const controller = new AbortController();
    const rangeError = marketplaceDateRangeError(start, end);
    if (rangeError) { setLoading(false); setError(rangeError); return; }
    setLoading(true); setError("");
    void api.overview({ channel, q: query, view: tab === "finance" ? "finance" : view, start, end, page, page_size: pageSize }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(result.work.total / result.work.page_size));
        if (page > lastPage) { setPage(lastPage); return; }
        setSnapshot({ scope: requestScope, value: result });
      })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load marketplaces."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [channel, query, view, tab, start, end, page, pageSize, revision, requestScope]);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => { const visible = () => { if (document.visibilityState === "visible") refresh(); }; const timer = window.setInterval(visible, 60_000); window.addEventListener("focus", visible); return () => { window.clearInterval(timer); window.removeEventListener("focus", visible); }; }, [refresh]);
  const openRecord = useCallback((id: string) => { setSelected(id); const url = new URL(window.location.href); url.searchParams.set("marketplace_work", id); window.history.replaceState(window.history.state, "", url); }, []);
  const closeRecord = useCallback(() => { setSelected(null); const url = new URL(window.location.href); url.searchParams.delete("marketplace_work"); window.history.replaceState(window.history.state, "", url); }, []);
  const selectChannel = useCallback((value: string) => { setChannel(value); setPage(1); }, []);
  function clear() { setChannel(""); setSearch(""); setQuery(""); setView("all"); setPage(1); }
  function choosePreset(value: string) { setPreset(value); setPage(1); if (value === "custom") return; setStart(value === "7" ? "" : marketplaceIsoDay(Number(value) - 1)); setEnd(value === "7" ? "" : marketplaceIsoDay()); }
  async function sync() {
    if (syncLock.current || !canEdit || !canSync || !alive.current) return;
    syncLock.current = true;
    setSyncing(true); setSyncMessage("");
    try { await api.sync(); if (alive.current) { setSyncMessage("Refresh requested. Source checks continue in the background."); refresh(); } }
    catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : "Refresh could not start."); }
    finally { syncLock.current = false; if (alive.current) setSyncing(false); }
  }
  const workRows = data?.work.rows || [];
  const cards = data ? [
    { label: "Overdue shipments", value: data.channels.length && data.channels.every(item => marketplaceCheckComplete(item.shipping)) ? data.summary.overdue_shipments : null, known: data.summary.known_overdue_shipments, key: "orders" as MarketplaceView },
    { label: "Inventory mismatches", value: data.channels.length && data.channels.every(item => marketplaceCheckComplete(item.inventory)) ? data.summary.inventory_mismatches : null, known: data.summary.known_inventory_mismatches, key: "inventory" as MarketplaceView },
    { label: "Actions due today", value: data.summary.actions_due_today, key: "today" as MarketplaceView },
    { label: "Account health unknown", value: data.channels.filter(item => !marketplaceCheckComplete(item.health)).length, key: "health_unknown" as MarketplaceView },
  ] : [];
  return <PC.Provider key={tab} panelKey={`tdo_sop.marketplaces_${tab}`} baseVisibility allowCustom={false}><div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-dark-bg text-dark-text" aria-label="Marketplace overview">
    <header className="shrink-0 space-y-3 border-b border-dark-border px-4 py-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3"><h3 className="text-base font-bold">Marketplace overview</h3><div className="flex max-w-full flex-wrap items-center justify-end gap-2">
        <FilterDropdown aria-label="Sales date preset" className={`${input} !w-auto text-xs`} value={preset} onChange={event => choosePreset(event.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="custom">Custom dates</option></FilterDropdown>
        {preset === "custom" && <><input aria-label="Sales start date" type="date" className={`${input} !w-auto text-xs`} value={start} onChange={event => { setStart(event.target.value); setPage(1); }} /><input aria-label="Sales end date" type="date" className={`${input} !w-auto text-xs`} value={end} onChange={event => { setEnd(event.target.value); setPage(1); }} /></>}
        <PC.Toolbar /><button type="button" className={button} disabled={loading || syncing} onClick={refresh} aria-label="Reload marketplace data"><RefreshCw size={14} className={loading ? "animate-spin motion-reduce:animate-none" : ""} /></button>{canEdit && canSync && <button className={button} disabled={syncing} onClick={() => void sync()}>Check sources</button>}
      </div></div>
      <div className="flex flex-wrap items-center justify-between gap-3"><OpsTabs id={tabsId} panelId={`${tabsId}-panel`} tabs={tabs} active={tab} onChange={value => { setTab(value); setPage(1); }} label="Marketplace sections" /><div className="flex max-w-full flex-wrap items-center gap-2"><div className="relative min-w-0 flex-1"><Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text3" /><input aria-label="Search marketplace work" className={`${input} !pl-9 text-xs sm:w-64`} placeholder="Search issue, order or SKU…" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} /></div><FilterDropdown aria-label="Marketplace" className={`${input} !w-auto text-xs`} value={channel} onChange={event => selectChannel(event.target.value)}><option value="">All marketplaces</option>{["Amazon", "Walmart", "eBay", "Etsy"].map(name => <option key={name}>{name}</option>)}</FilterDropdown><button className={button} onClick={clear}>Clear</button></div></div>
    </header>
    <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden p-4" aria-busy={loading}>
      {error && <p role="alert" className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-800 dark:text-rose-300">{error}</p>}
      {syncMessage && <p role="status" className="text-xs text-dark-text2">{syncMessage}</p>}
      {loading && !data && !error && <MarketplaceWorkspaceSkeleton tab={tab} />}
      {data && !error && <>
        {tab === "health" ? <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{cards.map(card => <button key={card.key} aria-pressed={view === card.key} className={`${control} min-w-0 border ${view === card.key ? "border-indigo-500 ring-1 ring-indigo-500" : "border-dark-border"} bg-dark-bg2 p-4 text-left hover:bg-dark-bg3`} onClick={() => { setView(value => value === card.key ? "all" : card.key); setPage(1); }}><span className="text-xs font-semibold text-dark-text2">{card.label}</span><strong className={`mt-2 block font-bold tabular-nums ${card.value == null ? "text-lg text-dark-text2" : "text-2xl"}`}>{card.value ?? (card.known ? `${card.known}+` : "Not checked")}</strong>{card.key === "today" && (data.summary.overdue_actions > 0 || (data.summary.upcoming_actions ?? 0) > 0) && <span className="mt-1 block text-[11px] text-dark-text3">{[data.summary.overdue_actions > 0 ? `${data.summary.overdue_actions} overdue` : "", (data.summary.upcoming_actions ?? 0) > 0 ? `${data.summary.upcoming_actions} upcoming` : ""].filter(Boolean).join(" · ")}</span>}</button>)}</div>
          <MarketplaceChannelTable channels={data.channels} onSelect={selectChannel} />
        </> : <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{[{ label: "Net sales", value: businessValue(data.finance, "net_sales_minor") }, { label: "Orders", value: data.finance.by_currency.length && data.finance.by_currency.every(row => row.orders_count != null) ? data.finance.by_currency.reduce((total, row) => total + (row.orders_count ?? 0), 0).toLocaleString() : "Not verified" }, { label: "Contribution", value: businessValue(data.finance, "contribution_minor") }, { label: "Next expected payout", value: <Payout finance={data.finance} /> }].map(card => <div key={card.label} className="min-w-0 rounded-md border border-dark-border bg-dark-bg2 p-4"><span className="text-xs font-semibold text-dark-text2">{card.label}</span><strong className="mt-2 block break-words text-lg font-bold">{card.value}</strong></div>)}</div>
          <MarketplaceFinanceTable rows={data.finance.channels} onSelect={selectChannel} />
        </>}
        <div className={`grid min-w-0 gap-4 ${tab === "health" ? "xl:grid-cols-[minmax(0,1.7fr)_minmax(270px,1fr)]" : ""}`}>
          <PC.Provider panelKey={`tdo_sop.marketplaces_work_${tab}`} allowCustom={false}><section className="min-w-0 space-y-3 rounded-md border border-dark-border bg-dark-bg2 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className={sectionTitle}>{tab === "finance" ? "Payouts and disputes" : "Priority work"}</h4><span className="text-xs text-dark-text3">{data.work.total} results</span></div>
            {tab === "health" && <div className="flex flex-wrap items-center justify-end gap-2"><div className="flex flex-wrap gap-2">{data.summary.overdue_actions > 0 && <Badge tone="bad">{data.summary.overdue_actions} overdue actions</Badge>}{data.summary.unknown_deadlines > 0 && <Badge>{data.summary.unknown_deadlines} need a deadline</Badge>}</div></div>}
            <MarketplaceWorkTable rows={workRows} onOpen={openRecord} />
            <div className="flex flex-wrap items-center justify-between gap-2"><button className={button} disabled={pageSize === 50} onClick={() => { setPageSize(50); setPage(1); }}>View all</button><div className="flex items-center gap-2"><button className={button} aria-label="Previous work page" disabled={page <= 1 || loading} onClick={() => setPage(value => value - 1)}><ChevronLeft size={14} /></button><span className="text-xs text-dark-text3">Page {data.work.page} of {Math.max(1, Math.ceil(data.work.total / data.work.page_size))}</span><button className={button} aria-label="Next work page" disabled={page * pageSize >= data.work.total || loading} onClick={() => setPage(value => value + 1)}><ChevronRight size={14} /></button></div></div>
          </section></PC.Provider>
          {tab === "health" && <BusinessPulse finance={data.finance} weekly={preset === "7"} />}
        </div>
      </>}
    </div>
    {selected && <MarketplaceRecordWindow key={selected} id={selected} canEdit={canEdit} canVerify={canVerify && Boolean(data?.can_verify)} assignees={data?.assignees || []} route={data?.channels.find(item => item.name === data.work.rows.find(row => row.id === selected)?.channel)?.route} onClose={closeRecord} onSaved={refresh} />}
  </div></PC.Provider>;
}
