import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar } from "../components/custom-pages/Filters";
import { OrdersFilters, OrdersActions } from "../components/orders/OrdersToolbar";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import type { PanelColumnStyle } from "../components/panelColumns/PanelColumnControls";
import type { FiltersColumnsConfig } from "../components/custom-pages/Filters";
import { cloneElement } from "react";
import ProductSelect from "../components/products/ProductSelect";
import { OrdersToolbar, OrdersPageTitle } from "../components/orders/OrdersToolbar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ShipStationHealth from "../components/shipstation-exceptions/ShipStationHealth";
import { ChoiceMenu, ViewSwitch } from "../components/task_management/ui";
import { ListChecks, Table2, ChevronDown, Activity, AlertTriangle, ArrowDownToLine, CalendarClock, CheckCircle2, ChevronLeft, ChevronRight, ClipboardCheck, Clock, Columns3, Database, Inbox, PackageX, RefreshCw, Search, Settings2, UserRound, UserRoundPlus, X } from "lucide-react";
import { api } from "../lib/api";
import type { ShipStationException, ShipStationExceptionsPayload, ShipStationWorkflowUpdate } from "../lib/api";
import ExceptionModal from "../components/shipstation-exceptions/ExceptionModal";
import RulesDrawer from "../components/shipstation-exceptions/RulesDrawer";
import ReconciliationPreview from "../components/shipstation-exceptions/ReconciliationPreview";
import { NextAction } from "../components/shipstation-exceptions/NextAction";
import { allClearVerified, dailyMovementText, deadlineChip, relativeAge, syncVerified } from "../components/shipstation-exceptions/presentation";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import ColorableTable from "../components/table/ColorableTable";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { useStyleHubColumns } from "../components/stylehub/StyleHubColumnManager";
import {
  defaultQueueFilters, filterQueue, isUnassigned, normalizeIdentity,
  queueCsv, uniqueOrderCount, UNASSIGNED_FILTER,
} from "./shipStationQueue";
import type { QueueFilters, QueueFocus, QueueTab } from "./shipStationQueue";

const PAGE_SIZE = 50;
const EMPTY_ORDERS: ShipStationException[] = [];
const canAssignOrder = (row: ShipStationException) => Boolean(row.store.trim() && row.order_number.trim());
const FIELD = "h-11 md:h-9 rounded-md border border-dark-border2 bg-dark-bg2 px-3 text-xs text-dark-text transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50";
const BUTTON = `${FIELD} inline-flex cursor-pointer items-center justify-center gap-1.5 font-semibold hover:bg-dark-bg3`;
/** Fixed column widths so headers, cells and wrapping stay aligned at every screen size. */
const COLUMN_WIDTHS: Record<string, number> = { priority: 96, order: 120, issue: 240, deadline: 116, event: 190, owner: 180, action: 170 };
const PILL = "inline-flex items-center justify-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold";
const COLUMN_LABELS = {
  priority: "Priority", order: "Order / store", issue: "Issue", deadline: "Deadline",
  event: "Last event", owner: "Owner / follow-up", action: "Next action",
} as const;
type ColumnKey = keyof typeof COLUMN_LABELS;
/* Same Columns panel as Pic Bank: toggle + drag to reorder. Order and next action can move but never hide. */
const TABLE_COLUMNS = (Object.entries(COLUMN_LABELS) as [ColumnKey, string][]).map(([key, label]) => ({
  key, label, tone: "indigo" as const, locked: key === "order" || key === "action",
}));

const ISSUE_LABELS: Record<string, string> = {
  missing_label: "Missing label", no_acceptance: "No carrier acceptance",
  no_movement: "No shipment movement", inventory_hold: "Inventory hold", other: "Other issues",
};
const FOCUS_LABELS: Record<QueueFocus, string> = {
  all: "All exceptions", overdue: "Overdue orders", due_today_no_label: "Due today · no label",
  no_carrier_acceptance: "No carrier acceptance", urgent_unassigned: "Urgent, unassigned",
};

function dateFormatters(timezone: string) {
  let zone = timezone || "UTC";
  try { new Intl.DateTimeFormat(undefined, { timeZone: zone }); } catch { zone = "UTC"; }
  const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const timestamp = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short" });
  return {
    zone,
    format(value: string) {
      if (!value) return "Not available";
      const parsed = new Date(value);
      if (Number.isNaN(parsed.getTime())) return "Not available";
      // Calendar dates retain the source day, independent of the viewer's timezone.
      return /^\d{4}-\d{2}-\d{2}$/.test(value) ? date.format(parsed) : timestamp.format(parsed);
    },
  };
}
type Dates = ReturnType<typeof dateFormatters>;

function priorityClass(priority: ShipStationException["priority_label"]) {
  if (priority === "Critical") return "border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300";
  if (priority === "High") return "border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-500/30 dark:bg-orange-500/10 dark:text-orange-300";
  if (priority === "Medium") return "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300";
  return "border-slate-200 bg-slate-50 text-slate-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2";
}

function followUpLate(value: string) {
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day < new Date().toISOString().slice(0, 10);
}

function Deadline({ row, dates }: { row: ShipStationException; dates: Dates }) {
  const chip = deadlineChip(row, dates.zone);
  const tone = chip.tone === "overdue" ? "border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/15 dark:text-red-300"
    : chip.tone === "today" ? "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300" : "border-dark-border2 bg-dark-bg3 text-dark-text2";
  return <>
    <span title={row.deadline_at ? dates.format(row.deadline_at) : "Deadline not established"} className={`${PILL} ${tone} !rounded-md tabular-nums`}>
      {chip.label}
    </span>
  </>;
}

