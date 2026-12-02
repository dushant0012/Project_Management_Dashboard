import { FilterToolbar } from "../components/custom-pages/Filters";
import { PinnableTable } from "../components/table/PinnableTable";
import { OrdersFilters, OrdersActions } from "../components/orders/OrdersToolbar";
import ProductErrorDetailModal from "../components/products/ProductErrorDetailModal";
import RecordTools from "../components/record-tools/RecordTools";
import ProductSelect from "../components/products/ProductSelect";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import type { PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import type { FiltersColumnsConfig } from "../components/custom-pages/Filters";
import { ChevronLeft, ChevronRight, Info } from "lucide-react";
import ColorableTable from "../components/table/ColorableTable";
import { PRODUCT_TABLE_HEADER_PILL } from "../components/ProductTableChrome";
import { orderTools } from "../components/record-tools/model";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { OrderRecordSurface } from "../components/orders/OrderRecordSurface";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { OrdersToolbar, OrdersPageTitle } from "../components/orders/OrdersToolbar";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { createPortal } from "react-dom";
import { AlertTriangle, CalendarDays, Check, ChevronDown, Database, Download, ExternalLink, Filter, Layers, Plus, RefreshCw, Search, SlidersHorizontal, Truck, X } from "lucide-react";
import { SectionCustomizationWorkspace } from "../components/data-workspace";
import { DynamicSheetTable } from "../components/shipping-cost-control/DynamicSheetTable";
import { AddShippingTabModal } from "../components/shipping-cost-control/AddShippingTabModal";
import { type DashboardTableCustomization, type SavedViewCustomization } from "../features/dashboardCustomization";
import { useSectionCustomization } from "../features/sectionCustomizationRegistry";
import { isDashboardTabOn } from "../lib/dashboardMenu";
import {
  exportVisibleRows, loadShippingData, metrics, money, periodLabel, signedMoney, shippingTableColumns,
  type ShippingData, type ShippingPeriod, type ShippingRecord,
} from "../features/shippingCostControl/shippingCostControl";

type View = string;
type CustomizableTab = { id: string; label: string; order: number; sheetTitle?: string };

function DashboardDropdown({ label, value, options, onChange, icon: Icon = Filter }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void; icon?: typeof Filter }) {
  return <div className="flex h-9 min-w-0 max-w-full shrink-0 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 pl-3 sm:min-w-[170px] sm:max-w-[320px]"><Icon size={14} className="shrink-0 text-dark-accent" /><ProductSelect aria-label={label} value={value} onChange={event => onChange(event.target.value)} className="h-full min-w-0 flex-1 border-0 bg-transparent pr-2 text-xs">{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</ProductSelect></div>;
}

function MetricCard({ label, value, detail, tone = "default" }: { label: string; value: string; detail: string; tone?: "default" | "danger" | "warning" }) {
  const color = tone === "danger" ? "text-red-400" : tone === "warning" ? "text-amber-400" : "text-dark-text";
  return <div className="card min-w-0 p-3"><p className="text-[9px] font-bold uppercase tracking-wider text-dark-text3">{label}</p><p className={`mt-1 text-xl font-bold tabular-nums ${color}`}>{value}</p><p className="mt-0.5 text-[11px] text-dark-text3">{detail}</p></div>;
}

export function ExceptionModal({ row, onClose, embedded = false, canEdit = false, position = 1, total = 1, onPrevious, onNext, selectedTab, onTabChange }: {
  row: ShippingRecord; onClose: () => void; embedded?: boolean; canEdit?: boolean; position?: number; total?: number;
  onPrevious?: () => void; onNext?: () => void; selectedTab?: string; onTabChange?: (tab: string) => void;
}) {
  const tools = orderTools("shipping-cost", row.order_number, row.channel, [row]);
  const info = <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">{[["UPS billed", money(row.ups_billed_amount)], ["ShipStation quoted", money(row.shipstation_rated)], ["Variance", signedMoney(row.billed_vs_rated_delta)]].map(([label, value]) => <div key={label} className="rounded-lg border border-dark-border bg-dark-bg2 px-4 py-3"><p className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">{label}</p><p className={`mt-1 text-lg font-bold tabular-nums ${label === "Variance" ? "text-red-400" : "text-dark-text"}`}>{value}</p></div>)}</div>
    <section className="overflow-hidden rounded-xl border border-dark-border"><h3 className="border-b border-dark-border bg-dark-bg3/40 px-4 py-2.5 text-xs font-semibold">Shipment details</h3><dl className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">{shippingTableColumns.filter(([key]) => key !== "action").map(([key, label]) => <div key={key} className="min-w-0 border-b border-dark-border/60 px-4 py-3"><dt className="text-[10px] font-semibold uppercase tracking-wide text-dark-text3">{label}</dt><dd className="mt-1 break-words text-xs">{shippingCell(row, key)}</dd></div>)}</dl></section>
    {row.explanation && <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-4 py-3 text-xs leading-relaxed"><strong>Why it is queued: </strong>{row.explanation}</div>}
  </div>;
  if (embedded) return <OrderRecordSurface embedded label="Shipping Cost" tools={tools} title={`Order #${row.order_number || "Unknown"}`} subtitle={row.tracking_number} onClose={onClose}>{info}</OrderRecordSurface>;
  return <ProductErrorDetailModal key={row.id} issueKey={JSON.stringify(["shipping-cost", row.id])} title={`Order #${row.order_number || "Unknown"}`} content="" contextLabel="Shipping Cost" canEdit={canEdit} onClose={onClose}
    selectedTab={selectedTab} onSelectedTabChange={onTabChange} layoutKey="shippingCost.modalSections.v1" sizeStorageKey="tdo.shippingCost.dialogSize.v1"
    navigation={<div className="inline-flex h-8 items-center rounded-lg border border-dark-border bg-dark-bg"><button type="button" aria-label="Previous shipment" disabled={!onPrevious} onClick={onPrevious} className="flex h-full w-8 items-center justify-center hover:bg-dark-bg3 disabled:opacity-30"><ChevronLeft size={16} /></button><span className="border-x border-dark-border px-2 text-xs text-dark-text3">{position} / {total}</span><button type="button" aria-label="Next shipment" disabled={!onNext} onClick={onNext} className="flex h-full w-8 items-center justify-center hover:bg-dark-bg3 disabled:opacity-30"><ChevronRight size={16} /></button></div>}
    extraTabs={[{ key: "info", label: "Info", icon: <Info size={14} /> }]}
    trailingTabs={[{ key: "tools", label: "Add tool", icon: <Plus size={14} /> }]}
    renderExtraTab={tab => tab === "info" ? info : tab === "tools" ? <RecordTools context={tools} directAdd /> : null} />;
}

