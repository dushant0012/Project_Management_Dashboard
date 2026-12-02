import ColorableTable from "../../table/ColorableTable";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ClipboardList, Clock3, ExternalLink, Link2, PackageCheck, ShieldCheck, Truck, Warehouse } from "lucide-react";
import { ProductTablePagination } from "../../ProductTableChrome";
import { EmojiLibraryPicker } from "../EmojiLibraryPicker";
import { Filters, useCustomPageColumnOverrides } from "../Filters";
import { CollectionSkeleton } from "../../../pages/skeletons/OperationsSkeletons";
import { api } from "../../../lib/api";
import { OrderDetailPanel } from "./OrderDetailPanel";
import { OrderSourceActionDialog } from "./OrderSourceActionDialog";
import { ORDER_QUEUES, ORDER_REFRESH_INTERVAL_MS, WORK_STATUSES, orderManagementApi, type OrderColumnMetadata, type OrderDashboard, type OrderQueue, type OrderRecord } from "./orderManagementApi";
import { EMPTY_ORDER_FILTERS, errorMessage, filterOrderRows, formatOrderTimestamp, locationFor, safeSheetLink, sourceSummary, storesFor, vendorsFor, type OrderFilters } from "./orderManagementHelpers";

type Props = { pageId: string; embedded?: boolean; titleOverride?: string };
type SourceAction = { type: "item" | "column" | "connection"; dashboard: OrderDashboard; queue: OrderQueue };
const PAGE_SIZE = 50;
const LOOKUP_POLL_INTERVAL_MS = 4_000;
const QUEUE_HINTS: Record<string, string> = {
  Pickups: "Vendor items to order, collect and receive. Received does not mean shipped.",
  "Pick List": "In-house items to pull. Warehouse, Sale Items / Numeros and Wholesale stay in their own groups.",
  "RF Hold Orders": "Confirm policy exceptions, customer contact and agreement before resolving the hold.",
  RISKEY: "Review the system's flags and record a human decision. No automatic approval.",
};

const QUEUE_PRESENTATION = {
  Pickups: { icon: Truck, description: "Vendor collection" },
  "Pick List": { icon: Warehouse, description: "Warehouse picking" },
  "RF Hold Orders": { icon: ClipboardList, description: "Policy & customer follow-up" },
  RISKEY: { icon: ShieldCheck, description: "Flagged order review" },
};