function OwnerSelect({ row, people, canEdit, onSaved }: {
  row: ShipStationException; people: string[]; canEdit: boolean; onSaved: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = row.assignee || "Unassigned";
  const late = !row.is_closed && followUpLate(row.due_date);

  async function assign(assignee: string) {
    setBusy(true); setError("");
    try {
      await api.setShipStationAssignment(row.order_number, { store: row.store, assignee });
      await onSaved();
    } catch {
      setError("Assignment did not save. Try again.");
    } finally { setBusy(false); }
  }

  return <div className="mx-auto flex max-w-[180px] flex-col items-center">
    {canEdit ? <span className="relative inline-flex"><ProductSelect
      aria-label={`Owner for ${row.store} order ${row.order_number}`}
      aria-busy={busy} aria-invalid={Boolean(error) || undefined}
      value={current} disabled={busy}
      onChange={event => void assign(event.target.value)}
      className={`h-9 max-w-[170px] cursor-pointer appearance-none truncate rounded-md border pl-3 pr-7 text-xs font-semibold transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-wait ${current === "Unassigned"
        ? "border-rose-300 bg-rose-50/60 text-rose-700 hover:bg-rose-50 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300"
        : "border-indigo-300 bg-dark-bg2 text-indigo-700 hover:bg-indigo-50 dark:border-indigo-500/40 dark:text-indigo-300 dark:hover:bg-indigo-500/10"}`}
    >
      {!people.includes(current) && <option value={current} disabled>{current} (outside current owner list)</option>}
      {people.map(person => <option key={person} value={person}>{person}</option>)}
    </ProductSelect></span> : <span className={`${PILL} !rounded-md !px-3 !py-1.5 ${current === "Unassigned" ? "border-rose-300 bg-rose-50/60 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300" : "border-indigo-300 text-indigo-700 dark:border-indigo-500/40 dark:text-indigo-300"}`}>
      <UserRound size={12} aria-hidden />{current}
    </span>}
    <span className={`mt-1 block text-[11px] tabular-nums ${late ? "font-semibold text-red-700 dark:text-red-300" : "text-dark-text2"}`}>
      {busy ? "Saving…" : row.due_date ? `Follow-up ${row.due_date.slice(0, 10)}${late ? " · overdue" : ""}` : ""}
    </span>
    {error && <span role="alert" className="mt-1 block text-[11px] text-red-700 dark:text-red-300">{error}</span>}
  </div>;
}

const KPI_TONE = {
  rose: "bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300",
  amber: "bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300",
  slate: "bg-slate-100 text-slate-600 dark:bg-dark-bg3 dark:text-dark-text2",
} as const;

function Kpi({ label, value, description, icon: Icon, active, onClick, tone, disabled, title }: {
  label: string; value: number | undefined; description: string; icon: typeof Clock;
  active: boolean; onClick: () => void; tone: keyof typeof KPI_TONE; disabled: boolean; title?: string;
}) {
  return <button type="button" onClick={onClick} disabled={disabled} aria-pressed={active} title={title || description}
    aria-label={`${label}: ${value === undefined ? "unavailable" : `${value} orders`}. Open this queue.`}
    className={`relative flex cursor-pointer items-center gap-3 overflow-hidden rounded-xl border bg-dark-bg2 px-4 py-3.5 text-left shadow-sm transition-colors duration-150 hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-wait ${active ? "border-dark-accent ring-1 ring-dark-accent/25" : "border-dark-border"}`}
  >
    <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-lg ${KPI_TONE[tone]}`}><Icon size={22} aria-hidden /></span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-xs font-semibold text-dark-text">{label}</span>
      <span className="mt-0.5 block text-xl font-bold leading-tight tabular-nums text-dark-text">{value ?? "—"}</span>
      <span className="block truncate text-[11px] text-dark-text2">{description}</span>
    </span>
    <ChevronRight size={15} aria-hidden className="shrink-0 text-dark-text3" />
  </button>;
}

/** Up to seven page buttons; 0 marks a gap ("…"). */
function pageNumbers(current: number, total: number): number[] {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const middle = [current - 1, current, current + 1].filter(number => number > 1 && number < total);
  return [1, ...(middle[0] > 2 ? [0] : []), ...middle, ...(middle[middle.length - 1] < total - 1 ? [0] : []), total];
}

function renderHeaderPill({ children, width, pinKey }: { children: React.ReactNode; width?: number; pinKey: string }) {
  return <th key={pinKey} data-pin-key={pinKey} scope="col" style={width ? { width, minWidth: width } : undefined} className="px-2 py-2.5 text-center align-middle">
    {/* Same header pill as PDP Process and Products (PdpProcessPill TH_PILL). */}
    <span className="inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_1px_rgba(0,0,0,0.03)] dark:text-indigo-100/85 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.03),0_1px_1px_rgba(0,0,0,0.08)]">{children}</span>
  </th>;
}

interface Props {
  auth?: { canEdit?: (section: string) => boolean; user?: { name?: string | null; email?: string | null; role?: string | null } | null };
}

export default function ShipStationExceptionsPage({ auth }: Props) {
  const canEdit = Boolean(auth?.canEdit && ["shipstation_exceptions", "warehouse", "operations"].some(section => auth.canEdit?.(section)));
  const [data, setData] = useState<ShipStationExceptionsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [readError, setReadError] = useState("");
  const [workflowError, setWorkflowError] = useState("");
  const [notice, setNotice] = useState("");
  const [filters, setFilters] = useState<QueueFilters>(() => defaultQueueFilters());
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openRow, setOpenRow] = useState<ShipStationException | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDate, setBulkDate] = useState("");
  const [exceptionColumnStyles, setExceptionColumnStyles] = useUserPreferenceState<Record<string, PanelColumnStyle>>("shipstationExceptions.columnStyles", {});
  const updateExceptionColumnStyle = (id: string, patch: Partial<PanelColumnStyle>) => setExceptionColumnStyles(previous => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  const [modalTab, setModalTab] = useState("overview");
  // Opens on the audit-style view (the Audit Template's health layout); the classic queue stays one click away.
  const [view, setView] = useState<"health" | "classic">("health");
  const columnLayout = useStyleHubColumns(TABLE_COLUMNS, "shipstation-columns-v1");
  const shownColumns = columnLayout.visibleColumns.map(column => column.key as ColumnKey);
  const requestVersion = useRef(0);
  const inFlight = useRef(0);
  const viewState = useRef({ filters, myIdentities: [] as string[], page: 1 });
  const queueScroll = useRef<HTMLDivElement | null>(null);
  const closeDetail = useCallback(() => setOpenRow(null), []);

  const load = useCallback(async (hard = false, preserveSelection = false): Promise<boolean> => {
    if (preserveSelection && inFlight.current > 0) return false;
    const version = ++requestVersion.current;
    inFlight.current += 1;
    if (!preserveSelection) hard ? setRefreshing(true) : setLoading(true);
    setReadError("");
    try {
      const next = hard ? await api.refreshShipStationExceptions() : await api.getShipStationExceptions();
      if (version !== requestVersion.current) return false;
      setData(next);
      if (preserveSelection) {
        const view = viewState.current;
        const nextRows = filterQueue(next.orders, { ...view.filters, myIdentities: view.myIdentities });
        const nextPage = Math.min(view.page, Math.max(1, Math.ceil(nextRows.length / PAGE_SIZE)));
        const ids = new Set(nextRows.slice((nextPage - 1) * PAGE_SIZE, nextPage * PAGE_SIZE).filter(canAssignOrder).map(row => row.id));
        setSelected(previous => {
          const kept = new Set([...previous].filter(id => ids.has(id)));
          return kept.size === previous.size ? previous : kept;
        });
      } else setSelected(new Set());
      setOpenRow(current => current && (next.orders.find(row => row.exception_id === current.exception_id) ?? current));
      return true;
    } catch (error) {
      if (version === requestVersion.current) setReadError(error instanceof Error ? error.message : "Could not read the shipping exception source.");
      return false;
    } finally {
      inFlight.current -= 1;
      if (version === requestVersion.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);

  useEffect(() => {
    void load();
    return () => { requestVersion.current += 1; };
  }, [load]);

  useEffect(() => {
    const rereadVisible = () => { if (document.visibilityState === "visible") void load(false, true); };
    const interval = setInterval(rereadVisible, 60_000);
    document.addEventListener("visibilitychange", rereadVisible);
    return () => { clearInterval(interval); document.removeEventListener("visibilitychange", rereadVisible); };
  }, [load]);

  useEffect(() => {
    if (!data?.freshness.stale) return;
    // A stale warm response schedules a backend refresh. Pick up its result once.
    const timeout = setTimeout(() => { if (document.visibilityState === "visible") void load(false, true); }, 5_000);
    return () => clearTimeout(timeout);
  }, [data?.freshness.stale, data?.freshness.last_success_at, load]);

  // Retain the existing wide operating canvas within the application's rail.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("tdo:dialog-open"));
    return () => { window.dispatchEvent(new CustomEvent("tdo:dialog-close")); };
  }, []);

  const myIdentities = useMemo(() => [auth?.user?.name || "", auth?.user?.email || ""].map(normalizeIdentity).filter(Boolean), [auth?.user?.name, auth?.user?.email]);
  const orders = data?.orders ?? EMPTY_ORDERS;
  const summary = data?.summary;
  const dates = useMemo(() => dateFormatters(data?.freshness.timezone || "UTC"), [data?.freshness.timezone]);
  const people = useMemo(() => [...new Set(["Unassigned", ...(data?.assignees ?? [])])], [data?.assignees]);
  const stages = data?.stages ?? ["New", "In Progress", "Waiting", "Resolved"];
  const facets = useMemo(() => ({
    stores: [...new Set(orders.map(row => row.store).filter(Boolean))].sort(),
    issues: [...new Set(orders.map(row => row.issue_family))],
    owners: [...new Set(orders.map(row => row.assignee).filter(value => !isUnassigned(value)))].sort(),
  }), [orders]);
  const visible = useMemo(() => filterQueue(orders, { ...filters, myIdentities }), [orders, filters, myIdentities]);
  const visibleOrders = useMemo(() => uniqueOrderCount(visible), [visible]);
  const myCount = useMemo(() => filterQueue(orders, { ...defaultQueueFilters(myIdentities), tab: "mine" }).length, [orders, myIdentities]);
  const actionCount = useMemo(() => filterQueue(orders, defaultQueueFilters()).length, [orders]);
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const paged = useMemo(() => visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE), [visible, currentPage]);
  viewState.current = { filters, myIdentities, page: currentPage };
  const pageIds = useMemo(() => [...new Set(paged.filter(canAssignOrder).map(row => row.id))], [paged]);
  const selectedRows = useMemo(() => [...new Map(paged.filter(row => canAssignOrder(row) && selected.has(row.id)).map(row => [row.id, row])).values()], [paged, selected]);
  const allSelected = pageIds.length > 0 && pageIds.every(id => selected.has(id));
  const partlySelected = pageIds.some(id => selected.has(id));
  const hasFilters = Boolean(filters.tab !== "action" || filters.query || filters.store || filters.issue || filters.owner || filters.focus !== "all" || !filters.openOnly);
  const tableMinWidth = shownColumns.reduce((sum, key) => sum + (COLUMN_WIDTHS[key] || 150), 40);

  function changeFilters(patch: Partial<QueueFilters>) {
    setFilters(previous => ({ ...previous, ...patch }));
    setPage(1); setSelected(new Set()); setWorkflowError(""); setNotice("");
  }
  function chooseTab(tab: QueueTab) {
    changeFilters({ tab, focus: "all", openOnly: tab !== "resolved" && tab !== "review" });
  }
  function chooseKpi(focus: QueueFocus) {
    // Card totals are global: start with its exact queue, then allow refinement.
    setFilters({ ...defaultQueueFilters(), focus });
    setPage(1); setSelected(new Set()); setWorkflowError(""); setNotice("");
  }
  function clearFilters() {
    setFilters(defaultQueueFilters());
    setPage(1); setSelected(new Set()); setBulkDate(""); setWorkflowError(""); setNotice("");
  }
  function toggleSelection(id: string) {
    setSelected(previous => {
      const next = new Set(previous);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }
  function togglePageSelection() {
    setSelected(allSelected ? new Set() : new Set(pageIds));
  }
  function changePage(next: number) {
    setPage(next); setSelected(new Set());
    queueScroll.current?.scrollTo({ top: 0 });
  }

  async function bulkUpdate(update: ShipStationWorkflowUpdate) {
    if (!canEdit || bulkBusy || !selectedRows.length) return;
    const count = selectedRows.length;
    setBulkBusy(true); setWorkflowError(""); setNotice("");
    try {
      await api.bulkSetShipStationAssignment(selectedRows.map(row => ({ order_number: row.order_number, store: row.store })), update);
      setSelected(new Set());
      const reread = await load();
      setNotice(`${count} ${count === 1 ? "order" : "orders"} updated.${reread ? "" : " The queue could not be recalculated; retry the source read."}`);
    } catch (error) {
      setWorkflowError(error instanceof Error ? error.message : "The selected orders did not save. Try again.");
    } finally { setBulkBusy(false); }
  }

  const applyPatch = useCallback((patch: Partial<ShipStationException> & { order_number: string }) => {
    const matches = (row: ShipStationException) => patch.id ? row.id === patch.id : row.order_number === patch.order_number && row.store === patch.store;
    setData(previous => previous && ({ ...previous, orders: previous.orders.map(row => matches(row) ? { ...row, ...patch } : row) }));
    setOpenRow(previous => previous && matches(previous) ? { ...previous, ...patch } : previous);
    setSelected(new Set());
    // Local workflow changes alter operational cards; derive them again on the server.
    void load();
  }, [load]);

  function exportCsv() {
    const url = URL.createObjectURL(new Blob(["\uFEFF", queueCsv(visible)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = `shipstation-exceptions-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  const health = readError
    ? { status: "data_unavailable" as const, label: "Data unavailable", reason: `${data ? "Showing the previous queue. Latest source read failed: " : ""}${readError}` }
    : data?.health;
  const healthTone = health?.status === "needs_attention"
    ? "border-red-200 bg-red-50 text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
    : health?.status === "at_risk"
      ? "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
      : health?.status === "all_clear"
        ? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
        : "border-dark-border2 bg-dark-bg2 text-dark-text";
  const healthHeadline = health?.status === "needs_attention" ? "text-red-600 dark:text-red-300"
    : health?.status === "at_risk" ? "text-amber-700 dark:text-amber-300"
      : health?.status === "all_clear" ? "text-emerald-700 dark:text-emerald-300" : "text-dark-text";
  const HealthIcon = health?.status === "all_clear" ? CheckCircle2 : health?.status === "data_unavailable" ? Database : AlertTriangle;
  const tabs: { key: QueueTab; label: string; count: number | undefined }[] = [
    { key: "action", label: "Action queue", count: data ? actionCount : undefined },
    { key: "mine", label: "My work", count: data ? myCount : undefined },
    { key: "waiting", label: "Waiting", count: summary?.waiting },
    { key: "resolved", label: "Resolved", count: summary?.resolved },
    { key: "review", label: "Data review", count: summary?.data_review },
  ];

  const tabsInPanel = useWorkspaceSubtabs(tabs, filters.tab, key => chooseTab(key as QueueTab));

  const exceptionLabel = (key: ColumnKey) => exceptionColumnStyles[`exception:${key}`]?.label || COLUMN_LABELS[key];
  const exceptionKey = (label: string) => TABLE_COLUMNS.find(column => exceptionLabel(column.key) === label)?.key;
  const exceptionColumnsConfig: FiltersColumnsConfig = {
    columns: columnLayout.orderedColumns.map(column => exceptionLabel(column.key)),
    visibleColumns: columnLayout.visibleColumns.map(column => exceptionLabel(column.key)),
    lockedColumns: TABLE_COLUMNS.filter(column => column.locked).map(column => exceptionLabel(column.key)),
    onToggleColumn: label => { const key = exceptionKey(label); if (key) columnLayout.toggle(key); },
    onShowAll: () => columnLayout.orderedColumns.forEach(column => { if (!columnLayout.isVisible(column.key)) columnLayout.toggle(column.key); }),
    onReset: columnLayout.reset, onReorder: (source, target) => { const from = exceptionKey(source), to = exceptionKey(target); if (from && to) columnLayout.move(from, to); },
    columnOverrides: Object.fromEntries(TABLE_COLUMNS.map(column => [exceptionLabel(column.key), exceptionColumnStyles[`exception:${column.key}`] || {}])),
    onUpdateOverride: (label, patch) => { const key = exceptionKey(label); if (key) updateExceptionColumnStyle(`exception:${key}`, { ...(patch.emoji !== undefined ? { emoji: patch.emoji || undefined } : {}), ...(patch.color !== undefined ? { color: patch.color || undefined } : {}) }); },
    onDeleteColumn: label => { const key = exceptionKey(label); if (key) columnLayout.remove(key); },
    deletedColumns: columnLayout.deletedColumns.map(column => exceptionLabel(column.key)), onRestoreColumn: label => { const key = exceptionKey(label); if (key) columnLayout.restore(key); },
  };
  const openRowIndex = openRow ? visible.findIndex(row => row.id === openRow.id) : -1;
  const navigateException = (direction: -1 | 1) => { const index = openRowIndex + direction; if (openRowIndex < 0 || index < 0 || index >= visible.length) return; setPage(Math.floor(index / PAGE_SIZE) + 1); setOpenRow(visible[index]); };
  function renderCell(key: ColumnKey, row: ShipStationException) {
    switch (key) {
      case "priority": return <td key="priority" className="px-2 py-2 align-middle"><span className={`${PILL} ${priorityClass(row.priority_label)}`}>{row.priority_label}</span></td>;
      case "order": return <td key="order" className="px-2 py-2 align-middle"><span className="inline-block rounded-md bg-dark-bg3 px-2 py-1 font-mono text-xs font-semibold tracking-tight">#{row.order_number}</span><span className="mt-1 block text-[11px] text-dark-text2">{row.store || "Store unavailable"}</span></td>;
      case "issue": return <td key="issue" className="px-2 py-2 text-center align-middle"><span title={row.issue_type || ISSUE_LABELS[row.issue_family]} className="inline-flex max-w-full items-center justify-center rounded-md border border-dark-border bg-dark-bg3 px-2.5 py-1 text-[11px] font-medium leading-snug text-dark-text"><span className="line-clamp-2">{row.issue_type || ISSUE_LABELS[row.issue_family]}</span></span></td>;
      case "deadline": return <td key="deadline" className="whitespace-nowrap px-2 py-2 align-middle"><Deadline row={row} dates={dates} /></td>;
      case "event": return <td key="event" className="px-2 py-2 text-center align-middle"><span title={row.last_event_at ? dates.format(row.last_event_at) : undefined} className="line-clamp-2 text-xs leading-snug text-dark-text2">{row.last_event || "—"}{row.last_event_at ? ` · ${relativeAge(row.last_event_at)}` : ""}</span></td>;
      case "owner": return <td key="owner" className="px-2 py-2 align-middle" onClick={event => event.stopPropagation()}><OwnerSelect row={row} people={people} canEdit={canEdit && !bulkBusy && canAssignOrder(row)} onSaved={load} /></td>;
      case "action": return <td key="action" className="px-2 py-2 align-middle" onClick={event => event.stopPropagation()}><NextAction row={row} onOpen={() => setOpenRow(row)} className={`${BUTTON} whitespace-nowrap !border-indigo-300 !px-2.5 !text-[11px] !text-indigo-700 before:mr-0.5 before:h-1.5 before:w-1.5 before:rounded-full before:bg-indigo-500 hover:!bg-indigo-50 dark:!border-indigo-500/40 dark:!text-indigo-300 dark:hover:!bg-indigo-500/10`} /></td>;
    }
  }

  // Audit view: Store and Issue as the board toolbar's own dropdown style, the open-only switch and Clear all.
  const toolbarFilters = (
    <>
      <ChoiceMenu label="Store" value={filters.store} options={["", ...facets.stores]} onPick={value => changeFilters({ store: value })}
        render={value => <span className="tm-srcopt">{value || "All stores"}</span>} />
      <ChoiceMenu label="Issue" value={filters.issue} options={["", ...facets.issues]} onPick={value => changeFilters({ issue: value })}
        render={value => <span className="tm-srcopt">{value ? ISSUE_LABELS[value] || value : "All issues"}</span>} />
      <label className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-xs font-semibold text-dark-text2">
        <input type="checkbox" role="switch" checked={filters.openOnly} disabled={filters.tab === "resolved"} onChange={event => changeFilters({ openOnly: event.target.checked })} />
        Open only
      </label>
      <button type="button" className="tm-btn ghost sm" onClick={clearFilters} disabled={!hasFilters && !selected.size && page === 1 && !bulkDate}>Clear all</button>
    </>
  );

  // The search and Store / Issue / Owner dropdowns: the same in the audit view and the classic queue.
  const filterRow = (
    <OrdersFilters><div className="orders-filter-row flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <label htmlFor="sse-search" className="sr-only">Search order, store, issue, owner, SKU, or tracking</label><Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dark-text2" />
          <input id="sse-search" type="search" placeholder="Search order, issue, owner…" value={filters.query} onChange={event => changeFilters({ query: event.target.value })} className={`${FIELD} w-full !pl-9`} />
        </div>
        <label htmlFor="sse-store" className="sr-only">Store filter</label><ProductSelect aria-label="Store filter" id="sse-store" value={filters.store} onChange={event => changeFilters({ store: event.target.value })} className={`${FIELD} max-w-full cursor-pointer`}><option value="">All stores</option>{facets.stores.map(store => <option key={store} value={store}>{store}</option>)}</ProductSelect>
        <label htmlFor="sse-issue" className="sr-only">Issue filter</label><ProductSelect aria-label="Issue filter" id="sse-issue" value={filters.issue} onChange={event => changeFilters({ issue: event.target.value })} className={`${FIELD} max-w-full cursor-pointer`}><option value="">All issues</option>{facets.issues.map(issue => <option key={issue} value={issue}>{ISSUE_LABELS[issue] || issue}</option>)}</ProductSelect>
        <label htmlFor="sse-owner" className="sr-only">Owner filter</label><ProductSelect aria-label="Owner filter" id="sse-owner" value={filters.owner} onChange={event => changeFilters({ owner: event.target.value })} className={`${FIELD} max-w-full cursor-pointer`}><option value="">All owners</option><option value={UNASSIGNED_FILTER}>Unassigned</option>{facets.owners.map(owner => <option key={owner} value={owner}>{owner}</option>)}</ProductSelect>
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-dark-text2 md:min-h-9">
          <input type="checkbox" role="switch" checked={filters.openOnly} disabled={filters.tab === "resolved"} onChange={event => changeFilters({ openOnly: event.target.checked })} className="peer sr-only" />
          <span aria-hidden className="relative h-5 w-9 shrink-0 rounded-full bg-slate-300 transition-colors duration-150 after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform after:duration-150 peer-checked:bg-indigo-600 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-dark-accent peer-disabled:opacity-50 dark:bg-dark-bg3" />Open only
        </label>
        <button type="button" data-clear-filters onClick={clearFilters} disabled={!hasFilters && !selected.size && page === 1 && !bulkDate} className={`${BUTTON} !border-transparent`}><X size={13} aria-hidden />Clear all</button>

      </div></OrdersFilters>
  );

  return <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-dark-bg text-dark-text"
    onPointerDownCapture={() => window.dispatchEvent(new CustomEvent("tdo:sidebar-collapse"))}>
    <PC.Provider panelKey="shipstation_exceptions" pinScope={filters.tab} user={auth?.user} allowCustom={filters.tab === "action"} columnStyles={exceptionColumnStyles} onColumnStyleChange={updateExceptionColumnStyle}>
    {/* One vertical scroll owner keeps every control reachable on short screens. */}
    <div ref={queueScroll} className="min-h-0 flex-1 overflow-auto overscroll-contain px-3 py-3 sm:px-4">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <OrdersPageTitle><div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-dark-accent/25 bg-dark-accent/10 text-dark-accent"><PackageX size={19} aria-hidden /></span>
          <div><PanelTitle className="text-xl font-bold tracking-tight">ShipStation Exceptions</PanelTitle><p className="mt-0.5 text-xs text-dark-text2">Shipping health and action queue</p></div>
        </div></OrdersPageTitle>
        <OrdersToolbar><FilterToolbar
          updatedAt={view === "health" ? undefined : data?.freshness.last_success_at}
          pinned={<PC.Pinned />}
          columns={<PC.MasterToolbar native={exceptionColumnsConfig} onRenameNative={canEdit ? (label, next) => { const key = exceptionKey(label); if (key) updateExceptionColumnStyle(`exception:${key}`, { label: next }); } : undefined} />}
          exportAction={<button type="button" disabled={!data || !visible.length} onClick={exportCsv} title="Export every exception matching the current filters" className={BUTTON}><ArrowDownToLine size={14} aria-hidden />Export CSV</button>}
          actions={<button type="button" onClick={() => setRulesOpen(true)} aria-label="Shipping rules" title="Shipping rules" className={`${BUTTON} !px-2.5`}><Settings2 size={15} aria-hidden /></button>}
          refresh={{ onRefresh: () => load(true), refreshing, disabled: loading || bulkBusy || !canEdit, title: !canEdit ? "Edit permission is required to refresh the source." : "Refresh source data and current ShipStation checks" }}
        /></OrdersToolbar>
      </header>

      {view === "health" && <ShipStationHealth rows={visible} onOpen={setOpenRow}
        search={{ value: filters.query, onChange: query => changeFilters({ query }), placeholder: "Search order, issue, owner…" }}
        toolbar={toolbarFilters} fetchedAt={data?.freshness.last_success_at ?? null}
        refreshing={refreshing} onRefresh={() => { void load(true); }}
        headerActions={null} />}
      {view === "classic" && <>
      <div className="mb-3 flex justify-end">null</div>
      <section aria-label="Overall shipping health" className={`mb-3 flex flex-wrap items-center gap-3.5 rounded-xl border px-5 py-3.5 ${healthTone}`}>
        <HealthIcon size={30} aria-hidden strokeWidth={2.25} className={`shrink-0 ${healthHeadline}`} />
        <div className="min-w-0 flex-1 leading-snug"><p className={`text-xs font-bold ${healthHeadline}`}>{health?.label || (loading ? "Loading shipping health…" : "Data unavailable")}{health?.reason && <> — {health.reason}</>}</p>
          <p className="mt-0.5 text-xs text-dark-text">{data && !readError && syncVerified(data.freshness) ? `ShipStation sync healthy · All ${new Set(data.freshness.configured_stores).size} stores checked` : "ShipStation coverage or freshness is not fully verified"}</p>
          {readError && <button type="button" onClick={() => void load()} disabled={loading} className="ml-2 cursor-pointer font-semibold underline underline-offset-2 transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">Retry read</button>}
        </div>
      </section>

      <section aria-label="Shipping exception summaries" className="mb-3 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Overdue orders" value={summary?.overdue_orders} description="Past shipping or follow-up deadline" icon={Clock} tone="rose" active={filters.focus === "overdue"} onClick={() => chooseKpi("overdue")} disabled={!data} />
        <Kpi label="Due today · no label" value={summary?.due_today_no_label} description="Known shipping deadline falls today" icon={CalendarClock} tone="amber" active={filters.focus === "due_today_no_label"} onClick={() => chooseKpi("due_today_no_label")} disabled={!data} />
        <Kpi label="No carrier acceptance" value={summary?.no_carrier_acceptance} description="Flagged for carrier handoff review" icon={ClipboardCheck} tone="slate" active={filters.focus === "no_carrier_acceptance"} onClick={() => chooseKpi("no_carrier_acceptance")} disabled={!data} />
        <Kpi label="Urgent, unassigned" value={summary?.urgent_unassigned} description="High-risk orders without an owner" icon={UserRoundPlus} tone="rose" active={filters.focus === "urgent_unassigned"} onClick={() => chooseKpi("urgent_unassigned")} disabled={!data} />
      </section>

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-dark-text2">
        <span className="inline-flex items-center gap-1.5 text-xs text-dark-text"><Activity size={13} aria-hidden />{dailyMovementText(data?.movement, dates.format)}</span>
        <span className="ml-auto" title="Unique affected orders; summary card counts can overlap.">Open exceptions: <strong className="text-xs tabular-nums text-dark-text">{summary?.affected_orders ?? "—"}</strong> affected orders</span>
        {filters.focus !== "all" && <span className={`${PILL} border-dark-accent/30 bg-dark-accent/10 text-dark-accent`}>{FOCUS_LABELS[filters.focus]}<button type="button" aria-label="Clear summary filter" onClick={() => changeFilters({ focus: "all" })} className="ml-1 cursor-pointer rounded-md p-1 transition-colors duration-150 hover:bg-dark-accent/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"><X size={12} aria-hidden /></button></span>}
      </div>

      {!tabsInPanel && <nav aria-label="Exception queues" className="mb-3 flex flex-wrap gap-2 border-b border-dark-border">
        {tabs.map(tab => <button key={tab.key} type="button" onClick={() => chooseTab(tab.key)} aria-current={filters.tab === tab.key ? "page" : undefined}
          className={`-mb-px inline-flex min-h-11 cursor-pointer items-center border-b-2 px-4 text-xs font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent ${filters.tab === tab.key ? "border-indigo-600 font-semibold text-indigo-600 dark:border-indigo-400 dark:text-indigo-300" : "border-transparent text-dark-text2 hover:text-dark-text"}`}>
          {tab.label}{tab.count ? <span className="ml-1 tabular-nums">({tab.count})</span> : null}
        </button>)}
      </nav>}
      {filters.tab === "review" && <ReconciliationPreview isAdmin={auth?.user?.role === "admin"} refreshKey={data?.freshness.live_last_success_at || ""} onConfirmed={() => { void load(); }} />}

      {filterRow}

      {selectedRows.length > 0 && <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-indigo-200 bg-indigo-50/60 px-3 py-2 dark:border-indigo-500/30 dark:bg-indigo-500/10">
        <span className="mr-1 text-xs font-semibold tabular-nums text-indigo-700 dark:text-indigo-300">{selectedRows.length} {selectedRows.length === 1 ? "order" : "orders"} selected</span>
        <label htmlFor="sse-bulk-owner" className="sr-only">Assign selected orders</label><ProductSelect aria-label="Bulk assign owner" id="sse-bulk-owner" value="" disabled={!canEdit || bulkBusy || !selectedRows.length} onChange={event => event.target.value && void bulkUpdate({ assignee: event.target.value })} className={`${FIELD} cursor-pointer`}><option value="">Bulk assign…</option>{people.map(person => <option key={person} value={person}>{person}</option>)}</ProductSelect>
        <label htmlFor="sse-bulk-date" className="text-[11px] text-dark-text2">Follow-up</label><input id="sse-bulk-date" type="date" value={bulkDate} disabled={!canEdit || bulkBusy || !selectedRows.length} onChange={event => setBulkDate(event.target.value)} className={FIELD} />
        <button type="button" disabled={!canEdit || bulkBusy || !selectedRows.length || !bulkDate} onClick={() => void bulkUpdate({ due_date: bulkDate })} className={BUTTON}><CalendarClock size={13} aria-hidden />Set follow-up</button>
        <button type="button" onClick={() => setSelected(new Set())} disabled={bulkBusy} className={`${BUTTON} !border-transparent`}><X size={12} aria-hidden />Clear selection</button>
        {bulkBusy && <span role="status" className="text-xs text-dark-text2">Saving…</span>}
      </div>}

      {workflowError && <p role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{workflowError}</p>}
      {notice && <p role="status" className="mb-3 rounded-md border border-dark-border bg-dark-bg2 px-3 py-2 text-xs text-dark-text2">{notice}</p>}
      {filters.tab === "mine" && <p className="mb-2 text-[11px] text-dark-text2">{myIdentities.length ? `Assigned to ${auth?.user?.name || auth?.user?.email}. Team assignments appear in the Action queue.` : "Your account identity is unavailable. My work cannot be matched to an owner yet."}</p>}

      <PageLoadingBoundary loading={loading && !data} error={Boolean(readError && !data)} scope="page" name="ShipStation Exceptions" skeletonKey="shipstation_exceptions" variant="table" contentOnly columns={[
        { key: "priority", label: "Priority", kind: "dropdown" }, { key: "order", label: "Order / store", kind: "sku" },
        { key: "issue", label: "Issue", kind: "text" }, { key: "deadline", label: "Deadline", kind: "text" },
        { key: "event", label: "Last event", kind: "text" }, { key: "owner", label: "Owner / follow-up", kind: "dropdown" },
        { key: "action", label: "Next action", kind: "text" },
      ]}>
        {!paged.length ? <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-md border border-dark-border bg-dark-bg2 p-5 text-center">
          <Inbox size={24} aria-hidden className="text-dark-text2" />
          <p className="text-xs font-semibold">{readError && !data ? "The exception source could not be loaded" : !data ? "Loading the action queue…" : "No exceptions in this view"}</p>
          <p className="max-w-lg text-xs text-dark-text2">{readError && !data ? readError : !data ? "Checking source data and local follow-ups." : filters.tab === "action" && filters.openOnly && !hasFilters ? "Open actionable work will appear here. Check Data review for records needing verification." : "Try a different queue or clear the filters."}</p>
          {readError && !data ? <button type="button" onClick={() => void load()} className={BUTTON}>Retry read</button> : hasFilters && <button type="button" onClick={clearFilters} className={BUTTON}>Clear filters</button>}
        </div> : <>
          <div className="hidden overflow-x-auto rounded-xl border border-dark-border bg-dark-bg2 shadow-sm md:block">
            <ColorableTable id="shipstation-action-queue"><table className="w-full border-separate border-spacing-0 text-center text-xs" style={{ minWidth: tableMinWidth }}>
              <caption className="sr-only">Shipping exception queue. One order may have several exception rows. Selection applies to the whole order.</caption>
              <thead className="sticky top-0 z-10 border-b-2 border-dark-border bg-dark-bg2">
                <tr>
                  <PC.Headers>
                  <th scope="col" data-pin-ignore className="w-10 px-2"><input type="checkbox" aria-label="Select all editable orders on this page" checked={allSelected} ref={node => { if (node) node.indeterminate = partlySelected && !allSelected; }} disabled={!canEdit || bulkBusy || !pageIds.length} onChange={togglePageSelection} className="h-4 w-4 cursor-pointer accent-dark-accent disabled:cursor-not-allowed" /></th>
                  {shownColumns.map(key => renderHeaderPill({ pinKey: key, width: COLUMN_WIDTHS[key], children: <span style={exceptionColumnStyles[`exception:${key}`]?.color ? { color: exceptionColumnStyles[`exception:${key}`].color } : undefined}>{exceptionColumnStyles[`exception:${key}`]?.emoji}{exceptionLabel(key)}</span> }))}
                  </PC.Headers>
                </tr>
              </thead>
              <tbody>
                {paged.map(row => <tr key={row.exception_id} tabIndex={0} aria-label={`Open ${row.store} order ${row.order_number}: ${row.issue_type}`} onClick={() => setOpenRow(row)} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); setOpenRow(row); } }}
                  className={`cursor-pointer border-b border-dark-border/50 transition-colors duration-150 last:border-b-0 hover:bg-dark-bg3/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dark-accent ${selected.has(row.id) ? "bg-dark-accent/5" : ""} h-10`}>
                  <PC.Cells rowId={row.exception_id}>
                  <td className="px-2 py-2 align-middle" onClick={event => event.stopPropagation()}><input type="checkbox" aria-label={`Select ${row.store} order ${row.order_number}`} title={!canAssignOrder(row) ? "Verify the store and order number in Data review before assigning." : undefined} checked={selected.has(row.id)} disabled={!canEdit || bulkBusy || !canAssignOrder(row)} onChange={() => toggleSelection(row.id)} className="h-4 w-4 cursor-pointer accent-dark-accent disabled:cursor-not-allowed" /></td>
                  {shownColumns.map(key => { const cell = renderCell(key, row); const color = exceptionColumnStyles[`exception:${key}`]?.color; return cell && color ? cloneElement(cell, { style: { backgroundColor: `${color}25` } }) : cell; })}
                  </PC.Cells>
                </tr>)}
              </tbody>
            </table></ColorableTable>
          </div>
          <div className="space-y-2 md:hidden">
            {paged.map(row => <article key={row.exception_id} className={`rounded-md border p-3 ${selected.has(row.id) ? "border-dark-accent bg-dark-accent/5" : "border-dark-border bg-dark-bg2"}`}>
              <div className="mb-2 flex items-center justify-between gap-2"><span className={`${PILL} ${priorityClass(row.priority_label)}`}>{row.priority_label}</span><label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-xs text-dark-text2"><input type="checkbox" aria-label={`Select ${row.store} order ${row.order_number}`} disabled={!canEdit || bulkBusy || !canAssignOrder(row)} checked={selected.has(row.id)} onChange={() => toggleSelection(row.id)} className="h-4 w-4 cursor-pointer accent-dark-accent" />Select order</label></div>
              <button type="button" onClick={() => setOpenRow(row)} className="mb-3 w-full cursor-pointer rounded-md text-left transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"><span className="font-mono text-xs font-semibold">#{row.order_number}</span><span className="ml-2 text-xs text-dark-text2">{row.store}</span><span className="mt-1 block text-xs font-semibold">{row.issue_type}</span><span className="mt-1 block text-[11px] text-dark-text2">{row.stage}{row.needs_review && " · Data review"}</span></button>
              <dl className="mb-3 grid grid-cols-2 gap-3"><div><dt className="mb-1 text-[11px] text-dark-text2">Deadline</dt><dd><Deadline row={row} dates={dates} /></dd></div><div><dt className="mb-1 text-[11px] text-dark-text2">Last event</dt><dd className="text-xs">{row.last_event || "Not available"}{row.last_event_at ? ` · ${relativeAge(row.last_event_at)}` : ""}</dd></div></dl>
              <div className="flex flex-wrap items-center justify-between gap-3"><OwnerSelect row={row} people={people} canEdit={canEdit && !bulkBusy && canAssignOrder(row)} onSaved={load} /><NextAction row={row} onOpen={() => setOpenRow(row)} className={BUTTON} /></div>
            </article>)}
          </div>
        </>}
      </PageLoadingBoundary>
      </>}
    </div>

    {view === "classic" && <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-dark-border bg-dark-bg2 px-3 py-2 sm:px-4">
      <div className="text-[11px] text-dark-text2"><span>Sorted by missed deadline, then customer risk</span></div>
      <div className="flex items-center gap-2"><button type="button" aria-label="Previous page" disabled={currentPage === 1 || bulkBusy} onClick={() => changePage(currentPage - 1)} className={`${BUTTON} !px-2`}><ChevronLeft size={14} aria-hidden /></button>{pageNumbers(currentPage, pageCount).map((number, index) => number === 0
          ? <span key={`gap-${index}`} aria-hidden className="px-1 text-xs text-dark-text3">…</span>
          : <button key={number} type="button" aria-label={`Page ${number}`} aria-current={number === currentPage ? "page" : undefined} disabled={bulkBusy} onClick={() => changePage(number)}
              className={`h-8 min-w-8 cursor-pointer rounded-md border px-2 text-xs tabular-nums transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${number === currentPage ? "border-indigo-300 bg-indigo-50 font-semibold text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300" : "border-dark-border bg-dark-bg2 text-dark-text2 hover:bg-dark-bg3"}`}>{number}</button>)}<button type="button" aria-label="Next page" disabled={currentPage >= pageCount || bulkBusy} onClick={() => changePage(currentPage + 1)} className={`${BUTTON} !px-2`}><ChevronRight size={14} aria-hidden /></button></div>
      {allClearVerified(data, readError) && <div className="ml-auto flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"><CheckCircle2 size={20} aria-hidden /><div><strong>All clear — no overdue orders</strong><span className="mt-0.5 block text-[11px]">Last successful sync {relativeAge(data?.freshness.live_last_success_at)}</span></div></div>}
    </footer>}
    {openRow && <ExceptionModal key={openRow.id} position={openRowIndex + 1} total={visible.length} selectedTab={modalTab} onTabChange={setModalTab} onPrevious={openRowIndex > 0 ? () => navigateException(-1) : undefined} onNext={openRowIndex >= 0 && openRowIndex < visible.length - 1 ? () => navigateException(1) : undefined} row={openRow} people={people} stages={stages} canEdit={canEdit && canAssignOrder(openRow)} onSaved={applyPatch} onClose={closeDetail} />}
    {rulesOpen && <RulesDrawer canEdit={canEdit} onClose={() => setRulesOpen(false)} onSaved={() => { void load(); }} />}
    </PC.Provider>
  </div>;
}
