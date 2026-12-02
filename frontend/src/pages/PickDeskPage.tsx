import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardList, Inbox, ListChecks, Lock, Plus, Printer, Radio, Search, X } from "lucide-react";
import { FilterToolbar } from "../components/custom-pages/Filters";
import { ViewSwitch } from "../components/task_management/ui";
import { OrdersFilters } from "../components/orders/OrdersToolbar";
import { PanelTitle } from "../components/products/PanelTitle";
import ProductSelect from "../components/products/ProductSelect";
import AddLinesDialog, { type AddTab } from "../components/pick-desk/AddLinesDialog";
import BoardTable, { type BoardShared } from "../components/pick-desk/BoardTable";
import BulkBar from "../components/pick-desk/BulkBar";
import IngestDialog from "../components/pick-desk/IngestDialog";
import OrderPanel from "../components/pick-desk/OrderPanel";
import PickLineRecordDialog from "../components/pick-desk/PickLineRecordDialog";
import PickDeskHealth from "../components/pick-desk/PickDeskHealth";
import PickSheet from "../components/pick-desk/PickSheet";
import SectionTiles from "../components/pick-desk/SectionTiles";
import Toasts from "../components/pick-desk/Toasts";
import { BUTTON, BUTTON_PRIMARY, FIELD, PILL } from "../components/pick-desk/ui";
import { usePickDesk } from "../components/pick-desk/usePickDesk";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { channelLabel, formatLongDate, groupLines, PICK_STORE_LABELS, SECTION_META, SECTION_ORDER } from "../lib/pickDeskModel";
import type { PickLine, Section } from "../lib/pickDeskApi";
import "./PickDeskPage.css";