function ExceptionTable({ rows, limit, onOpen }: { rows: ShippingRecord[]; limit?: number; onOpen: (row: ShippingRecord) => void }) {
  const pageSize = 50;
  const [page, setPage] = useState(1);
  const paginated = !limit && rows.length > pageSize;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  useEffect(() => setPage(1), [rows]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);
  const visible = limit ? rows.slice(0, limit) : paginated ? rows.slice((page - 1) * pageSize, page * pageSize) : rows;
  const firstRow = rows.length ? (page - 1) * pageSize + 1 : 0;
  const lastRow = Math.min(page * pageSize, rows.length);
  return <div>
    <div className={`${limit ? "overflow-x-auto" : "max-h-[600px] overflow-auto rounded-lg border border-dark-border"}`}><ColorableTable id="ShippingCostControlPage-1"><table className="w-full min-w-[2450px] text-left text-xs">
    <thead className={`${limit ? "" : "sticky top-0 z-10 bg-dark-bg2"} border-b border-dark-border text-[10px] uppercase tracking-wider text-dark-text3`}><tr>{["Priority", "Tracking Number", "Order Number", "Channel", "Order Type", "Ship Date", "Destination / Service Billed", "Service Type (Rated)", "UPS Base Billed ($)", "UPS Adjustment ($)", "UPS Billed Amount ($)", "ShipStation Rated ($)", "Customer Paid Shipping ($)", "Delta: Billed vs Rated ($)", "Delta: Billed vs Paid ($)", "Flags", "Action"].map(h => <th className="whitespace-nowrap px-2 py-2.5" key={h}>{h === "Action" ? <span className={PRODUCT_TABLE_HEADER_PILL}>{h}</span> : h}</th>)}</tr></thead>
    <tbody className="divide-y divide-dark-border/50">{visible.map(row => <tr key={row.id} onClick={() => onOpen(row)} className="cursor-pointer hover:bg-dark-bg3/50 h-10">
      <td className="px-2 py-2"><span className={row.priority === "high" ? "badge-err" : "badge-warn"}>{row.priority === "high" ? "High" : "Review"}</span></td>
      <td className="px-2 py-2 font-medium text-dark-text">{row.tracking_number}</td><td className="px-2 py-2 font-semibold">{row.order_number || "—"}</td><td className="px-2 py-2">{row.channel}</td><td className="px-2 py-2">{row.order_type}</td><td className="px-2 py-2">{row.ship_date || "—"}</td><td className="px-2 py-2">{row.destination_service_billed || "—"}</td><td className="px-2 py-2">{row.service_type_rated || "—"}</td>
      <td className="px-2 py-2 tabular-nums">{money(row.ups_base_billed)}</td><td className="px-2 py-2 tabular-nums text-amber-400">{money(row.ups_adjustment)}</td><td className="px-2 py-2 tabular-nums">{money(row.ups_billed_amount)}</td><td className="px-2 py-2 tabular-nums">{money(row.shipstation_rated)}</td><td className="px-2 py-2 tabular-nums">{money(row.customer_paid_shipping)}</td>
      <td className={`px-2 py-2 font-semibold tabular-nums ${(row.billed_vs_rated_delta || 0) > 0 ? "text-red-400" : "text-dark-text2"}`}>{signedMoney(row.billed_vs_rated_delta)}</td><td className={`px-2 py-2 tabular-nums ${(row.billed_vs_paid_delta || 0) > 0 ? "text-red-400" : "text-dark-text2"}`}>{signedMoney(row.billed_vs_paid_delta)}</td><td className="px-2 py-2">{row.raw_flags || "—"}</td><td className="px-2 py-2 font-semibold text-dark-accent">Review →</td>
    </tr>)}</tbody>
  </table></ColorableTable>{!visible.length && <div className="py-12 text-center text-xs text-dark-text3">No shipping records found for this selection.</div>}</div>
    {paginated && <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-dark-text3">
      <span>Showing {firstRow}–{lastRow} of {rows.length} rows</span>
      <div className="flex items-center gap-2">
        <button className="tdo-pager-btn" disabled={page === 1} onClick={() => setPage(current => Math.max(1, current - 1))}>Previous</button>
        <span className="min-w-[90px] text-center">Page {page} of {pageCount}</span>
        <button className="tdo-pager-btn" disabled={page === pageCount} onClick={() => setPage(current => Math.min(pageCount, current + 1))}>Next</button>
      </div>
    </div>}
  </div>;
}

function shippingCell(row: ShippingRecord, key: string) {
  if (key === "priority") return <span className={row.priority === "high" ? "badge-err" : row.priority === "review" ? "badge-warn" : "badge-ok"}>{row.priority === "high" ? "High" : row.priority === "review" ? "Review" : "Clean"}</span>;
  if (key === "tracking_number") return <span className="font-medium text-dark-text">{row.tracking_number}</span>;
  if (key === "order_number") return <span className="font-semibold">{row.order_number || "—"}</span>;
  if (["ups_base_billed", "ups_adjustment", "ups_billed_amount", "shipstation_rated", "customer_paid_shipping"].includes(key)) return <span className={`tabular-nums ${key === "ups_adjustment" ? "text-amber-400" : ""}`}>{money(row[key as keyof ShippingRecord] as number | null)}</span>;
  if (["billed_vs_rated_delta", "billed_vs_paid_delta"].includes(key)) { const value = row[key as keyof ShippingRecord] as number | null; return <span className={`font-semibold tabular-nums ${(value || 0) > 0 ? "text-red-400" : "text-dark-text2"}`}>{signedMoney(value)}</span>; }
  if (key === "action") return <span className="font-semibold text-dark-accent">Review →</span>;
  const value = row[key as keyof ShippingRecord];
  return <span>{Array.isArray(value) ? value.join(", ") : String(value || "—")}</span>;
}

