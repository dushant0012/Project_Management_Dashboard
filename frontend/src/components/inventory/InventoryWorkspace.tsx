import { DialogAppearanceContext } from "../ui/DialogAppearance";
import { OrdersToolbar } from "../orders/OrdersToolbar";
import { InventoryTooltips } from "./InventoryTooltips";
import { InventorySelect } from "./InventorySelect";
import { InventoryWorkspaceSkeleton } from "../loading/SopWorkspaceSkeletons";
import { InventoryCustomization, inventoryDefaultTools, inventoryTabLabels } from "./InventoryCustomization";
import { InventoryTableContext, type InventoryView } from "./InventoryTable";
import { InventoryViewControls, useInventoryViewConfig } from "./InventoryViewControls";
import { DataWorkspaceConnections } from "../data-workspace/DataWorkspaceConnections";
import { CustomizeViewButton } from "../custom-pages/Filters";
import type { ComponentProps } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ClipboardCheck, RefreshCw, Search, Settings2, X } from "lucide-react";
import { inventoryApi, inventoryStages, type InventoryAvailability as AvailabilityData, type InventoryFilters, type InventoryIssue, type InventorySummary as SummaryData, type InventoryVendor } from "../../lib/inventoryWorkspaceApi";
import type { OosCase } from "../../lib/oosWorkspaceApi";
import ReturnRecordWindow from "../returns/ReturnRecordWindow";
import OosRecordWindow from "../oos/OosRecordWindow";
import { InventoryAvailability } from "./InventoryAvailability";
import { InventoryNeedsAttention } from "./InventoryNeedsAttention";
import { InventoryOrderFilters } from "./InventoryOrderFilters";
import { InventoryVendorUpdates } from "./InventoryVendorUpdates";
import { InventoryItemDetails } from "./InventoryItemDetails";
import { InventorySetup } from "./InventorySetup";
import { InventoryReceiving } from "./InventoryReceiving";
import { InventoryWorkReport } from "./InventoryWorkReport";
import { InventorySummary } from "./InventorySummary";
import { InventoryConnectionDetails } from "./InventoryConnectionDetails";
import { buttonClass, inputClass } from "./presentation";
import "./InventoryWorkspace.css";

type InventoryConnections = Omit<ComponentProps<typeof DataWorkspaceConnections>, "pageId" | "mode" | "canEdit">;