const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export default function PickDeskPage() {
  const pd = usePickDesk();
  const { filters, setFilter, clearFilters, summary, visible, selected } = pd;
  const [addTab, setAddTab] = useState<AddTab | null>(null); // which tab the Add / Import dialog opens on
  const [orderRef, setOrderRef] = useState<string | null>(null);
  const [detailLine, setDetailLine] = useState<PickLine | null>(null);
  const [ingestOpen, setIngestOpen] = useState(false); // Shopify ingest panel (Lead sees, Owner changes)
  const [sheetFor, setSheetFor] = useState<{ section?: Section; orderRef?: string } | null>(null); // open pick sheet / order slip
  const searchRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<"lines" | "health">("health"); // Health = the audit-style page (default); Lines = the classic board (bulk actions)

  // Keyboard: / search, N add, Esc close, Ctrl+Z undo (never while typing in a field).
  const { canLead, undo } = pd;
  useEffect(() => {
    if (detailLine) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOrderRef(null); return; }
      if (typing(e.target) || e.metaKey || e.altKey) return;
      if (e.key === "/") { e.preventDefault(); searchRef.current?.focus(); }
      else if ((e.key === "n" || e.key === "N") && canLead && !e.ctrlKey) { e.preventDefault(); setAddTab("type"); }
      else if ((e.key === "z" || e.key === "Z") && e.ctrlKey) { e.preventDefault(); void undo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canLead, detailLine, undo]);

  const groups = useMemo(() => groupLines(visible), [visible]);
  const { patch, toast, removeLine, toggleSelect, canWork } = pd;
  const shared: BoardShared = useMemo(() => ({
    canWork, canLead, patch, notify: (text, tone) => toast(text, { tone }), openOrder: setOrderRef, openLine: setDetailLine, removeLine, toggle: toggleSelect, printSection: section => setSheetFor({ section }),
  }), [canWork, canLead, patch, toast, removeLine, toggleSelect]);

  const openTotal = SECTION_ORDER.reduce((n, s) => n + summary[s].open, 0);
  const tabs = [
    { key: "all", label: "All sections", count: pd.loaded ? openTotal : undefined },
    ...SECTION_ORDER.map(s => ({ key: s, label: SECTION_META[s].tab, count: pd.loaded ? summary[s].open : undefined })),
  ];
  const activeTab = filters.section || "all";
  const chooseTab = (key: string) => setFilter({ section: key === "all" ? "" : (key as Section) });
  const tabsInPanel = useWorkspaceSubtabs(tabs, activeTab, chooseTab);

  const hasFilters = !!(filters.section || filters.store || filters.channel || filters.q || filters.status !== "unfinished");
  const orderKey = orderRef ? pd.lines.filter(l => l.order_ref === orderRef).map(l => `${l.id}:${l.version}`).join(",") : "";
  const allSelected = visible.length > 0 && visible.every(l => selected.has(l.id));

  // The audit view is the only view now: the Audit view | Classic board switch is no longer shown.
  const viewSwitch = (_tm: boolean): null => null;
  const unusedViewSwitch = (tm: boolean) => tm
    ? <ViewSwitch label="Pick Desk view" value={view} onChange={setView} options={[
      { key: "health", label: "Audit view", icon: <ListChecks size={15} /> },
      { key: "lines", label: "Classic board", icon: <ClipboardList size={15} /> },
    ]} />
    : <div role="group" aria-label="Pick Desk view" className="inline-flex overflow-hidden rounded-md border border-dark-border2">
      {(["health", "lines"] as const).map(key => <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}
        className={`inline-flex cursor-pointer items-center gap-1.5 px-3 py-1.5 text-xs font-medium ${view === key ? "bg-dark-accent/10 text-dark-accent" : "text-dark-text2 hover:text-dark-text"}`}>
        {key === "lines" ? <ClipboardList size={14} aria-hidden /> : <ListChecks size={14} aria-hidden />}{key === "lines" ? "Classic board" : "Audit view"}</button>)}
    </div>;
  // Audit view: the same buttons as Audit Template's header (tm-btn); Refresh stays the page's own.
  const healthActions = <>
    {viewSwitch(true)}
    <button type="button" className="tm-btn" onClick={() => setSheetFor({})} title="Print a pick sheet" aria-label="Pick sheet"><Printer size={16} aria-hidden /></button>
    {pd.canLead && <button type="button" className="tm-btn" onClick={() => setIngestOpen(true)} title="Shopify ingest" aria-label="Shopify ingest"><Radio size={16} aria-hidden /></button>}
    {pd.canLead && <button type="button" className="tm-btn tm-cta" onClick={() => setAddTab("csv")} title="Add or import lines (N)"><Plus size={16} aria-hidden />Add / Import</button>}
  </>;
  const classicActions = <>
    {viewSwitch(false)}
    <button type="button" onClick={() => setSheetFor({})} title="Print a pick sheet" className={BUTTON}><Printer size={14} aria-hidden />Pick sheet</button>
    {pd.canLead && <button type="button" onClick={() => setIngestOpen(true)} className={BUTTON}><Radio size={15} aria-hidden />Shopify ingest</button>}
    {pd.canLead && <button type="button" onClick={() => setAddTab("csv")} className={BUTTON_PRIMARY} title="Add or import lines (N)"><Plus size={14} aria-hidden />Add / Import</button>}
  </>;

  const header = <header className="mb-3 flex flex-wrap items-center justify-between gap-3">
    <div className="flex items-center gap-2.5">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-dark-accent/25 bg-dark-accent/10 text-dark-accent"><ClipboardList size={19} aria-hidden /></span>
      <div><PanelTitle className="text-xl font-bold tracking-tight">Pick Desk</PanelTitle><p className="mt-0.5 text-xs text-dark-text2">Replaces the Pick List + Pickups tabs</p></div>
    </div>
    <div className="min-w-0"><FilterToolbar
      updatedAt={pd.lastUpdated ?? undefined}
      meta={<>
        {pd.live === "reconnecting" && <span role="status" className={`${PILL} border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300`}>Reconnecting</span>}
        {pd.today && <span className={`${PILL} border-dark-border2 font-mono text-dark-text2`}>{formatLongDate(pd.today)}</span>}
      </>}
      actions={classicActions}
      refresh={{ onRefresh: () => pd.reload(), refreshing: pd.refreshing, disabled: pd.refreshing || !pd.canWork, title: "Reload the board from the server" }}
    /></div>
  </header>;

  let body;
  if (pd.meError) {
    body = <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 rounded-md border border-dark-border bg-dark-bg2 p-5 text-center">
      <Lock size={24} aria-hidden className="text-dark-text2" />
      <p className="text-xs font-semibold">{pd.meError.status === 403 ? "You do not have access to Pick Desk" : "Pick Desk could not be opened"}</p>
      <p className="max-w-md text-xs text-dark-text2">{pd.meError.status === 403 ? "Ask an administrator to give you the Pick Desk picker role." : pd.meError.message}</p>
    </div>;
  } else if (!pd.loaded) {
    body = <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 rounded-md border border-dark-border bg-dark-bg2 p-5 text-center">
      <Inbox size={24} aria-hidden className="text-dark-text2" />
      <p className="text-xs font-semibold">{pd.error ? "The board could not be loaded" : "Loading the board…"}</p>
      {pd.error && <><p className="max-w-lg text-xs text-dark-text2">{pd.error}</p><button type="button" onClick={() => void pd.reload()} className={BUTTON}>Retry</button></>}
    </div>;
  } else if (!visible.length) {
    body = <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-md border border-dark-border bg-dark-bg2 p-5 text-center">
      <Inbox size={24} aria-hidden className="text-dark-text2" />
      <p className="text-xs font-semibold">No lines match.</p>
      <p className="max-w-lg text-xs text-dark-text2">Change the filters{pd.canLead ? " or add lines with Add / Import." : "."}</p>
      {hasFilters && <button type="button" onClick={clearFilters} className={BUTTON}>Clear filters</button>}
    </div>;
  } else {
    body = <BoardTable shared={shared} groups={groups} grouped={!filters.section} selected={selected} flash={pd.flash}
      allSelected={allSelected} partlySelected={selected.size > 0} onSelectAll={pd.selectAllVisible} />;
  }

  return <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-dark-bg text-dark-text"
    onPointerDownCapture={() => window.dispatchEvent(new CustomEvent("tdo:sidebar-collapse"))}>
    <div className="min-h-0 flex-1 overflow-auto overscroll-contain px-3 py-3 sm:px-4">
      {(view === "lines" || !pd.loaded || pd.meError) && header}
      {!pd.meError && view === "health" && pd.loaded && <PickDeskHealth summary={summary} lines={visible} fetchedAt={pd.lastUpdated ? new Date(pd.lastUpdated) : null} refreshing={pd.refreshing}
        onRefresh={() => void pd.reload()} onOpenLine={setDetailLine} headerActions={healthActions} />}
      {!pd.meError && view === "lines" && <>
        {pd.error && pd.loaded && <p role="alert" className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          Showing the last loaded board. The latest refresh failed: {pd.error}</p>}
        <SectionTiles summary={summary} active={filters.section} loading={!pd.loaded} onPick={section => setFilter({ section })} />

        <OrdersFilters><div className="orders-filter-row flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <label htmlFor="pd-search" className="sr-only">Search SKU, order, rack or note</label>
            <Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text2" />
            <input id="pd-search" ref={searchRef} type="search" value={pd.qInput} onChange={e => pd.setQInput(e.target.value)}
              onKeyDown={e => { if (e.key === "Escape") { pd.setQInput(""); (e.target as HTMLInputElement).blur(); } }}
              placeholder="Search SKU, order, rack, note  ( / )" className={`${FIELD} w-full !pl-9`} />
          </div>
          <label htmlFor="pd-channel-filter" className="sr-only">Channel filter</label>
          <ProductSelect aria-label="Channel filter" id="pd-channel-filter" value={filters.channel} onChange={e => setFilter({ channel: e.target.value })} className={`${FIELD} max-w-full cursor-pointer`}>
            <option value="">All channels</option>
            {pd.channels.map(c => <option key={c} value={c}>{channelLabel(c)}</option>)}
          </ProductSelect>
          <ProductSelect aria-label="Store filter" value={filters.store} onChange={e => setFilter({ store: e.target.value })} className={`${FIELD} max-w-full cursor-pointer`}>
            <option value="">All stores</option>
            {Object.entries(PICK_STORE_LABELS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </ProductSelect>
          <button type="button" onClick={clearFilters} disabled={!hasFilters} className={`${BUTTON} !border-transparent`}><X size={13} aria-hidden />Clear all</button>
        </div></OrdersFilters>

        {!tabsInPanel && <nav aria-label="Sections" className="mb-3 flex flex-wrap gap-2 border-b border-dark-border">
          {tabs.map(tab => <button key={tab.key} type="button" onClick={() => chooseTab(tab.key)} aria-current={activeTab === tab.key ? "page" : undefined}
            className={`-mb-px inline-flex min-h-11 cursor-pointer items-center border-b-2 px-4 text-xs font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent ${activeTab === tab.key ? "border-dark-accent text-dark-accent" : "border-transparent text-dark-text2 hover:text-dark-text"}`}>
            {tab.label}{tab.count !== undefined ? <span className="ml-1 tabular-nums">({tab.count})</span> : null}
          </button>)}
        </nav>}

        {pd.canLead && selected.size > 0 && <BulkBar count={selected.size} onAction={(action, section) => pd.bulk(action, section)} onClear={pd.clearSelection} />}
      </>}
      {(view === "lines" || !pd.loaded || pd.meError) && body}
    </div>
    {addTab && pd.canLead && <AddLinesDialog initialTab={addTab} channels={pd.channels} onAdd={pd.addLine} onImported={pd.finishImport}
      onSheetLoaded={pd.isOwner ? () => void pd.reload() : undefined} onNotify={(text, tone) => pd.toast(text, { tone })} onClose={() => setAddTab(null)} />}
    {orderRef && <OrderPanel orderRef={orderRef} refreshKey={orderKey} onClose={() => setOrderRef(null)} onSlip={ref => { setOrderRef(null); setSheetFor({ orderRef: ref }); }} />}
    {detailLine && <PickLineRecordDialog key={detailLine.id} line={pd.lines.find(line => line.id === detailLine.id) ?? detailLine} canEdit={pd.canWork} onClose={() => setDetailLine(null)} />}
    {ingestOpen && pd.canLead && <IngestDialog canChange={pd.isOwner} onClose={() => setIngestOpen(false)} />}
    {sheetFor && <PickSheet initial={sheetFor} notify={(text, tone) => pd.toast(text, { tone })} onClose={() => setSheetFor(null)} />}
    <Toasts toasts={pd.toasts} onDismiss={pd.dismissToast} />
  </div>;
}