function CustomExceptionTable({ rows, limit, onOpen, config }: { rows: ShippingRecord[]; limit?: number; onOpen: (row: ShippingRecord, rows?: ShippingRecord[]) => void; config: DashboardTableCustomization }) {
  const pageSize = config.page_size || 50;
  const columns = config.columns.filter(column => column.visible).sort((a, b) => a.order - b.order);
  const [page, setPage] = useState(1);
  const paginated = !limit && rows.length > pageSize;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  useEffect(() => setPage(1), [rows, pageSize]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);
  const visible = limit ? rows.slice(0, limit) : paginated ? rows.slice((page - 1) * pageSize, page * pageSize) : rows;
  const firstRow = rows.length ? (page - 1) * pageSize + 1 : 0;
  const lastRow = Math.min(page * pageSize, rows.length);
  return <div><div className={`${limit ? "overflow-x-auto" : "max-h-[600px] overflow-auto rounded-lg border border-dark-border"}`}><ColorableTable id="ShippingCostControlPage-2"><table className="w-full text-left text-xs" style={{ minWidth: `${Math.max(900, columns.length * 145)}px` }}><thead className={`${limit ? "" : "sticky top-0 z-10 bg-dark-bg2"} border-b border-dark-border text-[10px] uppercase tracking-wider text-dark-text3`}><tr>{columns.map(column => <th className="whitespace-nowrap px-2 py-2.5" key={column.key}>{column.label}</th>)}</tr></thead><tbody className="divide-y divide-dark-border/50">{visible.map(row => <tr key={row.id} onClick={() => onOpen(row)} className="cursor-pointer hover:bg-dark-bg3/50 h-10">{columns.map(column => <td key={column.key} className="whitespace-nowrap px-2 py-2">{shippingCell(row, column.key)}</td>)}</tr>)}</tbody></table></ColorableTable>{!visible.length && <div className="py-12 text-center text-xs text-dark-text3">No shipping records found for this selection.</div>}</div>{paginated && <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-dark-text3"><span>Showing {firstRow}–{lastRow} of {rows.length} rows</span><div className="flex items-center gap-2"><button className="tdo-pager-btn" disabled={page === 1} onClick={() => setPage(current => Math.max(1, current - 1))}>Previous</button><span>Page {page} of {pageCount}</span><button className="tdo-pager-btn" disabled={page === pageCount} onClick={() => setPage(current => Math.min(pageCount, current + 1))}>Next</button></div></div>}</div>;
}

function matchesSavedView(row: ShippingRecord, view: SavedViewCustomization) {
  const raw = row[view.field as keyof ShippingRecord];
  if (view.operator === "greater_than" || view.operator === "less_than") {
    const left = Number(raw); const right = Number(view.value);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
    return view.operator === "greater_than" ? left > right : left < right;
  }
  const left = String(raw ?? "").toLowerCase(); const right = view.value.toLowerCase();
  if (view.operator === "contains") return left.includes(right);
  if (view.operator === "not_equals") return left !== right;
  return left === right;
}

function ConfigurableExceptionTable({ pinScope, rows, limit, onOpen, config, visibleColumnKeys, filtering, sorting, pagination, columnOrder = [], columnStyles = {} }: {
  pinScope: string;
  rows: ShippingRecord[]; limit?: number; onOpen: (row: ShippingRecord, rows?: ShippingRecord[]) => void;
  config: DashboardTableCustomization; visibleColumnKeys: Set<string>; filtering: boolean; sorting: boolean; pagination: boolean; columnOrder?: string[]; columnStyles?: Record<string, PanelColumnStyle>;
}) {
  const pageSize = config.page_size || 50;
  const columns = config.columns.filter(column => column.visible && visibleColumnKeys.has(column.key)).sort((a, b) => (columnOrder.indexOf(a.key) < 0 ? a.order + 1000 : columnOrder.indexOf(a.key)) - (columnOrder.indexOf(b.key) < 0 ? b.order + 1000 : columnOrder.indexOf(b.key)));
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState("");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [filterColumn, setFilterColumn] = useState("");
  const [filterValue, setFilterValue] = useState("");
  const cellValue = (row: ShippingRecord, key: string) => { const value = row[key as keyof ShippingRecord]; return Array.isArray(value) ? value.join(", ") : String(value ?? ""); };
  const filterOptions = useMemo(() => filterColumn ? [...new Set(rows.map(row => cellValue(row, filterColumn)).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).slice(0, 500) : [], [filterColumn, rows]);
  const filteredRows = useMemo(() => !filtering || !filterColumn || !filterValue ? rows : rows.filter(row => cellValue(row, filterColumn) === filterValue), [filterColumn, filtering, filterValue, rows]);
  const sortedRows = useMemo(() => !sorting || !sortKey ? filteredRows : [...filteredRows].sort((left, right) => {
    const a = left[sortKey as keyof ShippingRecord];
    const b = right[sortKey as keyof ShippingRecord];
    const comparison = typeof a === "number" && typeof b === "number"
      ? a - b
      : String(a ?? "").localeCompare(String(b ?? ""), undefined, { numeric: true });
    return sortDirection === "asc" ? comparison : -comparison;
  }), [filteredRows, sortDirection, sortKey, sorting]);
  const paginated = pagination && !limit && sortedRows.length > pageSize;
  const pageCount = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  useEffect(() => setPage(1), [rows, pageSize, sortKey, sortDirection, filterColumn, filterValue]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);
  const visible = limit ? sortedRows.slice(0, limit) : paginated ? sortedRows.slice((page - 1) * pageSize, page * pageSize) : sortedRows;
  const changeSort = (key: string) => {
    if (!sorting) return;
    if (sortKey === key) setSortDirection(current => current === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDirection("asc"); }
  };
  return <div>
    {filtering && !limit && <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-dark-border bg-dark-bg/40 p-2.5"><SlidersHorizontal size={14} className="text-dark-accent" /><ProductSelect value={filterColumn} onChange={event => { setFilterColumn(event.target.value); setFilterValue(""); }} className="input-field h-9 min-w-[180px]"><option value="">Filter a column…</option>{config.columns.filter(column => column.key !== "action").map(column => <option key={column.key} value={column.key}>{column.label}</option>)}</ProductSelect><ProductSelect disabled={!filterColumn} value={filterValue} onChange={event => setFilterValue(event.target.value)} className="input-field h-9 min-w-[200px] disabled:opacity-40"><option value="">All values</option>{filterOptions.map(value => <option key={value} value={value}>{value}</option>)}</ProductSelect>{filterValue && <button type="button" data-clear-filters onClick={() => { setFilterColumn(""); setFilterValue(""); }} className="btn-secondary">Clear filter</button>}<span className="ml-auto text-[10px] text-dark-text3">{sortedRows.length} matching rows</span></div>}
    <div className={`${limit ? "overflow-x-auto" : "max-h-[600px] overflow-auto rounded-lg border border-dark-border"}`}>
      <ColorableTable id="ShippingCostControlPage-3"><PinnableTable pinScope={pinScope} columns={columns.map(column => ({ key: column.key, label: columnStyles[`shipping:${column.key}`]?.label || column.label }))} className="w-full text-left text-xs" style={{ minWidth: `${Math.max(900, columns.length * 145)}px` }}>
        <thead className={`${limit ? "" : "sticky top-0 z-10 bg-dark-bg2"} border-b border-dark-border text-[10px] uppercase tracking-wider text-dark-text3`}><tr>{columns.map(column => <th className="whitespace-nowrap bg-dark-bg2 px-2 py-2.5" key={column.key} style={{ backgroundColor: columnStyles[`shipping:${column.key}`]?.color }}><button type="button" disabled={!sorting} onClick={() => changeSort(column.key)} className={`${PRODUCT_TABLE_HEADER_PILL} disabled:cursor-default`}>{columnStyles[`shipping:${column.key}`]?.emoji} {columnStyles[`shipping:${column.key}`]?.label || column.label}{sortKey === column.key ? (sortDirection === "asc" ? " ↑" : " ↓") : ""}</button></th>)}<PC.Headers /></tr></thead>
        <tbody className="divide-y divide-dark-border/50">{visible.map(row => <tr key={row.id} onClick={() => onOpen(row, sortedRows)} className="cursor-pointer hover:bg-dark-bg3/50 h-10">{columns.map(column => <td key={column.key} style={{ backgroundColor: columnStyles[`shipping:${column.key}`]?.color }} className="whitespace-nowrap px-2 py-2">{shippingCell(row, column.key)}</td>)}<PC.Cells rowId={`shipment:${row.id}`} /></tr>)}</tbody>
      </PinnableTable></ColorableTable>
      {!visible.length && <div className="py-12 text-center text-xs text-dark-text3">No shipping records found for this selection.</div>}
    </div>
    {paginated && <div className="mt-3 flex items-center justify-between gap-3 text-xs text-dark-text3"><span>Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, sortedRows.length)} of {sortedRows.length} rows</span><div className="flex items-center gap-2"><button className="tdo-pager-btn" disabled={page === 1} onClick={() => setPage(current => current - 1)}>Previous</button><span>Page {page} of {pageCount}</span><button className="tdo-pager-btn" disabled={page === pageCount} onClick={() => setPage(current => current + 1)}>Next</button></div></div>}
  </div>;
}

export default function ShippingCostControlPage() {
  const { customization } = useSectionCustomization("shipping-cost-control");
  const configUi = customization.config;
  const [addTabOpen, setAddTabOpen] = useState(false);
  const [data, setData] = useState<ShippingData | null>(null); const [error, setError] = useState(""); const [loading, setLoading] = useState(true);
  const [requestedView, setView] = useState<View>("overview"); const [periodKey, setPeriodKey] = useState(""); const [channel, setChannel] = useState("all"); const [exception, setException] = useState("all"); const [search, setSearch] = useState(""); const [selected, setSelected] = useState<ShippingRecord | null>(null);
  const view = isDashboardTabOn([], "shipping_cost_control", requestedView) ? requestedView : "overview";
  const ui = useMemo(() => ({ ...configUi, tools: configUi.tools_by_tab[view] || configUi.tools }), [configUi, view]);
  const [recordFilterColumn, setRecordFilterColumn] = useState(""); const [recordFilterValue, setRecordFilterValue] = useState("");
  const [visibleColumnList, setVisibleColumnList] = useUserPreferenceState<string[]>("shippingCost.visibleColumns", shippingTableColumns.map(([key]) => key));
  const visibleColumnKeys = new Set(visibleColumnList);
  const [columnOrder, setColumnOrder] = useUserPreferenceState<string[]>("shippingCost.columnOrder", shippingTableColumns.map(([key]) => key));
  const [columnStyles, setColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("shippingCost.columnStyles", {});
  const updateColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  const [modalTab, setModalTab] = useState("info");
  const [modalRows, setModalRows] = useState<ShippingRecord[]>([]);
  const openShippingRecord = (row: ShippingRecord, rows?: ShippingRecord[]) => { setSelected(row); setModalRows(rows || []); };
  const latestPeriodKeyRef = useRef("");
  const pendingTabRef = useRef("");
  const customizationApplied = useRef(false);
  const periodDefaultApplied = useRef(false);
  useEffect(() => { if (view !== "overview" && view !== "ledger") { setRecordFilterColumn(""); setRecordFilterValue(""); } }, [view]);
  const fetchData = useCallback((refresh = false, silent = false) => {
    if (!silent) setLoading(true);
    if (!silent) setError("");
    return loadShippingData(refresh).then(result => {
      setData(result);
      if (pendingTabRef.current && result.dynamic_tabs.some(tab => tab.tab_key === pendingTabRef.current)) {
        setView(`sheet:${pendingTabRef.current}`);
        pendingTabRef.current = "";
      }
      const latestKey = result.periods[0]?.key || "";
      setPeriodKey(current => {
        const previousLatest = latestPeriodKeyRef.current;
        latestPeriodKeyRef.current = latestKey;
        const currentStillExists = result.periods.some(period => period.key === current);
        if (!current || !currentStillExists || (previousLatest && current === previousLatest && latestKey && latestKey !== previousLatest)) {
          setChannel("all");
          setException("all");
          return latestKey;
        }
        return current;
      });
      return result;
    }).catch(e => { if (!silent) setError(e.message); return null; }).finally(() => { if (!silent) setLoading(false); });
  }, []);
  useEffect(() => { fetchData(); }, [fetchData]);
  const customizableTabs = useMemo<CustomizableTab[]>(() => [
    ...ui.tabs.filter(item => item.visible && isDashboardTabOn([], "shipping_cost_control", item.key) && ((data?.periods.length || 0) > 0 || item.key === "connection")).map(item => ({ id: item.key, label: ui.tab_labels[item.key] || item.label, order: item.order })),
    ...ui.saved_views.filter(item => item.visible && (data?.periods.length || 0) > 0).map(item => ({ id: `saved:${item.id}`, label: ui.tab_labels[`saved:${item.id}`] || item.label, order: item.order })),
    ...(ui.row_modal.enabled_by_sheet.__database_workspace__ ? [{ id: "database", label: ui.tab_labels.database || "Database", order: 900 }] : []),
    ...(data?.dynamic_tabs || []).map((item, index) => ({ id: `sheet:${item.tab_key}`, label: ui.tab_labels[`sheet:${item.tab_key}`] || item.label, order: 1000 + index, sheetTitle: item.tab_key })),
  ].sort((a, b) => {
    if (a.id === "connection") return 1;
    if (b.id === "connection") return -1;
    if (ui.tab_order?.length) {
      const ordA = ui.tab_order.indexOf(a.id);
      const ordB = ui.tab_order.indexOf(b.id);
      return (ordA === -1 ? 999 : ordA) - (ordB === -1 ? 999 : ordB);
    }
    return a.order - b.order;
  }), [data?.dynamic_tabs, data?.periods.length, ui.row_modal.enabled_by_sheet.__database_workspace__, ui.saved_views, ui.tab_labels, ui.tabs, ui.tab_order]);
  const visibleTabs = useMemo(() => {
    const shown = customizableTabs.filter(item => !ui.hidden_tabs.includes(item.id));
    return shown.length ? shown : customizableTabs.slice(0, 1);
  }, [customizableTabs, ui.hidden_tabs]);
  const inPanel = useWorkspaceSubtabs(visibleTabs.map(item => ({ key: item.id, label: item.label })), view, key => setView(key as never));
  useEffect(() => {
    if (customization.loading || !data || customizationApplied.current) return;
    customizationApplied.current = true;
    const preferred = visibleTabs.some(item => item.id === ui.general.default_tab) ? ui.general.default_tab : (visibleTabs[0]?.id || "overview");
    setView(preferred);
    setChannel(ui.filter_columns.includes("channel") ? (ui.default_filters.channel || "all") : "all");
    setException(ui.filter_columns.includes("exception") ? (ui.default_filters.exception || "all") : "all");
    setSearch("");
  }, [customization.loading, data, ui.general.default_tab, ui.default_filters, ui.filter_columns, visibleTabs]);
  useEffect(() => {
    if (!data || customization.loading || periodDefaultApplied.current) return;
    periodDefaultApplied.current = true;
    const requested = ui.filter_columns.includes("period") ? ui.default_filters.period : "latest";
    if (requested && requested !== "latest") {
      if (requested === "all" || requested === "__all__") setPeriodKey("__all__");
      else { const matched = data.periods.find(item => item.key === requested || item.tab.toLowerCase() === requested.toLowerCase()); if (matched) setPeriodKey(matched.key); }
    }
  }, [data, customization.loading, ui.default_filters.period, ui.filter_columns]);
  useEffect(() => { if (visibleTabs.length && !visibleTabs.some(item => item.id === view)) setView(visibleTabs[0].id); }, [visibleTabs, view]);
  const allPeriods = useMemo<ShippingPeriod | undefined>(() => {
    if (!data?.periods.length) return undefined;
    return {
      key: "__all__", tab: "all-periods", invoice_date: data.periods[0]?.invoice_date || null,
      invoice_number: "", invoice_total: data.periods.reduce((total, item) => total + (item.invoice_total ?? metrics(item.records, null).billed), 0),
      records: data.periods.flatMap(item => item.records),
    };
  }, [data]);
  const period = useMemo(() => periodKey === "__all__" ? allPeriods : data?.periods.find(p => p.key === periodKey) || data?.periods[0], [data, periodKey, allPeriods]);
  const channels = useMemo(() => [...new Set(period?.records.map(r => r.channel) || [])].sort(), [period]);
  const exceptions = useMemo(() => [...new Set(period?.records.flatMap(r => r.normalized_exceptions) || [])].sort(), [period]);
  useEffect(() => { if (channel !== "all" && !channels.includes(channel)) setChannel("all"); }, [channel, channels]);
  useEffect(() => { if (exception !== "all" && !exceptions.includes(exception)) setException("all"); }, [exception, exceptions]);
  const recordFilterText = (row: ShippingRecord, key: string) => { const value = row[key as keyof ShippingRecord]; return Array.isArray(value) ? value.join(", ") : String(value ?? ""); };
  const recordFilterOptions = useMemo(() => recordFilterColumn ? [...new Set((period?.records || []).map(row => recordFilterText(row, recordFilterColumn)).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).slice(0, 500) : [], [period, recordFilterColumn]);
  useEffect(() => { if (recordFilterValue && !recordFilterOptions.includes(recordFilterValue)) setRecordFilterValue(""); }, [recordFilterOptions, recordFilterValue]);
  const filtered = useMemo(() => (period?.records || []).filter(row => (channel === "all" || row.channel === channel) && (exception === "all" || row.normalized_exceptions.includes(exception)) && (!search || `${row.order_number} ${row.tracking_number} ${row.channel}`.toLowerCase().includes(search.toLowerCase())) && (!recordFilterColumn || !recordFilterValue || recordFilterText(row, recordFilterColumn) === recordFilterValue)), [period, channel, exception, search, recordFilterColumn, recordFilterValue]);
  const ledgerPeriods = useMemo(() => !recordFilterColumn || !recordFilterValue ? (data?.periods || []) : (data?.periods || []).filter(item => item.records.some(row => recordFilterText(row, recordFilterColumn) === recordFilterValue)), [data?.periods, recordFilterColumn, recordFilterValue]);
  const activeSavedView = useMemo(() => view.startsWith("saved:") ? ui.saved_views.find(item => item.id === view.slice(6)) : undefined, [view, ui.saved_views]);
  const activeDynamicTab = useMemo(() => view.startsWith("sheet:") ? data?.dynamic_tabs.find(item => item.tab_key === view.slice(6)) : undefined, [data?.dynamic_tabs, view]);
  const savedViewRows = useMemo(() => activeSavedView ? filtered.filter(row => matchesSavedView(row, activeSavedView)) : [], [activeSavedView, filtered]);
  const savedViewTable = useMemo(() => activeSavedView && activeSavedView.columns.length ? { ...ui.tables.exceptions, columns: ui.tables.exceptions.columns.map(column => ({ ...column, visible: activeSavedView.columns.includes(column.key) })) } : ui.tables.exceptions, [activeSavedView, ui.tables.exceptions]);
  const exportRows = activeSavedView ? savedViewRows : filtered;
  const summary = useMemo(() => metrics(filtered, channel === "all" && exception === "all" && !search ? period?.invoice_total ?? null : null), [filtered, period, channel, exception, search]);
  const latest = period?.invoice_date ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(`${period.invoice_date}T00:00:00`)) : "—";
  const sheetUrl = activeDynamicTab?.sheet_url || data?.sheet_url || (data?.spreadsheet_id ? `https://docs.google.com/spreadsheets/d/${data.spreadsheet_id}/edit` : "");
  const nativeKeys = [...columnOrder, ...shippingTableColumns.map(([key]) => key).filter(key => !columnOrder.includes(key))].filter(key => shippingTableColumns.some(([candidate]) => candidate === key));
  const labelFor = (key: string) => columnStyles[`shipping:${key}`]?.label || shippingTableColumns.find(([candidate]) => candidate === key)?.[1] || key;
  const keyFor = (label: string) => nativeKeys.find(key => labelFor(key) === label);
  const nativeColumns: FiltersColumnsConfig = {
    columns: nativeKeys.map(labelFor), visibleColumns: nativeKeys.filter(key => visibleColumnKeys.has(key)).map(labelFor),
    onToggleColumn: label => { const key = keyFor(label); if (key) setVisibleColumnList(previous => previous.includes(key) ? previous.length > 1 ? previous.filter(item => item !== key) : previous : [...previous, key]); },
    onDeleteColumn: label => { const key = keyFor(label); if (key) setVisibleColumnList(previous => previous.length > 1 ? previous.filter(item => item !== key) : previous); },
    onShowAll: () => setVisibleColumnList(nativeKeys),
    onReset: () => { setVisibleColumnList(shippingTableColumns.map(([key]) => key)); setColumnOrder(shippingTableColumns.map(([key]) => key)); },
    onReorder: (source, target) => { const from = keyFor(source), to = keyFor(target); if (!from || !to) return; const targetIndex = nativeKeys.indexOf(to); const next = nativeKeys.filter(key => key !== from); next.splice(targetIndex, 0, from); setColumnOrder(next); },
    columnOverrides: Object.fromEntries(nativeKeys.map(key => [labelFor(key), columnStyles[`shipping:${key}`] || {}])),
    onUpdateOverride: (label, patch) => { const key = keyFor(label); if (key) updateColumnStyle(`shipping:${key}`, { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }); },
  };
  const selectedIndex = modalRows.findIndex(row => row.id === selected?.id);
  const maxCost = Math.max(summary.quoted, summary.base || 0, summary.billed, 1);
  const sectionSetting = (key: string) => ui.sections.find(item => item.key === key) || { key, label: key, visible: true, order: 0 };
  const metricCards: Record<string, ReactNode> = {
    invoice_total: <MetricCard label={ui.metrics.find(item => item.key === "invoice_total")?.label || "Invoice total"} value={money(summary.invoiceTotal)} detail={`${summary.shipmentCount} outbound shipments`} />,
    variance: <MetricCard label={ui.metrics.find(item => item.key === "variance")?.label || "UPS vs. ShipStation rate"} value={signedMoney(summary.variance)} detail={summary.variancePct == null ? "Quoted rate unavailable" : `${(summary.variancePct * 100).toFixed(1)}% ${summary.variance >= 0 ? "above" : "below"} quoted rates`} tone={Math.abs(summary.variance) >= ui.display.variance_danger ? "danger" : Math.abs(summary.variance) >= ui.display.variance_warning ? "warning" : "default"} />,
    collected: <MetricCard label={ui.metrics.find(item => item.key === "collected")?.label || "Customer shipping collected"} value={money(summary.collected)} detail={`${summary.collectedCount} of ${summary.shipmentCount} records available`} />,
    exception_count: <MetricCard label={ui.metrics.find(item => item.key === "exception_count")?.label || "Needs accounting action"} value={String(summary.exceptionCount)} detail="records requiring review" tone="warning" />,
  };
  const frame = (children: ReactNode) => (
    <PageLoadingBoundary scope="page" skeletonKey="shipping_cost_control" tab={view} name={ui.general.display_name} loading={(loading || customization.loading) && !data} error={Boolean(error)}>
      <PC.Provider columnStyles={columnStyles} onColumnStyleChange={updateColumnStyle} panelKey="warehouse.shipping_orders" pinScope={ui.tools.table && view === "ledger" ? "ledger" : undefined} baseVisibility={view === "ledger"} allowCustom={!activeDynamicTab && view !== "database" && view !== "connection"}>{children}</PC.Provider>
    </PageLoadingBoundary>
  );
  if (error && !data && view !== "database") return frame(<div className="flex h-full items-center justify-center p-6"><div className="card max-w-md text-center"><AlertTriangle className="mx-auto text-red-400" /><h2 className="mt-3 font-semibold">Unable to load shipping data</h2><p className="mt-1 text-xs text-dark-text3">{error}</p><button className="btn-primary mx-auto mt-4" disabled={loading} onClick={() => fetchData()}>Try again</button></div></div>);
  const tableFilters = (<OrdersFilters><div className="orders-filter-row flex flex-wrap items-center gap-2">
        {ui.tools.search && <label className="relative min-w-[220px] shrink-0"><Search className="absolute left-3 top-2.5 text-dark-text3" size={14} /><input className="input-field h-9 w-full pl-9" placeholder="Search order or tracking" value={search} onChange={e => setSearch(e.target.value)} /></label>}
        {ui.tools.filter && ui.filter_columns.includes("period") && <DashboardDropdown label="Select invoice" icon={CalendarDays} value={period?.key || ""} options={[{ value: "__all__", label: "All invoice periods" }, ...(data?.periods || []).map(p => ({ value: p.key, label: periodLabel(p) }))]} onChange={value => { setPeriodKey(value); setChannel("all"); setException("all"); }} />}
        {ui.tools.filter && ui.filter_columns.includes("channel") && <DashboardDropdown label="All channels" value={channel} options={[{ value: "all", label: "All channels" }, ...channels.map(value => ({ value, label: value }))]} onChange={setChannel} />}
        {ui.tools.filter && ui.filter_columns.includes("exception") && <DashboardDropdown label="All exceptions" value={exception} options={[{ value: "all", label: "All exceptions" }, ...exceptions.map(value => ({ value, label: value }))]} onChange={setException} />}
        {ui.tools.filter && (view === "overview" || view === "ledger") && <><ProductSelect value={recordFilterColumn} onChange={event => { setRecordFilterColumn(event.target.value); setRecordFilterValue(""); }} className="input-field h-9 min-w-[180px] shrink-0"><option value="">Filter a column…</option>{shippingTableColumns.filter(([key]) => key !== "action").map(([key, label]) => <option key={key} value={key}>{label}</option>)}</ProductSelect><ProductSelect disabled={!recordFilterColumn} value={recordFilterValue} onChange={event => setRecordFilterValue(event.target.value)} className="input-field h-9 min-w-[190px] shrink-0 disabled:opacity-40"><option value="">All values</option>{recordFilterOptions.map(value => <option key={value} value={value}>{value}</option>)}</ProductSelect>{recordFilterValue && <button type="button" data-clear-filters onClick={() => { setRecordFilterColumn(""); setRecordFilterValue(""); }} className="btn-secondary h-9 shrink-0">Clear</button>}</>}
        </div></OrdersFilters>);
  return frame(<div className="h-full overflow-y-auto bg-dark-bg p-4 md:p-6 [&_th]:text-center [&_td]:text-center [&_td]:align-middle [&_td_button]:text-center [&_td_.flex]:justify-center [&_td_.inline-flex]:justify-center">
    {error && view !== "database" && <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-rose-400/20 bg-rose-500/5 p-3 text-xs text-dark-text2"><span>{error}</span><button type="button" className="btn-secondary shrink-0" disabled={loading} onClick={() => fetchData()}>Retry</button></div>}
    <div className="w-full min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-4"><OrdersPageTitle><div><div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-dark-accent"><Truck size={16} />{ui.general.display_name}</div><p className="mt-1 text-xs text-dark-text3">{ui.general.description} · Latest reconciliation: {latest}</p></div></OrdersPageTitle>
        <OrdersToolbar><FilterToolbar
          pinned={<PC.Pinned />}
          columns={ui.tools.columns && !activeDynamicTab && view !== "database" && view !== "connection" && <PC.MasterToolbar native={view === "ledger" ? undefined : nativeColumns} onRenameNative={data?.can_edit ? (label, next) => { const key = keyFor(label); if (key) updateColumnStyle(`shipping:${key}`, { label: next }); } : undefined} />}
          actions={<>{customization.canCustomize && <><button className="btn-secondary inline-flex h-9 w-9 shrink-0 items-center justify-center px-0" title="Add dashboard tab" aria-label="Add dashboard tab" onClick={() => setAddTabOpen(true)}><Plus size={16} /></button></>}{view !== "database" && sheetUrl && <a href={sheetUrl} target="_blank" rel="noopener noreferrer" className="btn-secondary inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap px-3"><ExternalLink size={14} />Open Sheet</a>}</>}
          exportAction={view !== "database" && ui.tools.show_export && <button className="group inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-indigo-500/35 bg-indigo-500/10 px-3 text-xs font-semibold text-indigo-400 shadow-sm transition-colors hover:border-indigo-500/60 hover:bg-indigo-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40" onClick={() => exportVisibleRows(exportRows, `shipping-${period?.tab || "export"}`)}><span className="flex h-5 w-5 items-center justify-center rounded-md bg-indigo-600 text-white shadow-sm"><Download size={12} strokeWidth={2.2} /></span><span>Export Excel</span></button>}
          refresh={view !== "database" && ui.tools.show_sync ? { onRefresh: () => fetchData(true), disabled: loading, label: "Sync Sheet" } : undefined}
        /></OrdersToolbar>
      </div>
      <div className={inPanel ? "contents" : "mt-5 flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-dark-border pb-4"}>
        {!inPanel && <div className="flex shrink-0 items-center gap-1">{visibleTabs.map(item => <button key={item.id} onClick={() => setView(item.id)} className={`whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold ${view === item.id ? "bg-dark-accent text-white" : "text-dark-text2 hover:bg-dark-bg3"}`}>{item.label}</button>)}</div>}

      </div>
      {view === "overview" && <div className="mt-4 grid gap-3 lg:grid-cols-2">
        {sectionSetting("metric_cards").visible && <div className="grid gap-3 sm:grid-cols-2 lg:col-span-2 xl:grid-cols-4" style={{ order: sectionSetting("metric_cards").order }}>{ui.metrics.filter(item => item.visible).sort((a, b) => a.order - b.order).map(item => <Fragment key={item.key}>{metricCards[item.key]}</Fragment>)}</div>}
        {sectionSetting("cost_comparison").visible && <section className="card" style={{ order: sectionSetting("cost_comparison").order }}><h2 className="text-base font-bold">{sectionSetting("cost_comparison").label}</h2><p className="text-xs text-dark-text3">Outbound charges including matched adjustments</p><div className="mt-5 space-y-5">{[["ShipStation quoted", summary.quoted, "bg-indigo-400"], ["UPS base charges", summary.base, "bg-blue-500"], ["UPS final incl. corrections", summary.billed, "bg-amber-500"]].map(([label, value, color]) => <div key={String(label)}><div className="mb-1.5 flex justify-between text-xs"><span>{label}</span><span className="font-semibold tabular-nums">{money(value as number | null)}</span></div><div className="h-2 overflow-hidden rounded-full bg-dark-bg3"><div className={`h-full rounded-full ${color}`} style={{ width: value == null ? "0%" : `${Math.max(2, (Number(value) / maxCost) * 100)}%` }} /></div></div>)}</div></section>}
        {sectionSetting("variance_drivers").visible && <section className="card" style={{ order: sectionSetting("variance_drivers").order }}><h2 className="text-base font-bold">{sectionSetting("variance_drivers").label}</h2><p className="text-xs text-dark-text3">Amount, not number of packages</p><div className="mt-4 space-y-3">{summary.drivers.slice(0, 5).map((driver, index) => <div className="flex items-center justify-between text-xs" key={driver.name}><span className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${index === 0 ? "bg-amber-500" : "bg-dark-accent"}`} />{driver.name}</span><span><strong>{money(driver.amount)}</strong> <span className="ml-1 text-dark-text3">{driver.count} records</span></span></div>)}{!summary.drivers.length && <p className="py-5 text-center text-xs text-dark-text3">No exception variance in this selection.</p>}</div>{summary.drivers[0] && <div className="mt-5 border-l-2 border-amber-500 bg-amber-500/10 p-3 text-xs"><strong>Primary driver:</strong> {summary.drivers[0].name}. {summary.drivers[0].count} records carry {money(summary.drivers[0].amount)}.</div>}</section>}
        {ui.tools.table && sectionSetting("exception_preview").visible && <section className="card lg:col-span-2" style={{ order: sectionSetting("exception_preview").order }}><div className="flex items-center justify-between"><div><h2 className="text-base font-bold">{sectionSetting("exception_preview").label}</h2><p className="text-xs text-dark-text3">Select a row to review evidence and disposition.</p></div><button className="btn-secondary" onClick={() => setView("exceptions")}>View all exceptions</button></div><div className="mt-3">{tableFilters}<ConfigurableExceptionTable pinScope="shipping:overview" rows={summary.exceptionRecords} limit={5} onOpen={openShippingRecord} config={ui.tables.exceptions} visibleColumnKeys={visibleColumnKeys} columnOrder={columnOrder} columnStyles={columnStyles} filtering={ui.tools.filter} sorting={ui.tools.sorting} pagination={ui.tools.pagination} /></div></section>}
      </div>}
      {!activeDynamicTab && view !== "overview" && view !== "database" && view !== "connection" && tableFilters}
      {view === "ledger" && <section className="card mt-4 overflow-x-auto"><h2 className="text-base font-bold">Invoice ledger</h2>{ui.tools.table && <ColorableTable id="ShippingCostControlPage-4"><table className="mt-4 w-full min-w-[1000px] border-separate border-spacing-0 text-xs"><thead className="border-b border-dark-border text-left text-[10px] uppercase tracking-wider text-dark-text3"><tr><PC.Headers>{["Invoice / date", "Shipments", "Invoice total", "SS quoted", "UPS base", "Adjustments", "UPS final", "Collected", "Variance", "Exceptions", "Status"].map(h => <th className="px-2 py-2.5" key={h}>{h}</th>)}</PC.Headers></tr></thead><tbody className="divide-y divide-dark-border/50">{ledgerPeriods.map(p => { const m = metrics(p.records, p.invoice_total); return <tr key={p.key} onClick={() => { setPeriodKey(p.key); setView("overview"); }} className="cursor-pointer hover:bg-dark-bg3/50 h-10"><PC.Cells rowId={`invoice:${p.key}`}><td className="px-2 py-2 font-semibold">{periodLabel(p)}</td><td className="px-2">{m.shipmentCount}</td><td className="px-2">{money(m.invoiceTotal)}</td><td className="px-2">{money(m.quoted)}</td><td className="px-2">{money(m.base)}</td><td className="px-2">{money(m.adjustments)}</td><td className="px-2">{money(m.billed)}</td><td className="px-2">{money(m.collected)}</td><td className="px-2 text-red-400">{signedMoney(m.variance)}</td><td className="px-2">{m.exceptionCount}</td><td className="px-2"><span className={m.exceptionCount ? "badge-warn" : "badge-ok"}>{m.exceptionCount ? "Needs review" : "Reconciled"}</span></td></PC.Cells></tr>; })}</tbody></table></ColorableTable>}</section>}
      {view === "exceptions" && <section className="card mt-4"><div className="flex items-center gap-2"><SlidersHorizontal size={16} className="text-dark-accent" /><div><h2 className="text-base font-bold">Exception Queue</h2><p className="text-xs text-dark-text3">{summary.exceptionCount} records in the current selection</p></div></div>{ui.tools.table && <div className="mt-3"><ConfigurableExceptionTable pinScope="shipping:exceptions" rows={summary.exceptionRecords} onOpen={openShippingRecord} config={ui.tables.exceptions} visibleColumnKeys={visibleColumnKeys} columnOrder={columnOrder} columnStyles={columnStyles} filtering={ui.tools.filter} sorting={ui.tools.sorting} pagination={ui.tools.pagination} /></div>}</section>}
      {view === "adjustments" && <section className="card mt-4"><div><h2 className="text-base font-bold">Carrier Adjustments</h2><p className="text-xs text-dark-text3">Matched UPS corrections for the current selection · {money(summary.adjustments)}</p></div>{summary.adjustments == null && <div className="mt-4 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>This invoice period does not provide UPS Base Billed or UPS Adjustment values. Rows can only be identified from correction flags.</span></div>}{ui.tools.table && <div className="mt-4"><ConfigurableExceptionTable pinScope="shipping:adjustments" rows={filtered.filter(r => (r.ups_adjustment || 0) !== 0 || r.normalized_exceptions.some(e => /correction|audit/i.test(e)))} onOpen={openShippingRecord} config={ui.tables.adjustments} visibleColumnKeys={visibleColumnKeys} columnOrder={columnOrder} columnStyles={columnStyles} filtering={ui.tools.filter} sorting={ui.tools.sorting} pagination={ui.tools.pagination} /></div>}</section>}
      {activeSavedView && <section className="card mt-4"><div className="flex items-center justify-between gap-3"><div><h2 className="text-base font-bold">{activeSavedView.label}</h2><p className="text-xs text-dark-text3">Saved view · {savedViewRows.length} matching records</p></div></div>{ui.tools.table && <div className="mt-4"><ConfigurableExceptionTable pinScope={"shipping:saved:" + view} rows={savedViewRows} onOpen={openShippingRecord} config={savedViewTable} visibleColumnKeys={visibleColumnKeys} columnOrder={columnOrder} columnStyles={columnStyles} filtering={ui.tools.filter} sorting={ui.tools.sorting} pagination={ui.tools.pagination} /></div>}</section>}
      {activeDynamicTab && <section className="card mt-4"><div className="mb-4"><h2 className="text-base font-bold">{ui.tab_labels[`sheet:${activeDynamicTab.tab_key}`] || activeDynamicTab.label}</h2><p className="text-xs text-dark-text3">{activeDynamicTab.connection_name} · {activeDynamicTab.title} · {activeDynamicTab.row_count} rows</p></div><DynamicSheetTable key={activeDynamicTab.tab_key} connectionId={activeDynamicTab.connection_id} tabTitle={activeDynamicTab.title} headers={activeDynamicTab.headers} rows={activeDynamicTab.rows} tools={ui.tools} canEdit={Boolean(data?.can_edit)} showKpis={data?.dynamic_tabs[0]?.tab_key === activeDynamicTab.tab_key} modalTabs={configUi.row_modal.tabs_by_sheet[activeDynamicTab.tab_key] || configUi.row_modal.tabs_by_sheet[activeDynamicTab.title] || []} columnColorRules={configUi.row_modal.column_color_rules_by_sheet[activeDynamicTab.tab_key] || configUi.row_modal.column_color_rules_by_sheet[activeDynamicTab.title] || {}} canCustomizeModal={customization.canCustomize} onModalTabsChange={async tabs => { await customization.save({ ...configUi, row_modal: { ...configUi.row_modal, tabs_by_sheet: { ...configUi.row_modal.tabs_by_sheet, [activeDynamicTab.tab_key]: tabs } } }); }} onColumnColorRulesChange={async rules => { await customization.save({ ...configUi, row_modal: { ...configUi.row_modal, column_color_rules_by_sheet: { ...configUi.row_modal.column_color_rules_by_sheet, [activeDynamicTab.tab_key]: rules } } }); }} onChanged={async () => { await fetchData(true, true); }} /></section>}
      {view === "database" && <section className="mt-4 min-h-[640px] overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-4"><div className="mb-3 flex items-center gap-2 text-xs font-semibold text-dark-text2"><Database size={14} className="text-emerald-400" />Application database workspace</div><div className="h-[calc(100vh-255px)] min-h-[570px]"><SectionCustomizationWorkspace sectionKey="shipping-cost-control" mode="database" /></div></section>}
      {view === "connection" && <SectionCustomizationWorkspace sectionKey="shipping-cost-control" className="mt-4" fallbackSheetUrl={sheetUrl} onSheetsChanged={async expectation => { const refreshed = await fetchData(true); if (!expectation) return; const visibleTitles = new Set((refreshed?.dynamic_tabs || []).filter(tab => tab.connection_id === expectation.connectionId).map(tab => tab.title)); if (!refreshed || refreshed.active_connection_id !== expectation.connectionId || expectation.visibleTabTitles.some(title => !visibleTitles.has(title))) throw new Error("The connection was saved, but its selected worksheet tabs have not finished loading. Please try Sync Sheet."); await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))); }} />}
    </div>{selected && <ExceptionModal row={selected} canEdit={Boolean(data?.can_edit)} selectedTab={modalTab} onTabChange={setModalTab} position={selectedIndex >= 0 ? selectedIndex + 1 : 1} total={modalRows.length || 1} onPrevious={selectedIndex > 0 ? () => setSelected(modalRows[selectedIndex - 1]) : undefined} onNext={selectedIndex >= 0 && selectedIndex < modalRows.length - 1 ? () => setSelected(modalRows[selectedIndex + 1]) : undefined} onClose={() => setSelected(null)} />}{customization.canCustomize && <><AddShippingTabModal open={addTabOpen} connections={data?.connections || []} onClose={() => setAddTabOpen(false)} onCreated={async (tabKey, label) => { if (tabKey === "database") { await customization.save({ ...configUi, tab_labels: { ...configUi.tab_labels, database: label || "Database" }, row_modal: { ...configUi.row_modal, enabled_by_sheet: { ...configUi.row_modal.enabled_by_sheet, __database_workspace__: true } } }); setView("database"); return; } pendingTabRef.current = tabKey; await fetchData(true); }} /></>}
  </div>);
}