function WorkStatusBadge({ status }: { status: string }) {
  const tone = status === "Complete" ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300" : status === "In progress" ? "bg-amber-500/10 text-amber-600 dark:text-amber-300" : "bg-dark-bg3 text-dark-text2";
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${tone}`}><span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />{status}</span>;
}

function OrderEmojiCell({ value, disabled, saving, onChange }: { value: string; disabled: boolean; saving: boolean; onChange: (value: string) => void }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  if (disabled) return <span className="text-base" title={value || "No emoji"}>{value || "—"}</span>;
  return <details ref={detailsRef} data-interactive-cell="true" className="group/order-emoji relative inline-block" onClickCapture={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <summary data-interactive-cell="true" onClick={event => event.stopPropagation()} className="grid h-8 min-w-8 cursor-pointer list-none place-items-center rounded-md border border-dark-border bg-dark-bg3 px-1 text-base hover:bg-dark-bg [&::-webkit-details-marker]:hidden" title="Choose an emoji">{saving ? "…" : value || "+"}</summary>
    <span className="absolute left-0 top-full z-50 mt-1.5 hidden w-[300px] overflow-hidden rounded-lg border border-dark-border bg-dark-bg2 p-2 text-left shadow-xl shadow-black/40 group-open/order-emoji:block">
      <EmojiLibraryPicker height={280} onSelect={emoji => { onChange(emoji); detailsRef.current?.removeAttribute("open"); }} />
      {value && <button type="button" onClick={() => { onChange(""); detailsRef.current?.removeAttribute("open"); }} className="mt-2 h-8 w-full rounded-md border border-dark-border text-[10px] font-semibold text-dark-text3 hover:bg-dark-bg3">Reset emoji</button>}
    </span>
  </details>;
}

function OrderColorCell({ value, disabled, saving, onChange, onApplyColumn }: { value: string; disabled: boolean; saving: boolean; onChange: (value: string) => void; onApplyColumn?: (color: string) => void }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const color = /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : "";
  const [selectedColor, setSelectedColor] = useState(color || "#6366F1");
  useEffect(() => {
    setSelectedColor((/^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : "") || "#6366F1");
  }, [value]);

  if (disabled) return <span data-interactive-cell="true" onClick={event => event.stopPropagation()} className="inline-flex items-center"><span className="h-6 w-6 rounded-md border border-black/15 shadow-sm" style={{ backgroundColor: color || "transparent" }} title={color || "—"} /></span>;

  return <details ref={detailsRef} data-interactive-cell="true" className="group/order-color relative inline-block" onClickCapture={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <summary data-interactive-cell="true" onClick={event => event.stopPropagation()} className="inline-flex h-8 w-9 cursor-pointer list-none items-center justify-center rounded-md border border-dark-border bg-dark-bg3 p-1 hover:bg-dark-bg [&::-webkit-details-marker]:hidden" title={color || "Choose a color"}>
      <span className="h-5 w-5 shrink-0 rounded border border-black/15 shadow-sm" style={{ backgroundColor: color || "transparent", backgroundImage: color ? undefined : "linear-gradient(135deg, transparent 43%, #94a3b8 44%, #94a3b8 56%, transparent 57%)" }} />
    </summary>
    <span className="absolute left-0 top-full z-50 mt-1.5 hidden w-[250px] space-y-2.5 rounded-lg border border-dark-border bg-dark-bg2 p-3 text-left shadow-xl shadow-black/40 ring-1 ring-white/5 group-open/order-color:block">
      <span className="block text-[10px] font-bold uppercase tracking-wider text-dark-text2">Choose color</span>
      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-dark-border bg-dark-bg px-2.5 py-1.5 hover:bg-dark-bg3">
        <span className="text-[11px] font-medium text-dark-text3">Color picker</span>
        <input type="color" value={selectedColor} disabled={saving} onChange={event => setSelectedColor(event.target.value.toUpperCase())} className="h-7 w-10 cursor-pointer rounded border-0 bg-transparent p-0" aria-label="Choose color" />
      </label>
      <div className="pt-1">
        <span className="mb-1.5 block text-[9px] font-semibold uppercase tracking-wider text-dark-text3">Where do you want to apply?</span>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" disabled={saving} onClick={() => { onChange(selectedColor); detailsRef.current?.removeAttribute("open"); }} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-2 text-center text-[10px] font-bold text-dark-text transition-colors hover:border-indigo-400 hover:text-indigo-400 disabled:opacity-50">
            This cell
          </button>
          <button type="button" disabled={saving || !onApplyColumn} onClick={() => {
            if (onApplyColumn) {
              onApplyColumn(selectedColor);
            } else {
              onChange(selectedColor);
            }
            detailsRef.current?.removeAttribute("open");
          }} className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-2 text-center text-[10px] font-bold text-indigo-300 transition-colors hover:bg-indigo-500/25 disabled:opacity-50">
            Whole column
          </button>
        </div>
      </div>
      {color && <div className="border-t border-dark-border/80 pt-2 text-[10px]">
        <button type="button" disabled={saving} onClick={() => { onChange(""); detailsRef.current?.removeAttribute("open"); }} className="font-semibold text-dark-text3 hover:text-red-400 disabled:opacity-50">
          Reset cell
        </button>
      </div>}
    </span>
  </details>;
}

function OrderCustomCell({ value, column, disabled, saving, onChange, onApplyColumn }: { value: string; column: OrderColumnMetadata; disabled: boolean; saving: boolean; onChange: (value: string) => void; onApplyColumn?: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (!saving && draft !== value) onChange(draft); };
  if (column.ui_type === "emoji") return <OrderEmojiCell value={value} disabled={disabled} saving={saving} onChange={onChange} />;
  if (column.ui_type === "color") return <OrderColorCell value={value} disabled={disabled} saving={saving} onChange={onChange} onApplyColumn={onApplyColumn} />;
  if (column.ui_type === "dropdown") return <select value={value} disabled={disabled || saving} onClick={event => event.stopPropagation()} onChange={event => onChange(event.target.value)} className="input-field h-8 min-w-28 text-[11px]"><option value="">—</option>{column.options.map(option => <option key={option}>{option}</option>)}</select>;
  if (column.ui_type === "boolean") return <input type="checkbox" checked={/^(true|yes|1)$/i.test(value)} disabled={disabled || saving} onClick={event => event.stopPropagation()} onChange={event => onChange(event.target.checked ? "true" : "false")} className="h-4 w-4 accent-indigo-600" aria-label={`${column.name}: ${value ? "checked" : "not checked"}`} />;
  if (disabled) return column.ui_type === "url" && /^(https?:\/\/|www\.)/i.test(value) ? <a href={value.startsWith("www.") ? `https://${value}` : value} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()} className="text-indigo-500 hover:underline">Open</a> : <span className="whitespace-pre-wrap break-words">{value || "—"}</span>;
  return <input
    type={column.ui_type === "date" ? "date" : column.ui_type === "url" ? "url" : "text"}
    value={draft}
    disabled={saving}
    onClick={event => event.stopPropagation()}
    onChange={event => setDraft(event.target.value)}
    onBlur={commit}
    onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { setDraft(value); event.currentTarget.blur(); } }}
    className="input-field h-8 min-w-32 text-[11px]"
    placeholder={saving ? "Saving…" : "Add value"}
  />;
}