const initialFilters: InventoryFilters = { q: "", brand: "", store: "", size: "", color: "", route: "", page: 1 };
const tabClass = (selected: boolean) => `inventory-tab ${selected ? "inventory-tab--active" : ""}`;
export function InventoryWorkspace({ pageId, title, embedded = false, onChangeDataSource, onDeletePage, onPageSettingsChange, customizeRequested, onCustomizeHandled, connections }: { pageId: string; title: string; embedded?: boolean; onChangeDataSource?: () => void; onDeletePage?: () => void; onPageSettingsChange?: (title:string,template:string) => Promise<void>; customizeRequested?: boolean; onCustomizeHandled?: () => void; connections?: InventoryConnections }) {
  const [exportTarget, setExportTarget] = useState<HTMLDivElement | null>(null);
  const [utilityTab, setUtilityTab] = useState<"sync" | "connection" | null>(null);
  const [tab, setTab] = useState("availability"); const [view, setView] = useState("issues"); const [search, setSearch] = useState(""); const [q, setQ] = useState("");
  const [filters, setFilters] = useState(initialFilters); const [availability, setAvailability] = useState<AvailabilityData>(); const [summary, setSummary] = useState<SummaryData>();
  const [vendors, setVendors] = useState<InventoryVendor[]>([]); const [vendorHealth, setVendorHealth] = useState("");
  const [vendorWarnings, setVendorWarnings] = useState<string[]>([]);
  const [issues, setIssues] = useState<InventoryIssue[]>([]); const [orders, setOrders] = useState<OosCase[]>([]);
  const [orderStatus, setOrderStatus] = useState("all"); const [confirmedBlocked, setConfirmedBlocked] = useState<number | null>(null);
  const [orderStore, setOrderStore] = useState("");
  const [orderStores, setOrderStores] = useState<string[]>([]);
  const [issueStore, setIssueStore] = useState("");
  const [issueStores, setIssueStores] = useState<string[]>([]);
  const [receivingStore, setReceivingStore] = useState("");
  const [orderPageSize, setOrderPageSize] = useState(50);
  const [verifiedOrders, setVerifiedOrders] = useState(0);
  const [ordersTotal, setOrdersTotal] = useState<number | null>(null); const [total, setTotal] = useState(0); const [page, setPage] = useState(1);
  const [status, setStatus] = useState("all"); const [start, setStart] = useState(""); const [end, setEnd] = useState("");
  const [people, setPeople] = useState<Record<number, string>>({}); const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [summaryError, setSummaryError] = useState("");
  const [itemId, setItemId] = useState<string>(); const [orderDetail, setOrderDetail] = useState<{ id: string; kind: "cases" | "investigations" }>();
  const [returnDetail, setReturnDetail] = useState<{ id: string; canEdit: boolean }>();
  const [setup, setSetup] = useState(false); const [revision, setRevision] = useState(0);
  const loadedRevision = useRef(0);
  const [pollRevision, setPollRevision] = useState(0);
  const [loadedViews, setLoadedViews] = useState<Set<string>>(() => new Set());
  const viewConfig = useInventoryViewConfig(pageId);
  const tableKey = tab.startsWith("inventory-view-") ? tab : tab === "availability" ? "availability" : tab === "vendors" ? "vendors" : view;
  const tableConfig = viewConfig.configs[tableKey] || {};
  const tableView = tableConfig.base || tableKey as InventoryView;
  const displayTab = tableView === "availability" ? "availability" : tableView === "vendors" ? "vendors" : "attention";
  const tools = {...inventoryDefaultTools,...tableConfig.tools};
  const hiddenTabs: string[] = viewConfig.workspace.inventory_dashboard?.hidden_tabs || [];
  const tabLabels: Record<string,string> = {...inventoryTabLabels,...viewConfig.workspace.inventory_dashboard?.tab_labels};
  const extraTabs: {key:string;label:string}[] = viewConfig.workspace.inventory_extra_tabs || [];
  const [customizeOpen,setCustomizeOpen]=useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanQueued, setScanQueued] = useState(false);
  useEffect(() => {
    if (!scanQueued) return;
    const timer = window.setTimeout(() => setScanQueued(false), 4000);
    return () => window.clearTimeout(timer);
  }, [scanQueued]);
  useEffect(()=>{if(customizeRequested){setCustomizeOpen(true);onCustomizeHandled?.();}},[customizeRequested,onCustomizeHandled]);
  useEffect(()=>{
    const keys=[...Object.keys(inventoryTabLabels),...extraTabs.map(t=>t.key)];
    if(!keys.includes(tableKey) || hiddenTabs.includes(tableKey)) {
      const next=keys.find(key=>!hiddenTabs.includes(key));
      if(next==='availability'||next==='vendors'||next?.startsWith('inventory-view-')) setTab(next);
      else if(next){setTab('attention');setView(next);}
    }
  },[tableKey,viewConfig.workspace]);
  useEffect(()=>{if(!tools.search){setSearch("");setQ("");}},[tools.search]);
  const setDates = (from: string, to: string) => { setStart(from); setEnd(to); setPage(1); setFilters(current => ({ ...current, page: 1 })); };
  const [settingsReady, setSettingsReady] = useState(false);
  const refresh = useCallback(() => setRevision(v => v+1), []);
  const canEdit = availability?.can_edit ?? false;
  const modalItems = displayTab === "availability" ? availability?.items || [] : [];
  const modalIndex = modalItems.findIndex(item => item.id === itemId);

  useEffect(() => {
    let alive = true; setSettingsReady(false);
    inventoryApi.settings(pageId).then(data => {
      if (alive) setFilters({ ...initialFilters, store: data.rules.primary_store || "" });
    }).catch(() => {}).finally(() => { if (alive) setSettingsReady(true); });
    return () => { alive = false; };
  }, [pageId]);

  useEffect(() => { const timer = window.setTimeout(() => { setQ(search); setPage(1); setFilters(f => ({ ...f, page: 1 })); }, 350); return () => window.clearTimeout(timer); }, [search]);
  useEffect(() => {
    if (loading || itemId || orderDetail || returnDetail || setup || customizeOpen || utilityTab) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") setPollRevision(value => value + 1); }, 60000);
    return () => window.clearInterval(timer);
  }, [loading, itemId, orderDetail, returnDetail, setup, customizeOpen, utilityTab]);
  useEffect(() => {
    const abort = new AbortController(); setSummaryError("");
    inventoryApi.summary(pageId, abort.signal).then(setSummary).catch(err => { if (!abort.signal.aborted) setSummaryError(err.message); });
    inventoryApi.orders(pageId, "", 1, abort.signal).then(data => { if (!abort.signal.aborted) { setOrdersTotal(data.total); setConfirmedBlocked(data.confirmed_blocked ?? null); setVerifiedOrders(data.verified_order_cases ?? 0); } }).catch(() => { if (!abort.signal.aborted) { setOrdersTotal(null); setConfirmedBlocked(null); setVerifiedOrders(0); } });
    inventoryApi.assignees(pageId).then(r => { if (!abort.signal.aborted) setPeople(Object.fromEntries(r.users.map(u => [u.id, u.name]))); }).catch(() => {});
    return () => abort.abort();
  }, [pageId, revision, pollRevision]);
  useEffect(() => {
    if (!settingsReady) return;
    const abort = new AbortController(); setLoading(true); setError("");
    const load = async () => {
      if (displayTab === "availability") {
        const forceRefresh = loadedRevision.current !== revision;
        loadedRevision.current = revision;
        const result = await inventoryApi.availability(pageId, { ...filters, q, ...(start ? {start} : {}), ...(end ? {end} : {}) }, abort.signal, forceRefresh);
        if (!abort.signal.aborted) setAvailability(result);
      } else if (displayTab === "vendors") {
        const result = await inventoryApi.vendors(pageId, abort.signal);
        if (!abort.signal.aborted) { setVendors(result.items); setVendorWarnings(result.warnings || []); }
      } else if (tableView === "issues") {
        if (start && end && start > end) throw new Error("Start date must be on or before end date");
        const result = await inventoryApi.issues(pageId, q, status, start, end, page, abort.signal, issueStore);
        if (!abort.signal.aborted) { setIssues(result.items); setTotal(result.total); setIssueStores(result.stores || []); }
      } else if (tableView === "orders") {
        const result = await inventoryApi.orders(pageId, q, page, abort.signal, orderStatus, start, end, orderStore, orderPageSize);
        if (!abort.signal.aborted) {
          setOrders(result.cases); setTotal(result.total); setOrderStores(result.stores || []);
          const lastPage = Math.max(1, Math.ceil(result.total / orderPageSize));
          if (page > lastPage) setPage(lastPage);
          if (result.warning) setError(result.warning);
        }
      }
    };
    void load().then(() => { if (!abort.signal.aborted) setLoadedViews(current => new Set(current).add(tableView)); }).catch(err => { if (!abort.signal.aborted) setError(err instanceof Error ? err.message : "Could not refresh Inventory. Previous data is retained."); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [pageId, displayTab, tableView, filters, q, revision, page, status, issueStore, start, end, orderStatus, orderStore, orderPageSize, settingsReady, pollRevision]);

  const filteredVendors = useMemo(() => vendors.filter(v => {
    const value = v.last_received;
    const parsed = value ? new Date(/[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : value.replace(" ", "T") + "Z") : null;
    const date = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString().slice(0,10) : "";
    return (!vendorHealth || v.status === vendorHealth) && v.vendor.toLowerCase().includes(q.toLowerCase()) && ((!start && !end) || (date && (!start || date >= start) && (!end || date <= end)));
  }), [vendors, q, vendorHealth, start, end]);
  const openView = (next: string) => {
    setUtilityTab(null); setPage(1);
    if (next === "availability" || next === "vendors" || next.startsWith("inventory-view-")) setTab(next);
    else { setTab("attention"); setView(next); }
  };
  const select = (next: string) => {
    setSearch(""); setQ("");
    if (next === "vendors") setVendorHealth((summary?.overdue_vendors ?? 0) > 0 ? "Overdue" : "");
    if (next === "blocked") setOrderStatus("blocked");
    if (next === "issues") setStatus("open");
    openView(next === "blocked" ? "orders" : next);
  };
  const activeNavigationKey = utilityTab || (tab === "attention" ? view : tab);
  const activeSummaryView = utilityTab ? undefined : displayTab === "vendors" && vendorHealth === "Overdue" ? "vendors" : displayTab === "attention" ? tableView === "orders" && orderStatus === "blocked" ? "blocked" : tableView : undefined;
  const activeViewTitle = extraTabs.find(item => item.key === tab)?.label || tabLabels[tableView] || "Inventory";
  const resultCount = displayTab === "availability" ? availability?.total : displayTab === "vendors" ? filteredVendors.length : tableView === "receiving" ? summary?.pending_receipts : tableView === "orders" || tableView === "issues" ? total : undefined;
  const resultNoun = displayTab === "availability" ? "variants" : displayTab === "vendors" ? "vendors" : tableView === "receiving" ? "records" : tableView === "orders" ? "orders" : "issues";
  const clearFilters = () => {
    setSearch(""); setQ(""); setDates("", ""); setVendorHealth(""); setOrderStatus("all"); setOrderStore(""); setIssueStore(""); setReceivingStore(""); setStatus("all");
    setFilters(current => ({ ...initialFilters, sort_by: current.sort_by, sort_order: current.sort_order }));
  };
  const hasActiveFilters = Boolean(search || start || end || vendorHealth || orderStatus !== "all" || orderStore || issueStore || receivingStore || status !== "all" || filters.brand || filters.store || filters.route || filters.size || filters.color || filters.state);
  const runChecks = async () => {
    if (scanning) return;
    setScanning(true); setScanQueued(false); setError("");
    try { await inventoryApi.scanChecks(pageId); refresh(); setScanQueued(true); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not run checks"); }
    finally { setScanning(false); }
  };
  const navigationTabs: Array<[string, string, number | null | undefined]> = [
    ["availability", tabLabels.availability, availability?.total],
    ["issues", tabLabels.issues, summary?.open_issues],
    ["orders", tabLabels.orders, ordersTotal],
    ["receiving", tabLabels.receiving, summary?.pending_receipts],
    ["vendors", tabLabels.vendors, summary?.vendor_count],
    ["report", tabLabels.report, undefined],
    ...extraTabs.map(item => [item.key, tabLabels[item.key] || item.label, undefined] as [string, string, undefined]),
  ];
  const updateAvailabilityFilter = (key: keyof InventoryFilters, value: string) => setFilters(current => ({ ...current, [key]: value, page: 1 }));
  const setupAction = canEdit && <button className={buttonClass} onClick={() => setSetup(true)}><Settings2 size={14} />Inventory setup</button>;
  return <DialogAppearanceContext.Provider value="inventory"><div data-inventory-workspace={pageId} data-inventory-view={utilityTab || tableView} className={`inventory-workspace flex h-full min-h-0 min-w-0 w-full max-w-full flex-1 flex-col text-dark-text ${utilityTab || tableView === "vendors" ? "overflow-auto" : "overflow-hidden"} ${embedded ? "inventory-workspace--embedded" : ""}`}>

    <InventoryTooltips />
    <OrdersToolbar><div data-inventory-workspace={pageId} className="inventory-workspace-toolbar inventory-v1-header">
      <div className="inventory-v1-actions">
        {!utilityTab ? (
          <InventoryViewControls key={tableKey} view={tableView} config={tableConfig} ready={viewConfig.ready} canEdit={canEdit}
            start={start} end={end} onDates={setDates} onSave={next => viewConfig.save(tableKey, next, canEdit)}
            onCustomize={!embedded ? () => setCustomizeOpen(true) : undefined} showColumns={tools.columns} actions={setupAction}
            exportAction={tools.table && tools.show_export && <div ref={setExportTarget} />}
            refresh={tools.show_sync ? { onRefresh: refresh, disabled: loading } : undefined} />
        ) : canEdit && <>{!embedded && <CustomizeViewButton onClick={() => setCustomizeOpen(true)} />}{setupAction}</>}
      </div>
    </div></OrdersToolbar>
    {viewConfig.error && <p role="alert" className="mb-3 text-xs text-red-600">View settings could not load: {viewConfig.error}</p>}
    <div className="inventory-navigation">
      <nav aria-label="Inventory views" className="inventory-primary-tabs">
        {navigationTabs.filter(([key]) => !hiddenTabs.includes(key)).map(([key, label, count]) => <button type="button" key={key} onClick={() => openView(key)} aria-current={activeNavigationKey === key ? "page" : undefined} className={tabClass(activeNavigationKey === key)}>
          <span>{label}</span>{count != null && <span className="inventory-tab-count">{count.toLocaleString()}</span>}
        </button>)}
        {connections && (["sync", "connection"] as const).map(key => {
          return <button type="button" key={key} aria-current={utilityTab === key ? "page" : undefined} className={tabClass(utilityTab === key)} onClick={() => setUtilityTab(key)}>{key === "sync" ? "Sync" : "Connection"}</button>;
        })}
      </nav>
    </div>
    {!utilityTab && tableView !== "report" && tools.filter && <div className={`inventory-v1-filterbar${displayTab === "availability" ? " inventory-v1-filterbar--availability" : ""}`}>
      {tools.search && <label className="inventory-search"><Search size={14} aria-hidden="true" /><input aria-label="Search inventory" value={search} onChange={event => setSearch(event.target.value)} placeholder={displayTab === "vendors" ? "Search vendors..." : tableView === "orders" ? "Search orders, styles or SKUs..." : "Search styles or SKUs..."} />{search && <button type="button" aria-label="Clear inventory search" onClick={() => { setSearch(""); setQ(""); }}><X size={13} /></button>}</label>}
      {displayTab === "availability" && <>
        <InventorySelect aria-label="Brand" value={filters.brand} onChange={event => updateAvailabilityFilter("brand", event.target.value)} className={inputClass}><option value="">All brands</option>{availability?.brands.map(brand => <option key={brand}>{brand}</option>)}</InventorySelect>
        <InventorySelect aria-label="Store" value={filters.store} onChange={event => updateAvailabilityFilter("store", event.target.value)} className={inputClass}><option value="">All stores</option>{availability?.stores.map(store => <option key={store}>{store}</option>)}</InventorySelect>
        <InventorySelect aria-label="Stock route" value={filters.route} onChange={event => updateAvailabilityFilter("route", event.target.value)} className={inputClass}><option value="">All stock routes</option><option value="warehouse">Warehouse first</option><option value="vendor">Vendor verification</option></InventorySelect>
        <input aria-label="Size" placeholder="Any size" className={inputClass} value={filters.size} onChange={event => updateAvailabilityFilter("size", event.target.value)} />
        <input aria-label="Color" placeholder="Any color" className={inputClass} value={filters.color} onChange={event => updateAvailabilityFilter("color", event.target.value)} />
        <InventorySelect aria-label="Availability status" value={filters.state || ""} onChange={event => updateAvailabilityFilter("state", event.target.value)} className={inputClass}><option value="">All states</option>{["Needs confirmation", "Warehouse reported", "Warehouse confirmed", "Warehouse unavailable", "Physical check required", "Vendor reported", "Vendor unavailable"].map(value => <option key={value}>{value}</option>)}</InventorySelect>
      </>}
      {tableView === "issues" && <>
        <InventorySelect className={inputClass} aria-label="Issue store" value={issueStore} onChange={event => { setIssueStore(event.target.value); setPage(1); }}><option value="">All stores</option>{issueStores.map(store => <option key={store}>{store}</option>)}</InventorySelect>
        <InventorySelect className={inputClass} aria-label="Issue status" value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="all">All issues</option><option value="open">Open issues</option>{inventoryStages.map(value => <option key={value}>{value}</option>)}</InventorySelect>
      </>}
      {tableView === "orders" && <InventoryOrderFilters status={orderStatus} store={orderStore} stores={orderStores} onStatus={value => { setOrderStatus(value); setPage(1); }} onStore={value => { setOrderStore(value); setPage(1); }} />}
      {tableView === "receiving" && <InventorySelect className={inputClass} aria-label="Receiving store" value={receivingStore} onChange={event => setReceivingStore(event.target.value)}><option value="">All stores</option>{availability?.stores.map(store => <option key={store}>{store}</option>)}</InventorySelect>}
      {displayTab === "vendors" && <InventorySelect className={inputClass} aria-label="Vendor health" value={vendorHealth} onChange={event => setVendorHealth(event.target.value)}><option value="">All vendor health</option>{[...new Set(vendors.map(vendor => vendor.status))].map(value => <option key={value}>{value}</option>)}</InventorySelect>}
      {hasActiveFilters && <button type="button" className="inventory-v1-clear" onClick={clearFilters}>× Clear all</button>}
      {tableView === "issues" && canEdit && <div className="inventory-scan-action"><button type="button" className={buttonClass} disabled={scanning} onClick={() => void runChecks()}><ClipboardCheck size={13} className={scanning ? "motion-safe:animate-pulse" : ""} />{scanning ? "Starting checks..." : "Check warehouse issues"}</button>{scanQueued && <span role="status" className="inventory-action-success"><Check size={13} />Warehouse checks queued</span>}</div>}
    </div>}
    {!utilityTab && tableView !== "report" && <>{!summary && !summaryError ? <InventoryWorkspaceSkeleton summary /> : <InventorySummary data={summary} orders={ordersTotal} blocked={confirmedBlocked} verifiedOrders={verifiedOrders} onSelect={select} activeView={activeSummaryView} />}
    {summaryError && <p role="alert" className="mt-2 text-xs text-amber-600">Summary could not refresh: {summaryError}</p>}</>}
    {utilityTab && connections ? <section aria-label={utilityTab === "sync" ? "Inventory sync" : "Inventory connections"} className="min-w-0">
      {utilityTab === "connection" ? <>
        <InventoryConnectionDetails pageId={pageId} />
        <details className="mt-6 rounded-xl border border-dark-border bg-dark-bg2 p-4"><summary className="cursor-pointer text-xs font-semibold text-dark-text2">Manage optional page imports</summary><div className="mt-4"><DataWorkspaceConnections {...connections} pageId={pageId} mode="manage" canEdit={canEdit} onDataChanged={() => { refresh(); connections.onDataChanged(); }} /></div></details>
      </> : <>
        <p className="mb-3 text-xs text-dark-text3">These connections manage imports for this custom page. Warehouse locations and stock rules are managed in Inventory setup; importing page records does not change warehouse quantities.</p>
        <DataWorkspaceConnections {...connections} pageId={pageId} mode="sync" canEdit={canEdit} onDataChanged={() => { refresh(); connections.onDataChanged(); }} />
      </>}
    </section> : <>
    {(error || availability?.warning) && <div role="alert" className="inventory-alert"><AlertTriangle size={14} /><p>{error || availability?.warning}{error && " Previous loaded data may be out of date."}</p></div>}
    <section className="inventory-workbench" aria-label={`${activeViewTitle} workspace`}>
    {!utilityTab && tableView !== "report" && displayTab !== "vendors" && <div className="inventory-v1-result-row"><span className="inventory-result-count">{resultCount == null ? "—" : resultCount.toLocaleString()} {resultNoun}</span>{loading && <span className="inventory-refresh-state" role="status"><RefreshCw size={11} className="motion-safe:animate-spin" />Updating</span>}</div>}
      {loading && loadedViews.has(tableView) && <div className="inventory-progress" aria-hidden="true"><span /></div>}
    <InventoryTableContext.Provider value={{ pageId, view: tableView, config: tableConfig, canEdit, revision, exportTarget, onLayoutChange: patch => viewConfig.update(current => ({...current, inventory_tables:{...current.inventory_tables,[tableKey]:{...current.inventory_tables?.[tableKey],...patch}}}), canEdit) }}><div aria-busy={loading} className={`inventory-view-body min-w-0 ${tableView === "receiving" || tableView === "vendors" ? "inventory-view-body--contained" : ""} ${!tools.filter ? "[&_.inventory-native-filters]:hidden" : ""} ${!tools.pagination || !tools.table ? "[&_.inventory-pagination]:hidden" : ""}`}>
      {loading && !loadedViews.has(tableView) ? <InventoryWorkspaceSkeleton /> : <>
      {displayTab === "availability" && availability && <InventoryAvailability data={availability} filters={filters} onFilters={setFilters} onOpen={item => { if(tableConfig.openDetails!==false) setItemId(item.id); }} />}
      {displayTab === "vendors" && <>
        <InventoryVendorUpdates loading={loading} warnings={vendorWarnings} overdueOnly={vendorHealth === "Overdue"} onOverdueChange={value => setVendorHealth(value ? "Overdue" : "")} pageId={pageId} rows={filteredVendors} canEdit={canEdit} onSaved={refresh} onError={setError} emptyMessage={vendorHealth ? `No vendors match the ${vendorHealth} health filter.` : start || end ? "No vendors have a received update in this date range." : q ? "No vendors match your search." : "No vendors are available yet."} />
        {!filteredVendors.length && (vendorHealth || q || start || end) && <button className={`${buttonClass} mt-3`} onClick={() => {setVendorHealth("");setSearch("");setQ("");setDates("","");}}>Show all vendors</button>}
      </>}
      {displayTab === "attention" && <>{tableView === "report" ? <InventoryWorkReport pageId={pageId} revision={revision} onItem={id => { if(tableConfig.openDetails!==false) setItemId(id); }} /> : tableView === "receiving" ? <InventoryReceiving pageId={pageId} q={q} store={receivingStore} revision={revision} start={start} end={end} onSaved={refresh} onItem={id => { if(tableConfig.openDetails!==false) setItemId(id); }} onReturn={(id, canEdit) => setReturnDetail({ id, canEdit })} /> : <InventoryNeedsAttention view={tableView} issues={issues} orders={orders} receipts={[]} total={total} page={page} people={people} onPage={setPage} orderPageSize={orderPageSize} onOrderPageSize={size => { setOrderPageSize(size); setPage(1); }} onItem={id => { if(tableConfig.openDetails!==false) setItemId(id); }} onOrder={id => { if(tableConfig.openDetails!==false) setOrderDetail({ id, kind: "cases" }); }} />}</>}
    </>}</div></InventoryTableContext.Provider></section></>}
    {customizeOpen && canEdit && <InventoryCustomization pageId={pageId} title={title} currentView={tableView} state={viewConfig} onClose={()=>setCustomizeOpen(false)} onPageSettingsChange={onPageSettingsChange} onChangeDataSource={onChangeDataSource} onDeletePage={onDeletePage} />}
    {itemId && <InventoryItemDetails key={itemId} pageId={pageId} itemId={itemId} initialData={availability?.items.find(item => item.id === itemId)} canEdit={canEdit} onClose={() => setItemId(undefined)} onSaved={refresh}
      rowPosition={modalIndex >= 0 ? modalIndex + 1 : undefined} rowCount={modalIndex >= 0 ? modalItems.length : undefined}
      onPreviousRow={modalIndex > 0 ? () => setItemId(modalItems[modalIndex - 1].id) : undefined}
      onNextRow={modalIndex >= 0 && modalIndex < modalItems.length - 1 ? () => setItemId(modalItems[modalIndex + 1].id) : undefined} />}
    {returnDetail && <ReturnRecordWindow caseId={returnDetail.id} canEdit={returnDetail.canEdit} onClose={() => setReturnDetail(undefined)} onSaved={refresh} />}
    {setup && <InventorySetup pageId={pageId} onClose={() => setSetup(false)} onSaved={refresh} />}
    {orderDetail && <OosRecordWindow pageId={pageId} recordId={orderDetail.id} kind={orderDetail.kind} onClose={() => setOrderDetail(undefined)} onSaved={refresh} onOpen={(id,kind) => setOrderDetail({ id, kind })} />}
  </div></DialogAppearanceContext.Provider>;
}