export function OrderManagementPage({ pageId, embedded = false, titleOverride }: Props) {
  const [dashboard, setDashboard] = useState<OrderDashboard | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [queueName, setQueueName] = useState<string>(ORDER_QUEUES[0]);
  const [filters, setFilters] = useState<OrderFilters>({ ...EMPTY_ORDER_FILTERS });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<{ record: OrderRecord; workbookUrl: string } | null>(null);
  const [action, setAction] = useState<SourceAction | null>(null);
  const [savingCell, setSavingCell] = useState("");
  const [cellError, setCellError] = useState("");
  const [hiddenColumns, setHiddenColumnsState] = useState<string[]>([]);
  useEffect(() => {
    let alive = true; setHiddenColumnsState([]);
    api.customPages.getWorkspace(pageId).then(({ config }) => { if (alive && Array.isArray(config.order_hidden_columns)) setHiddenColumnsState(config.order_hidden_columns); }).catch(() => {});
    return () => { alive = false; };
  }, [pageId]);
  const setHiddenColumns = (change: (current: string[]) => string[]) => {
    const next = change(hiddenColumns);
    setHiddenColumnsState(next);
    void api.customPages.getWorkspace(pageId).then(({ config }) => api.customPages.saveWorkspace(pageId, { ...config, order_hidden_columns: next })).catch(() => {});
  };
  const { columnOverrides, updateColumnOverride } = useCustomPageColumnOverrides(pageId);
  const requestGeneration = useRef(0);
  const fetching = useRef(false);
  const search = useDeferredValue(filters.search);

  const load = useCallback(async (force = false, quiet = false) => {
    const generation = ++requestGeneration.current;
    fetching.current = true;
    if (force) setRefreshing(true);
    try {
      const result = await orderManagementApi.get(pageId, force);
      if (generation === requestGeneration.current) { setDashboard(result); setError(""); }
    } catch (failure) {
      if (generation === requestGeneration.current && !quiet) setError(errorMessage(failure, "The sheet could not be refreshed. The last successful list is still shown."));
    } finally {
      if (generation === requestGeneration.current) { if (!quiet) setRefreshing(false); fetching.current = false; }
    }
  }, [pageId]);

  useEffect(() => {
    setDashboard(null); setError(""); setSelected(null); setAction(null);
    setQueueName(ORDER_QUEUES[0]); setFilters({ ...EMPTY_ORDER_FILTERS }); setPage(1);
    void load();
    return () => { ++requestGeneration.current; };
  }, [load]);

  useEffect(() => {
    if (!dashboard?.order_lookup_pending) return;
    let disposed = false;
    let timer = 0;
    const poll = async () => {
      if (!disposed && document.visibilityState === "visible" && !fetching.current) await load(false, true);
      if (!disposed) timer = window.setTimeout(() => void poll(), LOOKUP_POLL_INTERVAL_MS);
    };
    timer = window.setTimeout(() => void poll(), LOOKUP_POLL_INTERVAL_MS);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [dashboard?.order_lookup_pending, load]);

  const applySaved = useCallback((next: OrderDashboard) => {
    // A pre-save fetch must never replace the newer mutation response.
    ++requestGeneration.current; fetching.current = false;
    setDashboard(next); setError(""); setRefreshing(false);
  }, []);

  const queue = dashboard?.queues.find(value => value.name === queueName);
  const customColumns = useMemo(() => {
    const metadata = dashboard?.column_metadata || {};
    const byName = new Map(Object.values(metadata).map(column => [column.name.trim().toLocaleLowerCase(), column]));
    return (queue?.fields || []).flatMap(field => {
      const column = byName.get(field.trim().toLocaleLowerCase());
      return column ? [{ ...column, name: field }] : [];
    });
  }, [dashboard?.column_metadata, queue?.fields]);
  const filteredRows = useMemo(() => filterOrderRows(queue?.rows || [], { ...filters, search }), [queue, filters, search]);
  const maxPage = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const activePage = Math.min(page, maxPage);
  const rows = filteredRows.slice((activePage - 1) * PAGE_SIZE, activePage * PAGE_SIZE);
  const allRows = useMemo(() => new Map(dashboard?.queues.flatMap(value => value.rows.map(row => [row.key, row] as const)) || []), [dashboard]);
  const users = useMemo(() => new Map(dashboard?.users.map(user => [user.id, user.name]) || []), [dashboard]);
  const updateFilter = <K extends keyof OrderFilters>(key: K, value: OrderFilters[K]) => { setFilters(current => ({ ...current, [key]: value })); setPage(1); };
  const selectQueue = (name: string) => { setQueueName(name); setPage(1); setFilters(current => ({ ...current, view: "all", group: "", status: "" })); };
  const sourceLink = safeSheetLink(dashboard?.page.sheet_url || "");
  const openAction = (type: SourceAction["type"]) => { if (dashboard && queue) setAction({ type, dashboard, queue }); };
  const saveCustomCell = async (record: OrderRecord, column: OrderColumnMetadata, value: string) => {
    const key = `${record.key}:${column.name}`;
    setSavingCell(key); setCellError("");
    try {
      const next = await orderManagementApi.updateRow(pageId, record.key, { expected_source_version: record.source_version, changes: { [column.name]: value } });
      applySaved(next);
    } catch (failure) {
      setCellError(errorMessage(failure, `${column.name} could not be saved. Refresh the row and try again.`));
    } finally { setSavingCell(current => current === key ? "" : current); }
  };

  const saveCustomColumnAll = async (column: OrderColumnMetadata, value: string) => {
    if (!queue || !rows.length) return;
    setCellError("");
    setRefreshing(true);
    try {
      for (const row of queue.rows) {
        if (row.editable_fields?.includes(column.name)) {
          const next = await orderManagementApi.updateRow(pageId, row.key, { expected_source_version: row.source_version, changes: { [column.name]: value } });
          applySaved(next);
        }
      }
    } catch (failure) {
      setCellError(errorMessage(failure, `Could not apply ${column.name} to whole column.`));
    } finally {
      setRefreshing(false);
    }
  };

  const fixedColumns: { label: string; group: "facts" | "work"; cell: (row: OrderRecord) => ReactNode }[] = dashboard ? [
    { label: "Order / SKU", group: "facts", cell: row => <><button type="button" onClick={() => setSelected({ record: row, workbookUrl: dashboard.page.sheet_url })} className="max-w-64 rounded-sm text-left text-dark-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-dark-accent"><span className="block font-semibold">{row.order_number ? `#${row.order_number}` : "Review source item"}</span><span className="mt-0.5 block break-all text-xs text-dark-text2">{row.sku || "No SKU provided"}</span></button>{(row.conflict || row.identity_warning) && <span className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-300"><AlertTriangle size={12} />Needs review</span>}</> },
    { label: "Vendor", group: "facts", cell: row => <span className="block max-w-48 break-words text-xs text-dark-text2">{vendorsFor(row) || (dashboard.order_lookup_pending ? "Looking up…" : "—")}</span> },
    { label: "Store", group: "facts", cell: row => <span className="block max-w-32 break-words text-xs text-dark-text2">{storesFor(row) || (dashboard.order_lookup_pending ? "Looking up…" : "—")}</span> },
    { label: "Location", group: "facts", cell: row => <span className="block max-w-40 break-words text-xs text-dark-text2">{locationFor(row) || "—"}</span> },
    { label: "Source date", group: "facts", cell: row => <span className="whitespace-nowrap text-xs text-dark-text2">{row.date || "Not provided"}{row.date && row.date_field && <span className="mt-0.5 block text-[11px]">{row.date_field}</span>}</span> },
    { label: "Work status", group: "work", cell: row => <WorkStatusBadge status={row.work.status} /> },
    { label: "Assignee", group: "work", cell: row => <span className="flex items-center gap-2 text-xs text-dark-text2">{row.work.assignee_id !== null && <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-dark-bg3 text-[10px] font-semibold text-dark-text">{(users.get(row.work.assignee_id) || "?").split(/\s+/).map(part => part[0]).slice(0, 2).join("")}</span>}{row.work.assignee_id === null ? "Unassigned" : users.get(row.work.assignee_id) || "Former team member"}</span> },
    { label: "Notes / follow-up", group: "work", cell: row => <div className="max-w-64 text-xs text-dark-text2"><p className="line-clamp-2 text-dark-text" title={row.work.notes}>{row.work.notes || "No team notes yet"}</p>{sourceSummary(row) && <p className="mt-1 line-clamp-1" title={sourceSummary(row)}>Sheet: {sourceSummary(row)}</p>}</div> },
    { label: "Last synced / updated", group: "work", cell: row => <span className="whitespace-nowrap text-xs text-dark-text2" title="Most recent source sync or saved change">{formatOrderTimestamp(row.last_synced_updated)}</span> },
  ] : [];
  const allColumnLabels = [...fixedColumns.filter(c => c.group === "facts").map(c => c.label), ...customColumns.map(c => c.name), ...fixedColumns.filter(c => c.group === "work").map(c => c.label)];
  const shown = (label: string) => !hiddenColumns.includes(label);
  const shownFacts = fixedColumns.filter(c => c.group === "facts" && shown(c.label));
  const shownCustom = customColumns.filter(c => shown(c.name));
  const shownWork = fixedColumns.filter(c => c.group === "work" && shown(c.label));
  const header = (label: string, extra = "") => {
    const override = columnOverrides[label];
    return <th key={label} scope="col" className={`whitespace-nowrap border-b-2 border-dark-border px-2 py-2.5 text-[10px] font-semibold uppercase tracking-wide ${extra}`} style={override?.color ? { color: override.color } : undefined}>{override?.emoji && <span className="mr-1.5 normal-case">{override.emoji}</span>}{label}</th>;
  };
  const hasActiveFilters = JSON.stringify(filters) !== JSON.stringify(EMPTY_ORDER_FILTERS);
  const filterField = "input-field h-9 text-xs";

  return <main className={`min-w-0 space-y-5 text-dark-text ${embedded ? "p-3 sm:p-4" : "p-4 sm:p-6"}`}>
    <Filters
      title={titleOverride || dashboard?.page.title || "Order Management"}
      description="Pick a queue, assign the next step, and keep the team up to date."
      identityIcon={<span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-dark-accent/20 bg-dark-accent/10 text-dark-accent"><PackageCheck size={21} /></span>}
      meta={<span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-medium ${error || dashboard?.warning ? "bg-amber-500/10 text-amber-600 dark:text-amber-300" : "bg-dark-bg3 text-dark-text2"}`}>{error || dashboard?.warning ? <AlertTriangle size={11} /> : <Clock3 size={11} />}{dashboard?.order_lookup_pending ? "Looking up Shopify details…" : `Updated ${formatOrderTimestamp(dashboard?.last_successful_refresh)}`}</span>}
      columnsMenu={dashboard ? {
        columns: allColumnLabels,
        visibleColumns: allColumnLabels.filter(shown),
        onToggleColumn: label => setHiddenColumns(current => current.includes(label) ? current.filter(item => item !== label) : allColumnLabels.length - current.length > 1 ? [...current, label] : current),
        onShowAll: () => setHiddenColumns(() => []),
        columnOverrides,
        onUpdateOverride: updateColumnOverride,
        canAddColumn: dashboard.can_edit,
        onAddColumn: () => openAction("column"),
      } : undefined}
      primaryActions={<>
        {sourceLink && <a href={sourceLink} target="_blank" rel="noreferrer" className="btn-secondary h-9 text-xs"><ExternalLink size={14} />Source workbook</a>}
        {dashboard?.can_edit && <button type="button" className="btn-secondary h-9 text-xs" onClick={() => openAction("connection")}><Link2 size={14} />Data source</button>}
      </>}
      onRefresh={() => load(true)}
      refreshing={refreshing}
      search={dashboard ? { value: filters.search, onChange: value => updateFilter("search", value), placeholder: "Search SKU or source details", ariaLabel: "Search order lines" } : undefined}
      filterControls={dashboard ? <>
        <input className={`${filterField} w-32`} value={filters.order} onChange={event => updateFilter("order", event.target.value)} placeholder="Order #" aria-label="Order number" />
        <select className={`${filterField} max-w-48`} aria-label="Vendor" value={filters.vendor} onChange={event => updateFilter("vendor", event.target.value)}><option value="">All vendors</option>{(dashboard.vendor_options || []).map(vendor => <option key={vendor}>{vendor}</option>)}</select>
        <select className={`${filterField} max-w-40`} aria-label="Store" value={filters.store} onChange={event => updateFilter("store", event.target.value)}><option value="">All stores</option>{(dashboard.store_options || []).map(store => <option key={store}>{store}</option>)}</select>
        <select className={filterField} aria-label="Work status" value={filters.status} onChange={event => updateFilter("status", event.target.value)}><option value="">All statuses</option>{(dashboard.work_status_options?.length ? dashboard.work_status_options : [...WORK_STATUSES]).filter(status => filters.view === "all" || (filters.view === "completed" ? status === "Complete" : status !== "Complete")).map(status => <option key={status}>{status}</option>)}</select>
        {(queue?.groups.length || 0) > 0 && <select className={`${filterField} max-w-48`} aria-label="Group" value={filters.group} onChange={event => updateFilter("group", event.target.value)}><option value="">All groups</option>{queue?.groups.map(group => <option key={group}>{group}</option>)}</select>}
        <select className={`${filterField} max-w-44`} aria-label="Assignee" value={filters.assignee} onChange={event => updateFilter("assignee", event.target.value)}><option value="">Everyone</option><option value="unassigned">Unassigned</option>{dashboard.users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}</select>
        <select className={filterField} aria-label="Source date" value={filters.dateMode} onChange={event => updateFilter("dateMode", event.target.value as OrderFilters["dateMode"])}><option value="all">Any date</option><option value="range">Date range</option><option value="missing">Missing date</option></select>
        {filters.dateMode === "range" && <><input type="date" aria-label="From" className={filterField} value={filters.from} max={filters.to || undefined} onChange={event => updateFilter("from", event.target.value)} /><input type="date" aria-label="To" className={filterField} value={filters.to} min={filters.from || undefined} onChange={event => updateFilter("to", event.target.value)} /></>}
      </> : undefined}
      hasActiveFilters={hasActiveFilters}
      onClearFilters={() => { setFilters({ ...EMPTY_ORDER_FILTERS }); setPage(1); }}
    />

    {(error || dashboard?.warning) && <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-200"><AlertTriangle size={17} className="mt-0.5 shrink-0" /><div><p>{error || dashboard?.warning}</p>{dashboard && <p className="mt-1 text-xs">The previous list is kept until a refresh succeeds. Check the update time before acting.</p>}</div></div>}

    {!dashboard ? refreshing ? <CollectionSkeleton contentOnly name="Order queues" /> : <div className="rounded-xl border border-dark-border bg-dark-bg2 p-8 text-center text-sm text-dark-text2">No order data loaded. Check the sheet connection and try Refresh.</div> : <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="tablist" aria-label="Order queues">
        {ORDER_QUEUES.map((name, index) => {
          const currentQueue = dashboard.queues.find(item => item.name === name);
          const count = currentQueue?.pending_count || 0;
          const completed = currentQueue?.rows.filter(row => row.work.status === "Complete").length || 0;
          const total = currentQueue?.rows.length || 0;
          const Icon = QUEUE_PRESENTATION[name].icon;
          const active = queueName === name;
          return <button key={name} id={`order-tab-${name.replaceAll(" ", "-")}`} type="button" role="tab" aria-selected={active} tabIndex={active ? 0 : -1} aria-controls="order-queue-panel" onClick={() => selectQueue(name)}
            onKeyDown={event => {
              let target = index;
              if (event.key === "ArrowRight") target = (index + 1) % ORDER_QUEUES.length;
              else if (event.key === "ArrowLeft") target = (index + ORDER_QUEUES.length - 1) % ORDER_QUEUES.length;
              else if (event.key === "Home") target = 0;
              else if (event.key === "End") target = ORDER_QUEUES.length - 1;
              else return;
              event.preventDefault(); selectQueue(ORDER_QUEUES[target]);
              document.getElementById(`order-tab-${ORDER_QUEUES[target].replaceAll(" ", "-")}`)?.focus();
            }}
            className={`min-w-0 rounded-xl border p-4 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-dark-accent ${active ? "border-dark-accent/60 bg-dark-accent/5 shadow-sm" : "border-dark-border bg-dark-bg2 hover:border-dark-border2 hover:bg-dark-bg3"}`}>
            <span className="flex items-center gap-2.5"><span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${active ? "bg-dark-accent/15 text-dark-accent" : "bg-dark-bg3 text-dark-text2"}`}><Icon size={16} /></span><span className="min-w-0"><span className={`block truncate text-sm font-semibold ${active ? "text-dark-accent" : "text-dark-text"}`}>{name}</span><span className="block truncate text-[11px] text-dark-text3">{QUEUE_PRESENTATION[name].description}</span></span></span>
            <span className="mt-3 flex items-baseline gap-1.5"><span className="text-xl font-bold tabular-nums text-dark-text">{count}</span><span className="text-xs text-dark-text2">pending</span><span className="ml-auto text-[11px] text-dark-text3">{completed}/{total} complete</span></span>
            <span aria-hidden="true" className="mt-2 block h-1 overflow-hidden rounded-full bg-dark-bg3"><span className="block h-full rounded-full bg-emerald-500" style={{ width: `${total ? (completed / total) * 100 : 0}%` }} /></span>
          </button>;
        })}
      </div>

      <section id="order-queue-panel" role="tabpanel" aria-labelledby={`order-tab-${queueName.replaceAll(" ", "-")}`} className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border px-4 py-3">
          <div className="min-w-0"><h2 className="text-sm font-semibold">{queueName}</h2><p className="mt-0.5 max-w-3xl text-xs text-dark-text2">{QUEUE_HINTS[queueName]}</p></div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex rounded-lg border border-dark-border bg-dark-bg p-0.5" role="group" aria-label="Show">{([['pending', 'Pending'], ['completed', 'Completed'], ['all', 'All']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={filters.view === value} onClick={() => { setFilters(current => ({ ...current, view: value, status: "" })); setPage(1); }} className={`rounded-md px-3 py-1.5 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-dark-accent ${filters.view === value ? "bg-dark-accent/15 text-dark-accent" : "text-dark-text2 hover:text-dark-text"}`}>{label}</button>)}</div>
            <span className="text-xs text-dark-text2"><span className="font-semibold tabular-nums text-dark-text">{filteredRows.length}</span> matching {filteredRows.length === 1 ? "line" : "lines"}</span>
          </div>
        </div>
        {cellError && <div role="alert" className="m-4 flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-300"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{cellError}</div>}
        <div className="max-h-[65vh] overflow-auto">
          <ColorableTable id="OrderManagementPage-1"><table className="w-full border-collapse text-left text-xs" style={{ minWidth: `${Math.max(900, (shownFacts.length + shownWork.length) * 130 + shownCustom.length * 150)}px` }}>
            <thead className="sticky top-0 z-10 bg-dark-bg2 text-dark-text2">
              <tr>
                {shownFacts.length > 0 && <th scope="colgroup" colSpan={shownFacts.length} className="border-b-2 border-dark-border px-2 py-2.5 text-left text-[10px] font-semibold">Order facts</th>}
                {shownCustom.length > 0 && <th scope="colgroup" colSpan={shownCustom.length} className="border-b-2 border-l border-dark-border bg-violet-500/5 px-2 py-2.5 text-left text-[10px] font-semibold text-violet-600 dark:text-violet-300">Custom fields</th>}
                {shownWork.length > 0 && <th scope="colgroup" colSpan={shownWork.length} className="border-b-2 border-l border-dark-border bg-dark-accent/5 px-2 py-2.5 text-left text-[10px] font-semibold text-dark-accent">Team work</th>}
              </tr>
              <tr>{shownFacts.map(c => header(c.label))}{shownCustom.map((c, i) => header(c.name, i === 0 ? "border-l" : ""))}{shownWork.map((c, i) => header(c.label, i === 0 ? "border-l" : ""))}</tr>
            </thead>
            <tbody className="divide-y divide-dark-border/50">{rows.map(row => <tr key={row.key} className="bg-dark-bg align-top transition-colors hover:bg-dark-bg3/50 h-10">
              {shownFacts.map(c => <td key={c.label} className="px-2 py-2">{c.cell(row)}</td>)}
              {shownCustom.map((column, i) => {
                const cellKey = `${row.key}:${column.name}`;
                const value = row.source_fields[column.name] || "";
                const editable = dashboard.can_edit && Boolean(row.editable_fields?.includes(column.name));
                return <td key={column.name} className={`min-w-36 px-2 py-2 text-xs text-dark-text2 ${i === 0 ? "border-l border-dark-border" : ""}`}><OrderCustomCell value={value} column={column} disabled={!editable || Boolean(savingCell)} saving={savingCell === cellKey} onChange={next => void saveCustomCell(row, column, next)} onApplyColumn={next => void saveCustomColumnAll(column, next)} /></td>;
              })}
              {shownWork.map((c, i) => <td key={c.label} className={`px-2 py-2 ${i === 0 ? "border-l border-dark-border" : ""}`}>{c.cell(row)}</td>)}
            </tr>)}</tbody>
          </table></ColorableTable>
          {!rows.length && <div className="flex flex-col items-center p-10 text-center text-sm text-dark-text2"><CheckCircle2 size={28} className="mb-3 text-dark-text3" /><p className="font-medium text-dark-text">{queue?.rows.length ? "No items match these filters." : "No item lines in this source tab."}</p><p className="mt-1">{queue?.rows.length ? "Try All or clear the filters." : "Refresh after the sheet is updated."}</p></div>}
        </div>
        <ProductTablePagination page={activePage} totalPages={maxPage} pageSize={PAGE_SIZE} totalCount={filteredRows.length} noun="item lines" onPageChange={setPage} />
        <p className="border-t border-dark-border px-4 py-2 text-[11px] text-dark-text3">Counts are item lines, not whole orders.</p>
      </section>
    </>}
    {selected && dashboard && <OrderDetailPanel key={`${selected.workbookUrl}:${selected.record.key}`} record={selected.record} latestRecord={allRows.get(selected.record.key)} dashboard={dashboard} pageId={pageId} onSaved={applySaved} onClose={() => setSelected(null)} />}
    {action && <OrderSourceActionDialog action={action.type} pageId={pageId} dashboard={action.dashboard} queue={action.queue} onSaved={applySaved} onClose={() => setAction(null)} />}
  </main>;
}
