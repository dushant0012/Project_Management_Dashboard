import { PopupHeader } from "../components/ui/PopupHeader";
import ColorableTable from "../components/table/ColorableTable";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode, type SyntheticEvent } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, Bell, Box, Check, ChevronDown, ClipboardCheck, Clock3, FileSpreadsheet, FileText, MessageSquare, Plus, Printer, RefreshCw, Search, Settings, Settings2, ShieldAlert, Trash2, X } from "lucide-react";
import { DashboardCustomizationModal } from "../components/dashboard-customization/DashboardCustomizationModal";
import { OrderConnectionModal } from "../components/custom-pages/order-management/OrderConnectionModal";
import { CustomPageRecordModal } from "../components/custom-pages/CustomPageRecordModal";
import type { RowModalInfoCardItem } from "../components/data-workspace";
import { ReachOutsBody, type ReachOutRecordStore, type StoredReachOut } from "../components/customer-master/bodies/ReachOutsBodies";
import { RowTagsPanel } from "../components/shipping-cost-control/ShippingRowModal";
import { PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL, ProductTablePagination } from "../components/ProductTableChrome";
import { type DashboardCustomizationDefinition, useDashboardCustomization } from "../features/dashboardCustomization";
import { Filters, useCustomPageColumnOverrides, type ColumnOverride, type FiltersColumnsConfig } from "../components/custom-pages/Filters";
import { InputSaveQueue, type InputSaveState } from "../components/viktor/inputSaveQueue";
import { api, downloadApiFile, request } from "../lib/api";
import { buildDispatchOrderProducts, dispatchOrderKey, type DispatchOrderProduct } from "./dispatchBoardProducts";
import "./DispatchBoardPage.css";

type View = "orders" | "risky" | "cs" | "settings";
type Segment = "pickups" | "warehouse";
type Route = "pickups" | "picklist";
type Queue = "pickup" | "picklist" | "review";
type WorkStatus = "New" | "Ordered" | "Confirmed" | "Out of stock" | "Picked" | "Resolved";
type ContactStatus = "Not resolved" | "Pending" | "Resolved";
type SheetField = { key: string; label: string; value: string };
type Order = { id: string; orderNumber: string; orderDate: string; customer: string; style: string; sku: string; vendor: string; price: number; quantity: number; imageUrl: string; store: string; queue: Queue; flags: string[]; workStatus: WorkStatus; confirmationNumber: string; notes: string; sheetSection: string; sheetSectionOrder: number | null; sheetFields: SheetField[]; sheetRowNumber: number | null };
type BoardLine = { id: string; order_number: string; order_date: string; customer_name: string; item_name: string; sku: string; vendor: string; price: number; quantity: number; image_url?: string; store: string; queue: Queue; flags: string[]; work_status: WorkStatus; confirmation_number: string; notes: string; sheet_section: string; sheet_section_order: number | null; sheet_fields?: SheetField[]; sheet_row_number?: number | null };
type PickupSlot = { row: number; sku: string; channel: string; order_number: string; status: string; notes: string; style: string; complete: boolean };
type PickupLabel = { name: string; row: number; order: number; rows: PickupSlot[] };
type BoardResponse = { lines: BoardLine[]; pickup_labels?: PickupLabel[] };
type PickupRowValues = { label: string; label_row: number; row_number: number; sku: string; channel: string; order_number: string; status: string; notes: string; style: string };
type PicklistRowValues = { section: string; sku: string; rack: string; channel: string; order_number: string; notes: string };
type RiskRowSource = "riskey" | "rf_hold";
type RiskRowValues = { source: RiskRowSource; order_number: string; date_flagged: string; customer: string; risk_level: string; order_value: string; reason: string; warning_signs: string; review_action: string; review_status: string; reviewer_notes: string };
type NotificationSettings = { pickup_responsible_email: string; picklist_responsible_email: string };
type NotificationData = { recipient: string; recipients?: string[]; cc?: string[]; subject: string; columns?: Array<{ key: string; label: string }>; rows: Array<{ id: string; notification_values?: Record<string, string> }> };
type RiskCase = { order_number: string; date_flagged: string; customer: string; risk_level: string; reason: string; warning_signs: string; review_action: string; order_value: number; review_status: string; reviewer_notes: string; resolution_date: string; rf_status: string; follow_up: string; sources: string[]; riskey_fields: SheetField[]; rf_hold_fields: SheetField[] };
type RiskResponse = { cases: RiskCase[]; last_synced: string; review_status_options?: string[]; rf_review_status_options?: string[] };
type CSContact = { id: string; reachout_id: number; order_number: string; cs_person: string; method: string; customer_message: string; next_step: string; status: ContactStatus; created_at: string; resolved_at: string; occurred_at: string; worked: number; outcome: string; notes: string };
type DashboardUser = { id: number; name: string; current: boolean };
type SourcePage = { id: string; title: string; sources: Array<{ sheet_url: string }> };

const PAGE_SIZE = 50;
const PRODUCTS_COLUMN = "__order_products";
const CATEGORY_COLUMN = "__sheet_section";
const CLOSEOUT_MATCH_LABEL = "Closeout Price (Match)";
const VIEWS: Array<{ id: View; label: string; icon: typeof Box }> = [
  { id: "orders", label: "Daily orders", icon: Box },
  { id: "risky", label: "RF & risky", icon: AlertTriangle },
  { id: "cs", label: "CS follow-ups", icon: MessageSquare },
  { id: "settings", label: "Settings", icon: Settings },
];
const ORDER_COLUMNS = ["Order", "Style", "SKU", "Price", "Sales tag", "Store", "Flags"] as const;
type OrderColumn = typeof ORDER_COLUMNS[number];
const RISK_COLUMNS = ["Order #", "Review Status", "Reviewer Notes", "Customer", "Date Flagged", "Risk Level", "Order Value", "Why It Was Flagged", "Warning Signs", "What We Should Review"] as const;
type RiskColumn = typeof RISK_COLUMNS[number];

const DEFAULT_TOOLS = { search: true, filter: true, table: true, columns: true, sorting: true, pagination: true, show_sync: false, show_export: true };
const DISPATCH_CUSTOMIZATION: DashboardCustomizationDefinition = {
  dashboardId: "dispatch_board",
  savedViewFields: ORDER_COLUMNS.map(key => ({ key, label: key, kind: key === "Price" ? "number" : "text" })),
  defaultConfig: {
    version: 1,
    general: { display_name: "Order Desk", description: "Google Sheet orders, risk records, and notification settings.", default_tab: "orders", refresh_seconds: 0 },
    tools: DEFAULT_TOOLS,
    tools_by_tab: Object.fromEntries(VIEWS.map(tab => [tab.id, DEFAULT_TOOLS])),
    tabs: VIEWS.map((tab, order) => ({ key: tab.id, label: tab.label, visible: true, order })),
    metrics: [], sections: [],
    tables: { orders: { columns: ORDER_COLUMNS.map((key, order) => ({ key, label: key, visible: true, order })), page_size: PAGE_SIZE } },
    default_filters: { period: "", channel: "", exception: "", search: "" },
    filter_columns: ["Store", "Flags"],
    filter_columns_by_tab: { orders: ["Store", "Flags"] },
    visible_columns_by_tab: { orders: [...ORDER_COLUMNS], risky: [...RISK_COLUMNS] },
    pinned_columns_by_tab: {}, tab_labels: {}, hidden_tabs: [],
    display: { variance_warning: 0, variance_danger: 0, empty_value: "—" }, saved_views: [],
    row_modal: { tabs_by_sheet: {}, enabled_by_sheet: {}, column_color_rules_by_sheet: {} },
  },
};
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const isPlaceholderVendor = (value: string) => /^b_[a-z0-9]+$/i.test(value.trim());
const toOrder = (x: BoardLine): Order => ({ id: x.id, orderNumber: x.order_number, orderDate: x.order_date, customer: x.customer_name, style: x.item_name, sku: x.sku, vendor: isPlaceholderVendor(x.vendor) ? "" : x.vendor, price: x.price, quantity: x.quantity, imageUrl: x.image_url || "", store: x.store, queue: x.queue, flags: x.flags || [], workStatus: x.work_status, confirmationNumber: x.confirmation_number, notes: x.notes, sheetSection: x.sheet_section || "", sheetSectionOrder: x.sheet_section_order, sheetFields: (x.sheet_fields || []).map(field => x.queue === "pickup" && field.key === "column_g" ? { ...field, label: CLOSEOUT_MATCH_LABEL } : field), sheetRowNumber: x.sheet_row_number ?? null });
const vendorName = (o: Order) => o.vendor || "(No vendor)";
const warehouse = (o: Order) => o.queue === "picklist";
// Notification counts only. The order table keeps sheet or column order so a row with no vendor is not pinned first.
const grouped = (rows: Order[]) => { const map = new Map<string, Order[]>(); rows.forEach(o => map.set(vendorName(o), [...(map.get(vendorName(o)) || []), o])); return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)); };
const ago = (value: string) => { const n = new Date(value).valueOf(); if (!n) return ""; const m = Math.max(0, Math.round((Date.now() - n) / 60000)); return m < 2 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const hasReturns = (r?: RiskCase) => Boolean(r && /return history|returned|refund|chargeback|return record/i.test(`${r.reason} ${r.warning_signs}`));
const hasRF = (r?: RiskCase) => Boolean(r && (`${r.risk_level} ${r.reason}`.toLowerCase().includes("restock") || r.sources.includes("RF Hold Orders")));
const sheetFieldValue = (fields: SheetField[] | undefined, key: string) => fields?.find(field => field.key === key)?.value || "";
const riskColumnValue = (risk: RiskCase, column: RiskColumn): string => {
  const values: Record<RiskColumn, string> = {
    "Date Flagged": sheetFieldValue(risk.riskey_fields, "column_a") || risk.date_flagged,
    "Order #": sheetFieldValue(risk.riskey_fields, "column_b") || risk.order_number,
    Customer: sheetFieldValue(risk.riskey_fields, "column_c") || risk.customer,
    "Risk Level": sheetFieldValue(risk.riskey_fields, "column_d") || risk.risk_level,
    "Order Value": sheetFieldValue(risk.riskey_fields, "column_h") || (risk.order_value ? money(risk.order_value) : ""),
    "Review Status": sheetFieldValue(risk.riskey_fields, "column_i") || risk.review_status || (!risk.sources.includes("RISKEY") ? risk.rf_status : ""),
    "Reviewer Notes": sheetFieldValue(risk.riskey_fields, "column_j") || risk.reviewer_notes,
    "Why It Was Flagged": sheetFieldValue(risk.riskey_fields, "column_e") || risk.reason,
    "Warning Signs": sheetFieldValue(risk.riskey_fields, "column_f") || risk.warning_signs,
    "What We Should Review": sheetFieldValue(risk.riskey_fields, "column_g") || risk.review_action,
  };
  return values[column] || "";
};
type CellTone = "id" | "neutral" | "sky" | "violet" | "teal" | "pink" | "ok" | "warning" | "danger" | "accent";
const STATUSY = /status|level|risk|flag|closeout|rf|review|picked|confirm/;
const statusTone = (v: string): CellTone | "" =>
  /\b(not resolved|high|reject(ed)?|cancel(l?ed)?|out of stock|oos|fraud|chargeback)\b/.test(v) ? "danger"
  : /\b(medium|pending|hold|under review|review|waiting|new|partial|manual)\b/.test(v) ? "warning"
  : /\b(ordered|in progress)\b/.test(v) ? "accent"
  : /\b(conf(?:irm(?:ed)?)?|done|complete(d)?|resolved|picked|received|approved|low|shipped|yes|cleared)\b/.test(v) ? "ok" : "";
const cellTone = (label: string, value: string): CellTone | "money" | "text" => {
  const l = label.toLowerCase(), v = value.trim().toLowerCase();
  if (value.length > 48) return "text";
  if (v === "yes") return "ok";
  if (v === "no") return "neutral";
  if (value.length <= 24 && /\b(oos|out of stock)\b/.test(v)) return "danger";
  if (STATUSY.test(l)) { const tone = statusTone(v); if (tone) return tone; }
  if (/value|price|amount|total|cost/.test(l) || /^\$\s?[\d,.]+$/.test(value.trim())) return "money";
  if (/sku/.test(l)) return "violet";
  if (/style/.test(l)) return "pink";
  if (/order/.test(l)) return "id";
  if (/status|ship|carrier/.test(l)) return "teal";
  if (/category|channel|store|vendor|source/.test(l)) return "sky";
  if (/date|flagged/.test(l)) return "violet";
  if (/customer|name|note/.test(l)) return "text";
  return "neutral";
};
/** Presentation only: shows the sheet value unchanged, wrapped in a tone pill. */
function SheetCell({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  const tone = cellTone(label, value);
  if (tone === "text") {
    const l = label.toLowerCase();
    const note = /why|flag|reason/.test(l) ? "danger" : /warning/.test(l) ? "warning" : /review|should/.test(l) ? "sky" : /reviewer|note/.test(l) ? "violet" : "slate";
    return value.length > 24 ? <span className={`db-cell-text tone-${note}`} tabIndex={0}><span>{value}</span></span> : <span className="db-cell-plain">{value}</span>;
  }
  if (tone === "money") return <span className="db-cell-money">{value}</span>;
  const statusCell = STATUSY.test(label.toLowerCase()) && ["ok", "warning", "danger", "accent"].includes(tone);
  return <span className={`db-cell-pill tone-${tone} ${statusCell ? "is-status" : ""}`} title={value}>
    {statusCell && tone === "ok" && <Check size={11} aria-hidden="true" />}
    {statusCell && tone === "warning" && <Clock3 size={11} aria-hidden="true" />}
    {statusCell && tone === "danger" && <AlertTriangle size={11} aria-hidden="true" />}
    {value}
  </span>;
}

function OrderProductsCell({ products, onOpen }: { products: DispatchOrderProduct[]; onOpen: () => void }) {
  if (!products.length) return <span className="db-cell-plain">—</span>;
  return <button type="button" className="db-order-products" aria-label={`View all ${products.length} item${products.length === 1 ? "" : "s"} in this order`} onClick={event => { event.stopPropagation(); onOpen(); }} onKeyDown={event => event.stopPropagation()}>View all</button>;
}

function ItemThumbnail({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return <div className="db-item-image">{src && !failed ? <img src={src} alt={name} loading="lazy" onError={() => setFailed(true)} /> : <Box size={25} aria-hidden="true" />}</div>;
}

function ItemListModal({ order, items, onClose }: { order: Order; items: DispatchOrderProduct[]; onClose: () => void }) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  return <div className="db-modal-scrim" onMouseDown={event => event.target === event.currentTarget && onClose()}><div className="db-modal db-item-list-modal" role="dialog" aria-modal="true" aria-labelledby="dispatch-items-title"><PopupHeader crumbs="Dispatch board" title={<h2 id="dispatch-items-title">Items in order #{order.orderNumber.replace(/^#/, "")}</h2>} review={{ kind: "dispatch_details", label: "Dispatch details" }} actions={<button type="button" onClick={onClose} aria-label="Close item list"><X size={17} /></button>} /><div className="db-modal-body"><div className="db-modal-items">{items.map(item => <article key={`${(item.sku || item.name).toLocaleLowerCase()}-${item.unitPrice}`}><ItemThumbnail src={item.imageUrl} name={item.name} /><div className="db-item-main"><strong>{item.name}</strong><small>{item.sku || "No SKU"}</small><dl><div><dt>Quantity</dt><dd>{item.quantity}</dd></div><div><dt>Unit price</dt><dd>{money(item.unitPrice)}</dd></div><div><dt>Total</dt><dd>{money(item.unitPrice * item.quantity)}</dd></div><div><dt>Order date</dt><dd>{item.orderDate || "—"}</dd></div><div><dt>Store</dt><dd>{item.store || "—"}</dd></div><div><dt>Vendor</dt><dd>{item.vendor || "—"}</dd></div></dl></div></article>)}</div></div></div></div>;
}

const sheetCellKey = (lineId: string, fieldKey: string) => JSON.stringify([lineId, fieldKey]);

function useDispatchSheetAutosave(onSave: (lineId: string, fieldKey: string, value: string) => Promise<void>) {
  const [states, setStates] = useState<Record<string, InputSaveState>>({});
  const saveRef = useRef(onSave), mounted = useRef(true);
  useEffect(() => { saveRef.current = onSave; }, [onSave]);
  const [queue] = useState(() => new InputSaveQueue<string>({
    write: async (key, value) => {
      const [lineId, fieldKey] = JSON.parse(key) as [string, string];
      await saveRef.current(lineId, fieldKey, value);
    },
    onState: (key, state) => { if (mounted.current) setStates(current => ({ ...current, [key]: state })); },
  }));
  useEffect(() => {
    mounted.current = true;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!queue.hasPending()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      mounted.current = false;
      window.removeEventListener("beforeunload", beforeUnload);
      void queue.flushAll().catch(() => undefined);
    };
  }, [queue]);
  return {
    states,
    pendingValue: (key: string) => queue.pendingValue(key),
    save: (key: string, value: string, immediate = false) => { queue.enqueue(key, value); if (immediate) void queue.flush(key).catch(() => undefined); },
    flush: (key: string) => void queue.flush(key).catch(() => undefined),
    retry: (key: string) => void queue.flush(key).catch(() => undefined),
  };
}

type DispatchSheetAutosave = ReturnType<typeof useDispatchSheetAutosave>;

function EditableSheetCell({ order, field, autosave }: { order: Order; field: SheetField; autosave: DispatchSheetAutosave }) {
  const key = sheetCellKey(order.id, field.key), state = autosave.states[key];
  const value = autosave.pendingValue(key) ?? field.value;
  const tone = cellTone(field.label, value), statusEditor = STATUSY.test(field.label.toLowerCase());
  const stop = (event: SyntheticEvent) => event.stopPropagation();
  const message = state?.status === "pending" ? "Waiting…" : state?.status === "saving" ? "Saving…" : state?.status === "saved" ? "Saved" : "";
  return <div className={`db-sheet-editor ${statusEditor ? `db-status-editor tone-${tone}` : ""}`}>
    <input type="text" maxLength={2000} aria-label={`${field.label} for order ${order.orderNumber}`} value={value} onClick={stop} onKeyDown={stop} onChange={event => autosave.save(key, event.target.value)} onBlur={() => autosave.flush(key)} />
    <span className={`db-sheet-save ${state?.status || ""}`} role="status" aria-live="polite">{state?.status === "error" ? <button type="button" title={state.error} onClick={event => { event.stopPropagation(); autosave.retry(key); }}>Retry</button> : message}</span>
  </div>;
}

function EditableRiskNotesCell({ risk, autosave }: { risk: RiskCase; autosave: DispatchSheetAutosave }) {
  const fieldKey = risk.sources.includes("RISKEY") ? "column_j" : "rf_column_c";
  const key = sheetCellKey(risk.order_number, fieldKey), state = autosave.states[key];
  const value = autosave.pendingValue(key) ?? riskColumnValue(risk, "Reviewer Notes");
  const stop = (event: SyntheticEvent) => event.stopPropagation();
  const message = state?.status === "pending" ? "Waiting…" : state?.status === "saving" ? "Saving…" : state?.status === "saved" ? "Saved" : "";
  return <div className="db-sheet-editor db-risk-notes-editor">
    <textarea rows={2} maxLength={2000} aria-label={`Reviewer Notes for order ${risk.order_number}`} value={value} onClick={stop} onKeyDown={stop} onChange={event => autosave.save(key, event.target.value)} onBlur={() => autosave.flush(key)} />
    <span className={`db-sheet-save ${state?.status || ""}`} role="status" aria-live="polite">{state?.status === "error" ? <button type="button" title={state.error} onClick={event => { event.stopPropagation(); autosave.retry(key); }}>Retry</button> : message}</span>
  </div>;
}
const loadEmptyModalContent = async () => ({ items: {} });

function isWithinDateFilter(orderDateStr: string, from: string, to: string, periodDays: number | null): boolean {
  if (!from && !to && !periodDays) return true;
  if (!orderDateStr) return true;
  const time = new Date(orderDateStr).getTime();
  if (isNaN(time)) return true;

  if (periodDays) {
    const cutoff = Date.now() - periodDays * 86400000;
    if (time < cutoff) return false;
  }
  if (from) {
    const fromTime = new Date(`${from}T00:00:00`).getTime();
    if (!isNaN(fromTime) && time < fromTime) return false;
  }
  if (to) {
    const toTime = new Date(`${to}T23:59:59.999`).getTime();
    if (!isNaN(toTime) && time > toTime) return false;
  }
  return true;
}

export default function DispatchBoardPage({ pageId }: { pageId?: string }) {
  const [view, setView] = useState<View>("orders"), [orders, setOrders] = useState<Order[]>([]), [risks, setRisks] = useState<RiskCase[]>([]), [contacts, setContacts] = useState<CSContact[]>([]), [users, setUsers] = useState<DashboardUser[]>([]);
  const [notifications, setNotifications] = useState<NotificationSettings>({ pickup_responsible_email: "", picklist_responsible_email: "" });
  const [loading, setLoading] = useState(true), [error, setError] = useState(""), [riskSynced, setRiskSynced] = useState(""), [reviewStatusOptions, setReviewStatusOptions] = useState<string[]>([]), [rfReviewStatusOptions, setRfReviewStatusOptions] = useState<string[]>([]);
  const [drawer, setDrawer] = useState<string | null>(null), [newContact, setNewContact] = useState(false), [mail, setMail] = useState<{ section: Route; vendor: string; lineIds: string[] } | null>(null), [notified, setNotified] = useState<Record<string, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pickupLabels, setPickupLabels] = useState<PickupLabel[]>([]);
  const [sourcePage, setSourcePage] = useState<SourcePage | null>(null), [connectionOpen, setConnectionOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const customizationDefinition = useMemo(() => ({
    ...DISPATCH_CUSTOMIZATION,
    defaultConfig: { ...DISPATCH_CUSTOMIZATION.defaultConfig, general: { ...DISPATCH_CUSTOMIZATION.defaultConfig.general, display_name: sourcePage?.title || "Order Desk" } },
  }), [sourcePage?.title]);
  const customization = useDashboardCustomization(customizationDefinition, pageId);

  // Filters state (search query, store filter, date range, period window)
  const [queries, setQueries] = useState<Record<View, string>>({ orders: "", risky: "", cs: "", settings: "" });
  const query = queries[view];
  const setQuery = useCallback((value: string) => setQueries(current => ({ ...current, [view]: value })), [view]);
  const [store, setStore] = useState("");
  const [vendor, setVendor] = useState("");
  const [onlyPending, setOnlyPending] = useState(false);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [periodDays, setPeriodDays] = useState<number | null>(null);
  useEffect(() => setSelectedIds(new Set()), [view, query, store, vendor, dateFrom, dateTo, periodDays]);

  // Column overrides (emojis, colors) & visible columns per tab
  const { columnOverrides, updateColumnOverride } = useCustomPageColumnOverrides(pageId || "dispatch_board");
  const [visibleColumnsOrders, setVisibleColumnsOrders] = useState<string[]>(() => customization.config.visible_columns_by_tab?.orders || [...ORDER_COLUMNS]);
  const [visibleColumnsRisky, setVisibleColumnsRisky] = useState<string[]>(() => {
    const saved = (customization.config.visible_columns_by_tab?.risky || []).filter(column => RISK_COLUMNS.includes(column as RiskColumn));
    const columns = saved.length ? saved : [...RISK_COLUMNS];
    const reviewColumns = ["Review Status", "Reviewer Notes"].filter(column => columns.includes(column));
    const ordered = columns.filter(column => !reviewColumns.includes(column));
    ordered.splice(Math.max(0, ordered.indexOf("Order #") + 1), 0, ...reviewColumns);
    if (!ordered.includes("Date Flagged")) return ordered;
    ordered.splice(ordered.indexOf("Date Flagged"), 1);
    ordered.splice(Math.max(0, ordered.indexOf("Customer") + 1), 0, "Date Flagged");
    return ordered;
  });

  const toggleOrderColumn = (col: string) => {
    setVisibleColumnsOrders(prev => prev.includes(col) ? (prev.length > 1 ? prev.filter(c => c !== col) : prev) : [...prev, col]);
  };
  const toggleRiskColumn = (col: string) => {
    setVisibleColumnsRisky(prev => prev.includes(col) ? (prev.length > 1 ? prev.filter(c => c !== col) : prev) : [...prev, col]);
  };

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [b, n, r, c, u] = await Promise.all([
        request<BoardResponse>("/dispatch-board", { cache: "no-store" }),
        request<NotificationSettings>("/dispatch-board/settings/notifications", { cache: "no-store" }),
        request<RiskResponse>("/dispatch-board/risks", { cache: "no-store" }),
        request<CSContact[]>("/dispatch-board/contacts", { cache: "no-store" }),
        request<DashboardUser[]>("/dispatch-board/users", { cache: "no-store" }),
      ]);
      setOrders(b.lines.map(toOrder));
      setPickupLabels(b.pickup_labels || []);
      setSelectedIds(new Set());
      setNotifications(n); setRisks(r.cases); setRiskSynced(r.last_synced); setReviewStatusOptions(r.review_status_options || []); setRfReviewStatusOptions(r.rf_review_status_options || []); setContacts(c); setUsers(u);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load Order Desk"); }
    finally { setLoading(false); }
  }, []);
  const loadSourcePage = useCallback(async (): Promise<SourcePage | null> => {
    if (!pageId) return null;
    const page = (await api.customPages.list()).find(item => item.id === pageId);
    if (!page) return null;
    const source = { id: page.id, title: page.title, sources: page.sources };
    setSourcePage(source);
    return source;
  }, [pageId]);
  useEffect(() => { let cancelled = false; void (async () => {
    const [, source] = await Promise.all([load(), loadSourcePage()]);
    if (!pageId || cancelled || !source?.sources[0]?.sheet_url) return;
    try {
      await request(`/dispatch-board/pages/${encodeURIComponent(pageId)}/import`, { method: "POST", timeoutMs: 120000 });
      if (!cancelled) await load();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not import the connected Google Sheet";
      if (!cancelled) setError(message);
    }
  })(); return () => { cancelled = true; }; }, [load, loadSourcePage, pageId]);
  const latest = useMemo(() => { const map = new Map<string, CSContact>(); contacts.forEach(contact => { if (!map.has(contact.order_number)) map.set(contact.order_number, contact); }); return map; }, [contacts]);
  const updateLine = async (id: string, changes: Partial<{ work_status: WorkStatus; confirmation_number: string; notes: string }>) => { const x = await request<BoardResponse["lines"][number]>(`/dispatch-board/lines/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(changes) }); setOrders(rows => rows.map(o => o.id === id ? { ...o, workStatus: x.work_status, confirmationNumber: x.confirmation_number, notes: x.notes } : o)); };
  const updateSheetField = useCallback(async (id: string, fieldKey: string, value: string) => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before editing.");
    const x = await request<BoardResponse["lines"][number]>(`/dispatch-board/pages/${encodeURIComponent(pageId)}/lines/${encodeURIComponent(id)}/sheet-field`, { method: "PATCH", body: JSON.stringify({ field_key: fieldKey, value }) });
    setOrders(rows => rows.map(order => order.id !== id ? order : { ...order, workStatus: x.work_status, confirmationNumber: x.confirmation_number, notes: x.notes, sheetFields: x.sheet_fields || order.sheetFields }));
  }, [pageId]);
  const applyPickupBoard = useCallback((board: BoardResponse) => {
    setOrders(board.lines.map(toOrder));
    setPickupLabels(board.pickup_labels || []);
    setSelectedIds(new Set());
  }, []);
  const updatePickupRow = useCallback(async (values: PickupRowValues) => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before editing a row.");
    const board = await request<BoardResponse>(`/dispatch-board/pages/${encodeURIComponent(pageId)}/pickup-rows/${values.row_number}`, { method: "PUT", body: JSON.stringify(values), timeoutMs: 120000 });
    applyPickupBoard(board);
  }, [applyPickupBoard, pageId]);
  const refreshPickupRows = useCallback(async () => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before loading Next Day rows.");
    await request(`/dispatch-board/pages/${encodeURIComponent(pageId)}/import`, { method: "POST", timeoutMs: 120000 });
    applyPickupBoard(await request<BoardResponse>("/dispatch-board", { cache: "no-store" }));
  }, [applyPickupBoard, pageId]);
  const addPicklistRow = useCallback(async (values: PicklistRowValues) => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before adding a row.");
    const board = await request<BoardResponse>(`/dispatch-board/pages/${encodeURIComponent(pageId)}/picklist-rows`, { method: "POST", body: JSON.stringify(values), timeoutMs: 120000 });
    applyPickupBoard(board);
  }, [applyPickupBoard, pageId]);
  const deletePicklistRows = useCallback(async (lineIds: string[]) => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before removing a row.");
    const board = await request<BoardResponse>(`/dispatch-board/pages/${encodeURIComponent(pageId)}/picklist-rows/delete`, { method: "POST", body: JSON.stringify({ line_ids: lineIds }), timeoutMs: 120000 });
    applyPickupBoard(board);
  }, [applyPickupBoard, pageId]);
  const applyRiskBoard = useCallback((result: RiskResponse) => {
    setRisks(result.cases);
    setRiskSynced(result.last_synced);
    setReviewStatusOptions(result.review_status_options || []);
    setRfReviewStatusOptions(result.rf_review_status_options || []);
  }, []);
  const addRiskRow = useCallback(async (values: RiskRowValues) => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before adding a row.");
    applyRiskBoard(await request<RiskResponse>(`/dispatch-board/pages/${encodeURIComponent(pageId)}/risk-rows`, { method: "POST", body: JSON.stringify(values), timeoutMs: 120000 }));
  }, [applyRiskBoard, pageId]);
  const deleteRiskRow = useCallback(async (orderNumber: string) => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before removing a row.");
    applyRiskBoard(await request<RiskResponse>(`/dispatch-board/pages/${encodeURIComponent(pageId)}/risk-rows/${encodeURIComponent(orderNumber)}`, { method: "DELETE", timeoutMs: 120000 }));
  }, [applyRiskBoard, pageId]);
  const updateRiskReviewStatus = async (risk: RiskCase, status: string) => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before editing Review Status.");
    await request(`/dispatch-board/pages/${encodeURIComponent(pageId)}/risks/${encodeURIComponent(risk.order_number)}/review-status`, { method: "PATCH", body: JSON.stringify({ status }) });
    setRisks(rows => rows.map(row => row.order_number !== risk.order_number ? row : {
      ...row,
      review_status: risk.sources.includes("RISKEY") ? status : row.review_status,
      rf_status: risk.sources.includes("RISKEY") ? row.rf_status : status,
      riskey_fields: risk.sources.includes("RISKEY") ? row.riskey_fields.map(field => field.key === "column_i" ? { ...field, value: status } : field) : row.riskey_fields,
      rf_hold_fields: risk.sources.includes("RISKEY") ? row.rf_hold_fields : row.rf_hold_fields.map(field => field.key === "column_j" ? { ...field, value: status } : field),
    }));
  };
  const updateRiskReviewerNotes = useCallback(async (risk: RiskCase, value: string) => {
    if (!pageId) throw new Error("Connect this custom page to its Google Sheet before editing Reviewer Notes.");
    const updated = await request<{ reviewer_notes: string }>(`/dispatch-board/pages/${encodeURIComponent(pageId)}/risks/${encodeURIComponent(risk.order_number)}/reviewer-notes`, { method: "PATCH", body: JSON.stringify({ value }) });
    setRisks(rows => rows.map(row => row.order_number !== risk.order_number ? row : {
      ...row,
      reviewer_notes: updated.reviewer_notes,
      riskey_fields: risk.sources.includes("RISKEY") ? row.riskey_fields.map(field => field.key === "column_j" ? { ...field, value: updated.reviewer_notes } : field) : row.riskey_fields,
      rf_hold_fields: risk.sources.includes("RISKEY") ? row.rf_hold_fields : row.rf_hold_fields.map(field => field.key === "column_c" ? { ...field, value: updated.reviewer_notes } : field),
    }));
  }, [pageId]);
  const closeDetails = () => { setDrawer(null); setNewContact(false); };

  // Filtered orders & stores
  const stores = useMemo(() => [...new Set(orders.map(o => o.store).filter(Boolean))].sort(), [orders]);
  const orderMap = useMemo(() => new Map(orders.map(o => [o.orderNumber, o])), [orders]);

  const dateFilteredOrders = useMemo(() => {
    return orders.filter(o => isWithinDateFilter(o.orderDate, dateFrom, dateTo, periodDays));
  }, [orders, dateFrom, dateTo, periodDays]);

  const filteredRisks = useMemo(() => {
    if (!dateFrom && !dateTo && !periodDays && !query.trim() && !store) return risks;
    return risks.filter(r => {
      const matchedOrder = orderMap.get(r.order_number);
      if (matchedOrder) {
        if (!isWithinDateFilter(matchedOrder.orderDate, dateFrom, dateTo, periodDays)) return false;
        if (store && matchedOrder.store !== store) return false;
      }
      if (query.trim()) {
        const term = query.trim().toLowerCase();
        const text = RISK_COLUMNS.map(column => riskColumnValue(r, column)).join(" ").toLowerCase();
        if (!text.includes(term)) return false;
      }
      return true;
    });
  }, [risks, orderMap, dateFrom, dateTo, periodDays, store, query]);

  const handleRefresh = async () => {
    if (pageId && !sourcePage?.sources[0]?.sheet_url) {
      setConnectionOpen(true);
      return;
    }
    await load();
    if (pageId) {
      try {
        await request(`/dispatch-board/pages/${encodeURIComponent(pageId)}/import`, { method: "POST", timeoutMs: 120000 });
        await load();
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : "Could not import the connected Google Sheet";
        setError(message);
      }
    }
  };

  const columnsMenuConfig: FiltersColumnsConfig = useMemo(() => ({
    columns: view === "risky" ? [...RISK_COLUMNS] : [...ORDER_COLUMNS],
    visibleColumns: view === "risky" ? visibleColumnsRisky : visibleColumnsOrders,
    onToggleColumn: view === "risky" ? toggleRiskColumn : toggleOrderColumn,
    onShowAll: view === "risky" ? () => setVisibleColumnsRisky([...RISK_COLUMNS]) : () => setVisibleColumnsOrders([...ORDER_COLUMNS]),
    onReorder: (source, target) => {
      if (view === "risky") {
        const next = [...visibleColumnsRisky];
        const sIdx = next.indexOf(source), tIdx = next.indexOf(target);
        if (sIdx >= 0 && tIdx >= 0) { next.splice(sIdx, 1); next.splice(tIdx, 0, source); setVisibleColumnsRisky(next); }
      } else {
        const next = [...visibleColumnsOrders];
        const sIdx = next.indexOf(source), tIdx = next.indexOf(target);
        if (sIdx >= 0 && tIdx >= 0) { next.splice(sIdx, 1); next.splice(tIdx, 0, source); setVisibleColumnsOrders(next); }
      }
    },
    columnOverrides,
    onUpdateOverride: updateColumnOverride,
    canAddColumn: Boolean(pageId && sourcePage),
    onAddColumn: () => setConnectionOpen(true),
    tabs: [
      { id: "orders", label: "Daily orders", columns: [...ORDER_COLUMNS], visibleColumns: visibleColumnsOrders, onToggleColumn: toggleOrderColumn },
      { id: "risky", label: "RF & risky", columns: [...RISK_COLUMNS], visibleColumns: visibleColumnsRisky, onToggleColumn: toggleRiskColumn },
    ],
    activeTabId: view === "risky" ? "risky" : "orders",
    onTabChange: (tabId) => setView(tabId as View),
  }), [view, visibleColumnsRisky, visibleColumnsOrders, columnOverrides, updateColumnOverride, pageId, sourcePage]);

  return <main className="dispatch-board"><div className="db-app space-y-4">
    <Filters
      className="db-filters"
      title={customization.config.general.display_name || sourcePage?.title || "Order Desk"}
      description="Google Sheet orders, risk records, and notification settings."
      identityIcon={<span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-sky-500/20 bg-sky-500/10 text-sky-400"><Box size={20} /></span>}
      meta={<span className="inline-flex items-center gap-1.5 rounded-full bg-dark-bg3 px-2 py-1 text-[11px] font-medium text-dark-text2">{riskSynced ? <><Clock3 size={11} /><span>Synced {ago(riskSynced)}</span></> : <><Clock3 size={11} /><span>Google Sheet not synced</span></>}</span>}
      period={{
        value: periodDays,
        options: [7, 14, 30, 60, 90],
        label: "Analytics",
        onChange: (days) => {
          setPeriodDays(days);
          setDateFrom("");
          setDateTo("");
        },
      }}
      dateRange={{
        startDate: dateFrom,
        endDate: dateTo,
        onChange: (start, end) => {
          setDateFrom(start);
          setDateTo(end);
          setPeriodDays(null);
        },
      }}
      columnsMenu={columnsMenuConfig}
      onRefresh={handleRefresh}
      refreshing={loading}
      refreshLabel={loading ? "Syncing..." : "Sync now"}
      onCustomize={() => setCustomizeOpen(true)}
      customizing={customization.saving}
      hasActiveFilters={Boolean(query.trim() || store || vendor || dateFrom || dateTo || periodDays !== null)}
      onClearFilters={() => {
        setQuery("");
        setStore("");
        setVendor("");
        setDateFrom("");
        setDateTo("");
        setPeriodDays(null);
        setOnlyPending(false);
      }}
    />
    <ViewTabs value={view} onChange={setView} tabOrder={customization.config.tab_order} />
    <div className="db-content">{error && <div className="db-banner" role="alert">{error}</div>}
      {view === "orders" && <OrdersView {...{ orders: dateFilteredOrders, risks, loading, notified, selectedIds, setSelectedIds, query, setQuery, store, setStore, vendor, setVendor, onlyPending, setOnlyPending, pickupLabels }} tools={{ ...customization.config.tools, ...(customization.config.tools_by_tab.orders || {}) }} onRisk={() => setView("risky")} onOpen={setDrawer} onMail={(section, mailVendor, lineIds = []) => setMail({ section, vendor: mailVendor, lineIds })} onSheetFieldChange={updateSheetField} onUpdatePickupRow={updatePickupRow} onRefreshPickupRows={refreshPickupRows} onAddPicklistRow={addPicklistRow} onDeletePicklistRows={deletePicklistRows} />}
      {view === "risky" && <RiskView cases={filteredRisks} latest={latest} synced={riskSynced} columns={visibleColumnsRisky} columnOverrides={columnOverrides} reviewStatusOptions={reviewStatusOptions} rfReviewStatusOptions={rfReviewStatusOptions} query={query} setQuery={setQuery} store={store} setStore={setStore} stores={stores} onReviewStatusChange={updateRiskReviewStatus} onReviewerNotesChange={updateRiskReviewerNotes} onAddRiskRow={addRiskRow} onDeleteRiskRow={deleteRiskRow} onOpen={setDrawer} />}
      {view === "cs" && <CSView contacts={contacts} orders={dateFilteredOrders} onOpen={setDrawer} onNew={() => setNewContact(true)} onResolve={async c => { const x = await request<CSContact>(`/dispatch-board/contacts/${encodeURIComponent(c.id)}`, { method: "PATCH", body: JSON.stringify({ status: "Resolved" }) }); setContacts(rows => rows.map(row => row.id === x.id ? x : row)); }} />}
      {view === "settings" && <div className="db-settings-shell"><SettingsView {...{ notifications }} onSaved={load} /></div>}
    </div>
  </div>{(drawer !== null || newContact) && <OrderDetailModal initial={drawer || ""} pageId={pageId} {...{ orders, risks, contacts, users }} onClose={closeDetails} onContactsChange={setContacts} onLine={updateLine} />}{mail && <MailModal {...mail} onClose={() => setMail(null)} onSent={() => { setNotified(current => ({ ...current, [`${mail.section}|${mail.vendor}`]: true })); setSelectedIds(new Set()); setMail(null); }} />}{connectionOpen && sourcePage && <OrderConnectionModal initialPage={sourcePage} onClose={() => setConnectionOpen(false)} onSuccess={() => { void (async () => { try { setError(""); await request(`/dispatch-board/pages/${encodeURIComponent(sourcePage.id)}/import`, { method: "POST", timeoutMs: 120000 }); await Promise.all([load(), loadSourcePage()]); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not import the connected Google Sheet"); } })(); }} />}<DashboardCustomizationModal open={customizeOpen} config={customization.config} definition={customizationDefinition} saving={customization.saving} availableTabs={VIEWS.map(tab => ({ key: tab.id, label: tab.label }))} availableColumns={[...ORDER_COLUMNS]} availableColumnsByTab={{ orders: [...ORDER_COLUMNS], risky: [...RISK_COLUMNS], cs: [], settings: [] }} initialVisibleColumns={[...ORDER_COLUMNS]} defaultFilterColumns={["Store", "Flags"]} dataSourceLabel="Google Sheets" onClose={() => setCustomizeOpen(false)} onSave={async config => { await customization.save(config); await loadSourcePage(); setCustomizeOpen(false); }} onReset={customization.reset} /></main>;
}

function ViewTabs({ value, onChange, tabOrder }: { value: View; onChange: (view: View) => void; tabOrder?: string[] }) {
  const select = (view: View) => { onChange(view); document.getElementById(`dispatch-tab-${view}`)?.focus(); };
  const views = useMemo(() => {
    if (!tabOrder?.length) return VIEWS;
    const orderMap = new Map(tabOrder.map((key, idx) => [key, idx]));
    return [...VIEWS].sort((a, b) => {
      const ordA = orderMap.has(a.id) ? orderMap.get(a.id)! : 999;
      const ordB = orderMap.has(b.id) ? orderMap.get(b.id)! : 999;
      return ordA - ordB;
    });
  }, [tabOrder]);
  const inPanel = useWorkspaceSubtabs(views.map(({ id, label }) => ({ key: id, label })), value, key => onChange(key as never));
  if (inPanel) return null;
  return <nav className="db-view-tabs" role="tablist" aria-label="Order Desk sections">{views.map(({ id, label, icon: Icon }, index) => <button key={id} id={`dispatch-tab-${id}`} type="button" role="tab" aria-selected={value === id} aria-controls="dispatch-view" tabIndex={value === id ? 0 : -1} className={value === id ? "active" : ""} onClick={() => onChange(id)} onKeyDown={event => { let next = index; if (event.key === "ArrowRight") next = (index + 1) % views.length; else if (event.key === "ArrowLeft") next = (index + views.length - 1) % views.length; else if (event.key === "Home") next = 0; else if (event.key === "End") next = views.length - 1; else return; event.preventDefault(); select(views[next].id); }}><Icon size={15} /><span>{label}</span></button>)}</nav>;
}

type KpiTone = "accent" | "violet" | "sky" | "danger" | "warning" | "ok";
function KPI({ value, label, active, onClick, tone = "accent" }: { value: number; label: string; active?: boolean; onClick?: () => void; icon?: typeof Box; tone?: KpiTone }) { return <button type="button" className={`db-kpi tone-${tone} ${active ? "active" : ""}`} aria-pressed={active} onClick={onClick}><span className="db-kpi-head"><span>{label}</span></span><b>{value.toLocaleString("en-US")}</b></button>; }
function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "pickup" | "accent" | "danger" | "warning" | "ok" }) { return <span className={`db-pill ${tone}`}>{children}</span>; }
function TableHead({ children, column, label, sortColumn, direction, onSort, override, className = "" }: { children?: ReactNode; column?: string; label?: string; sortColumn?: string; direction?: "asc" | "desc"; onSort?: (column: string) => void; override?: ColumnOverride; className?: string }) {
  const active = column === sortColumn;
  const pillStyle = override?.color
    ? {
        backgroundColor: `${override.color}25`,
        borderColor: `${override.color}60`,
        color: override.color,
      }
    : undefined;

  return <th className={`${PRODUCT_TABLE_HEADER_CELL} ${className}`} aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}>{column && onSort ? <button type="button" className={`${PRODUCT_TABLE_HEADER_PILL} db-sort-head ${active ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-800 dark:text-indigo-200" : ""}`} style={pillStyle} onClick={() => onSort(column)}>{override?.emoji && <span className="inline-flex w-4 h-4 items-center justify-center shrink-0 text-xs leading-none select-none">{override.emoji}</span>}<span>{label || column}</span>{active ? direction === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} /> : <ArrowUpDown size={11} className="opacity-60" />}</button> : <span className={PRODUCT_TABLE_HEADER_PILL} style={pillStyle}>{override?.emoji && <span className="mr-1 inline-flex w-4 h-4 items-center justify-center shrink-0 text-xs leading-none select-none">{override.emoji}</span>}{children || label || column}</span>}</th>;
}

function SelectAllCheckbox({ ids, selectedIds, setSelectedIds }: { ids: string[]; selectedIds: Set<string>; setSelectedIds: (ids: Set<string>) => void }) {
  const selectedCount = ids.filter(id => selectedIds.has(id)).length;
  const allSelected = ids.length > 0 && selectedCount === ids.length;
  return <input
    type="checkbox"
    aria-label="Select all filtered rows"
    checked={allSelected}
    disabled={!ids.length}
    ref={node => { if (node) node.indeterminate = selectedCount > 0 && !allSelected; }}
    onChange={event => setSelectedIds(event.target.checked ? new Set(ids) : new Set())}
  />;
}

function PrintMenu({ route, selectedIds }: { route: Route; selectedIds: Set<string> }) {
  const [open, setOpen] = useState(false), [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null), [error, setError] = useState("");
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node)) setOpen(false); };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => { document.removeEventListener("mousedown", closeOutside); document.removeEventListener("keydown", closeOnEscape); };
  }, [open]);
  useEffect(() => { if (!selectedIds.size) setOpen(false); }, [selectedIds.size]);
  const download = async (format: "xlsx" | "pdf") => {
    setExporting(format); setError("");
    try {
      await downloadApiFile("/dispatch-board/export", `selected-${route}.${format}`, {
        method: "POST",
        body: JSON.stringify({ queue: route === "pickups" ? "pickup" : "picklist", format, line_ids: [...selectedIds] }),
      });
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not download selected rows");
    } finally {
      setExporting(null);
    }
  };
  return <div className="db-print-menu" ref={menuRef}>
    <button type="button" className="db-button" disabled={!selectedIds.size || Boolean(exporting)} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(current => !current)}><Printer size={15} />{exporting ? "Preparing..." : `Print (${selectedIds.size})`}<ChevronDown size={14} /></button>
    {open && <div className="db-print-options" role="menu">
      <button type="button" role="menuitem" disabled={Boolean(exporting)} onClick={() => void download("xlsx")}><FileSpreadsheet size={16} /><span><strong>Download Excel</strong><small>.xlsx workbook</small></span></button>
      <button type="button" role="menuitem" disabled={Boolean(exporting)} onClick={() => void download("pdf")}><FileText size={16} /><span><strong>Download PDF</strong><small>Print-ready document</small></span></button>
    </div>}
    {error && <span className="db-print-error" role="alert">{error}</span>}
  </div>;
}

function OrdersView({ orders, risks, loading, notified, selectedIds, setSelectedIds, tools, query, setQuery, store, setStore, vendor, setVendor, onlyPending, setOnlyPending, pickupLabels, onRisk, onOpen, onMail, onSheetFieldChange, onUpdatePickupRow, onRefreshPickupRows, onAddPicklistRow, onDeletePicklistRows }: { orders: Order[]; risks: RiskCase[]; loading: boolean; notified: Record<string, boolean>; selectedIds: Set<string>; setSelectedIds: (ids: Set<string>) => void; tools: typeof DEFAULT_TOOLS; query: string; setQuery: (q: string) => void; store: string; setStore: (s: string) => void; vendor: string; setVendor: (s: string) => void; onlyPending: boolean; setOnlyPending: (p: boolean) => void; pickupLabels: PickupLabel[]; onRisk: () => void; onOpen: (id: string) => void; onMail: (route: Route, vendor: string, lineIds?: string[]) => void; onSheetFieldChange: (lineId: string, fieldKey: string, value: string) => Promise<void>; onUpdatePickupRow: (values: PickupRowValues) => Promise<void>; onRefreshPickupRows: () => Promise<void>; onAddPicklistRow: (values: PicklistRowValues) => Promise<void>; onDeletePicklistRows: (lineIds: string[]) => Promise<void> }) {
  const [segment, setSegment] = useState<Segment>("pickups"), [warehouseSection, setWarehouseSection] = useState(""), [sortColumn, setSortColumn] = useState(""), [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [itemOrder, setItemOrder] = useState<Order | null>(null);
  const sheetAutosave = useDispatchSheetAutosave(onSheetFieldChange);
  const productsByOrder = useMemo(() => buildDispatchOrderProducts(orders), [orders]);
  const products = (order: Order) => productsByOrder.get(dispatchOrderKey(order.orderNumber, order.store)) || [];
  const productText = (order: Order) => products(order).map(product => `${product.name} ${product.sku} ${product.quantity}`).join(" ");
  const pickup = orders.filter(o => o.queue === "pickup"), own = orders.filter(warehouse);
  const warehouseSections = useMemo(() => {
    const sections = new Map<string, { label: string; order: number; count: number }>();
    orders.filter(warehouse).forEach(order => {
      if (!order.sheetSection) return;
      const current = sections.get(order.sheetSection);
      if (current) current.count += 1;
      else sections.set(order.sheetSection, { label: order.sheetSection, order: order.sheetSectionOrder ?? Number.MAX_SAFE_INTEGER, count: 1 });
    });
    return [...sections.values()].sort((a, b) => a.order - b.order);
  }, [orders]);
  useEffect(() => {
    if (warehouseSection && !warehouseSections.some(section => section.label === warehouseSection)) setWarehouseSection("");
  }, [warehouseSections, warehouseSection]);
  const sheetColumns = useMemo(() => {
    const columns = new Map<string, string>();
    orders.filter(order => segment === "pickups" ? order.queue === "pickup" : warehouse(order) && (!warehouseSection || order.sheetSection === warehouseSection))
      .forEach(order => order.sheetFields.forEach(({ key, label }) => {
        if (!columns.has(key) || !columns.get(key)) columns.set(key, label);
      }));
    const result = [...columns].map(([key, label]) => ({ key, label })).filter(column => column.label.trim().toLowerCase() !== "closeout price (do not touch)");
    let visible = segment === "pickups" ? result.filter(column => !["column_j", "column_l"].includes(column.key)) : result;
    if (segment === "pickups") {
      const leading = ["column_a", "column_f"];
      visible = [...leading.map(key => visible.find(column => column.key === key)).filter((column): column is { key: string; label: string } => Boolean(column)), ...visible.filter(column => !leading.includes(column.key))];
    }
    const storeAndVendor = ["shopify_store", "shopify_vendor"].map(key => visible.find(column => column.key === key)).filter((column): column is { key: string; label: string } => Boolean(column));
    const ordered = visible.filter(column => ![PRODUCTS_COLUMN, "shopify_store", "shopify_vendor"].includes(column.key));
    const orderIndex = ordered.findIndex(column => column.key === "column_c" || column.key === "order_number" || /^order\s*(?:#|number|no)?$/i.test(column.label.trim()));
    ordered.splice(orderIndex >= 0 ? orderIndex + 1 : ordered.length, 0, ...storeAndVendor);
    if (segment === "warehouse" && !warehouseSection) ordered.unshift({ key: CATEGORY_COLUMN, label: "Category" });
    ordered.push({ key: PRODUCTS_COLUMN, label: "Item" });
    return ordered;
  }, [orders, segment, warehouseSection]);
  const value = (order: Order, column: string): string | number => {
    if (column === PRODUCTS_COLUMN) return productText(order);
    if (column === CATEGORY_COLUMN) return order.sheetSection || "Uncategorized";
    const sheetValue = order.sheetFields.find(field => field.key === column)?.value;
    if (sheetValue !== undefined) return sheetValue;
    return "";
  };
  const searchText = (order: Order) => `${order.sheetSection} ${order.sheetFields.map(field => field.value).join(" ")} ${productText(order)}`.toLowerCase();
  const segmentRows = useMemo(() => orders.filter(o => (segment === "pickups" ? o.queue === "pickup" : warehouse(o)) && (segment !== "warehouse" || !warehouseSection || o.sheetSection === warehouseSection)), [orders, segment, warehouseSection]);
  const storeOptions = useMemo(() => [...new Set(segmentRows.map(order => order.store.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [segmentRows]);
  const vendorOptions = useMemo(() => [...new Set(segmentRows.map(order => order.vendor.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [segmentRows]);
  useEffect(() => {
    if (store && !storeOptions.includes(store)) setStore("");
    if (vendor && !vendorOptions.includes(vendor)) setVendor("");
  }, [store, vendor, storeOptions, vendorOptions, setStore, setVendor]);
  const rows = segmentRows.filter(o => (!onlyPending || !notified[`${warehouse(o) ? "picklist" : "pickups"}|${vendorName(o)}`]) && (!store || o.store === store) && (!vendor || o.vendor === vendor) && (!query.trim() || searchText(o).includes(query.trim().toLowerCase()))).sort((a, b) => {
    if (!sortColumn) {
      if (segment === "pickups") {
        return (a.sheetRowNumber ?? Number.MAX_SAFE_INTEGER) - (b.sheetRowNumber ?? Number.MAX_SAFE_INTEGER);
      }
      return (a.sheetRowNumber ?? Number.MAX_SAFE_INTEGER) - (b.sheetRowNumber ?? Number.MAX_SAFE_INTEGER);
    }
    const left = value(a, sortColumn), right = value(b, sortColumn), result = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? result : -result;
  });
  const sortBy = (column: string) => { if (!tools.sorting) return; if (column === sortColumn) setSortDirection(current => current === "asc" ? "desc" : "asc"); else { setSortColumn(column); setSortDirection("asc"); } };
  const pendingGroups = grouped(orders).filter(([vendor, group]) => !notified[`${warehouse(group[0]) ? "picklist" : "pickups"}|${vendor}`]), pending = pendingGroups.length;
  const resetSelection = () => setSelectedIds(new Set());
  const showSegment = (next: Segment) => { setSegment(next); setSortColumn(""); setOnlyPending(false); resetSelection(); };
  const showAllOrders = () => { setQuery(""); setStore(""); setVendor(""); setOnlyPending(false); resetSelection(); };
  const showPending = () => { const first = pendingGroups[0]?.[1][0]; if (first) setSegment(warehouse(first) ? "warehouse" : "pickups"); setQuery(""); setStore(""); setVendor(""); setOnlyPending(true); resetSelection(); };
  const sectionFilter = <>
    <div className="db-table-filters" aria-label="Table filters">
      <div className="relative w-[240px] min-w-0 max-sm:w-full"><Search size={12} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" /><input aria-label="Search Daily orders" placeholder="Search orders, SKU, style, vendor" value={query} onChange={event => { setQuery(event.target.value); setOnlyPending(false); resetSelection(); }} className="input-field h-9 w-full !pl-9 text-xs" /></div>
      <select aria-label="Filter by store" value={store} onChange={event => { setStore(event.target.value); setOnlyPending(false); resetSelection(); }}>
        <option value="">All stores</option>
        {storeOptions.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
      <select aria-label="Filter by vendor" value={vendor} onChange={event => { setVendor(event.target.value); setOnlyPending(false); resetSelection(); }}>
        <option value="">All vendors</option>
        {vendorOptions.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
    </div>
  </>;
  const tableTabs = segment === "warehouse" && warehouseSections.length > 0 ? <div className="db-sheet-tabs" role="tablist" aria-label="Pick List section"><button type="button" role="tab" aria-selected={!warehouseSection} className={!warehouseSection ? "active" : ""} onClick={() => { setWarehouseSection(""); setSortColumn(""); resetSelection(); }}>ALL ({own.length})</button>{warehouseSections.map(section => <button key={section.label} type="button" role="tab" aria-selected={warehouseSection === section.label} className={warehouseSection === section.label ? "active" : ""} onClick={() => { setWarehouseSection(section.label); setSortColumn(""); resetSelection(); }}>{section.label} ({section.count})</button>)}</div> : null;
  return <><div id="dispatch-view" role="tabpanel" aria-labelledby="dispatch-tab-orders"><div className="db-kpis"><KPI value={orders.length} label="Order lines" icon={Box} tone="accent" onClick={showAllOrders} /><KPI active={segment === "pickups" && !onlyPending} value={pickup.length} label="Pick ups" icon={ClipboardCheck} tone="violet" onClick={() => showSegment("pickups")} /><KPI active={segment === "warehouse" && !onlyPending} value={own.length} label="Pick List" icon={Check} tone="sky" onClick={() => showSegment("warehouse")} /><KPI value={risks.length} label="RF or risky" icon={ShieldAlert} tone="danger" onClick={onRisk} /><KPI active={onlyPending} value={pending} label="Not yet notified" icon={Bell} tone="warning" onClick={showPending} /></div><div className="db-tools"><div className="db-segments">{(["pickups", "warehouse"] as Segment[]).map(x => <button key={x} className={segment === x && !onlyPending ? "active" : ""} onClick={() => showSegment(x)}>{x === "pickups" ? "Pick ups" : "Pick List"}</button>)}</div></div>{tools.table && <LabeledOrderSection rows={rows} route={segment === "pickups" ? "pickups" : "picklist"} picklistSection={warehouseSection} picklistSections={warehouseSections.map(section => section.label)} onViewItems={setItemOrder} {...{ sheetColumns, sortColumn, sortDirection, sortBy, selectedIds, setSelectedIds, onOpen, onMail, sectionFilter, tableTabs, sheetAutosave, productsByOrder, pickupLabels, onUpdatePickupRow, onRefreshPickupRows, onAddPicklistRow, onDeletePicklistRows }} paginate={tools.pagination} />}{!loading && !orders.length && <div className="db-panel db-empty">No Google Sheet rows have been imported yet.</div>}</div>{itemOrder && <ItemListModal order={itemOrder} items={products(itemOrder)} onClose={() => setItemOrder(null)} />}</>;
}

type LabeledOrderSectionProps = { rows: Order[]; route: Route; sheetColumns: Array<{ key: string; label: string }>; sortColumn: string; sortDirection: "asc" | "desc"; sortBy: (column: string) => void; paginate: boolean; selectedIds: Set<string>; setSelectedIds: (ids: Set<string>) => void; onOpen: (id: string) => void; onViewItems: (order: Order) => void; onMail: (route: Route, vendor: string, lineIds?: string[]) => void; sectionFilter?: ReactNode; tableTabs?: ReactNode; sheetAutosave: DispatchSheetAutosave; productsByOrder: Map<string, DispatchOrderProduct[]>; pickupLabels: PickupLabel[]; onUpdatePickupRow: (values: PickupRowValues) => Promise<void>; onRefreshPickupRows: () => Promise<void>; picklistSection: string; picklistSections: string[]; onAddPicklistRow: (values: PicklistRowValues) => Promise<void>; onDeletePicklistRows: (lineIds: string[]) => Promise<void> };

function LabeledOrderSection({ rows, route, sheetColumns, sortColumn, sortDirection, sortBy, paginate, selectedIds, setSelectedIds, onOpen, onViewItems, onMail, sectionFilter, tableTabs, sheetAutosave, productsByOrder, pickupLabels, onUpdatePickupRow, onRefreshPickupRows, picklistSection, picklistSections, onAddPicklistRow, onDeletePicklistRows }: LabeledOrderSectionProps) {
  const [page, setPage] = useState(1), [pickupTab, setPickupTab] = useState<"all" | "next-day">("all"), [refreshingNextDay, setRefreshingNextDay] = useState(false), [nextDayError, setNextDayError] = useState(""), [addingPicklist, setAddingPicklist] = useState(false), [removingPicklist, setRemovingPicklist] = useState(false), [removeError, setRemoveError] = useState("");
  useEffect(() => { setAddingPicklist(false); }, [route]);
  const nextDayLoadRef = useRef<HTMLTableRowElement | null>(null), nextDayRefreshRef = useRef(false);
  const pageSize = paginate ? PAGE_SIZE : Math.max(1, rows.length), pages = Math.max(1, Math.ceil(rows.length / pageSize)), activePage = Math.min(page, pages), visibleRows = route === "pickups" ? rows : rows.slice((activePage - 1) * pageSize, activePage * pageSize);
  const groupProps = { sheetColumns, selectedIds, setSelectedIds, onOpen, onViewItems, sheetAutosave, productsByOrder };
  const ordersBySheetRow = new Map(rows.filter(order => order.sheetRowNumber).map(order => [order.sheetRowNumber!, order]));
  const nextDayLabel = pickupLabels.slice().reverse().find(label => label.name.trim().toLowerCase() === "next day");
  const nextDayIds = new Set((nextDayLabel?.rows || []).map(slot => ordersBySheetRow.get(slot.row)?.id).filter((id): id is string => Boolean(id)));
  const selectableIds = (route === "pickups" && pickupTab === "next-day" ? rows.filter(row => nextDayIds.has(row.id)) : rows).map(row => row.id);
  const emptyNextDaySlots = nextDayLabel?.rows.filter(row => !row.complete).length || 0;
  const refreshNextDaySlots = useCallback(async () => {
    if (nextDayRefreshRef.current || emptyNextDaySlots >= 10) return;
    nextDayRefreshRef.current = true; setRefreshingNextDay(true); setNextDayError("");
    try { await onRefreshPickupRows(); }
    catch (reason) { setNextDayError(reason instanceof Error ? reason.message : "Could not load more Next Day rows"); }
    finally { nextDayRefreshRef.current = false; setRefreshingNextDay(false); }
  }, [emptyNextDaySlots, onRefreshPickupRows]);
  const openNextDay = async () => {
    setSelectedIds(new Set());
    setPickupTab("next-day");
    await refreshNextDaySlots();
  };
  useEffect(() => {
    const target = nextDayLoadRef.current;
    if (pickupTab !== "next-day" || emptyNextDaySlots >= 10 || !target) return;
    const observer = new IntersectionObserver(entries => {
      if (entries[0]?.isIntersecting) void refreshNextDaySlots();
    }, { rootMargin: "160px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [emptyNextDaySlots, pickupTab, refreshNextDaySlots]);
  if (!sheetColumns.length) return <section className="db-panel db-empty">Sync the Google Sheet to load its current columns and rows.</section>;
  const labelRows = (label: PickupLabel, includeEmpty: boolean) => (label.rows || []).map(slot => {
    const order = ordersBySheetRow.get(slot.row);
    if (slot.complete) return order ? <OrderGroup key={slot.row} vendor="" items={[order]} {...groupProps} /> : null;
    return includeEmpty ? <PickupSlotEditorRow key={slot.row} label={label} slot={slot} sheetColumns={sheetColumns} onSave={onUpdatePickupRow} /> : null;
  });
  const allPickupRows = <><OrderGroup vendor="" items={rows.filter(order => order.sheetSectionOrder === null)} {...groupProps} />{pickupLabels.map(label => <Fragment key={label.row}><tr className="db-next-day-divider"><td colSpan={sheetColumns.length + 1}>{label.name}</td></tr>{labelRows(label, false)}</Fragment>)}</>;
  const pickupBody = pickupTab === "next-day" ? nextDayLabel ? <>{labelRows(nextDayLabel, true)}{emptyNextDaySlots < 10 && <tr ref={nextDayLoadRef} className="db-next-day-loader"><td colSpan={sheetColumns.length + 1}>{refreshingNextDay ? "Loading more rows..." : "Scroll to load more rows"}</td></tr>}</> : <tr><td colSpan={sheetColumns.length + 1} className="db-empty">NEXT DAY was not found in the Google Sheet.</td></tr> : allPickupRows;
  const picklistEditor = addingPicklist ? <PicklistAddRow section={picklistSection} sections={picklistSections} sheetColumns={sheetColumns} onCancel={() => setAddingPicklist(false)} onSave={async values => { await onAddPicklistRow(values); setAddingPicklist(false); }} /> : null;
  const removeSelected = async () => {
    if (!selectedIds.size) return;
    if (!window.confirm(`Remove ${selectedIds.size} Pick List row${selectedIds.size === 1 ? "" : "s"} from the dashboard and Google Sheet?`)) return;
    setRemovingPicklist(true); setRemoveError("");
    try { await onDeletePicklistRows([...selectedIds]); }
    catch (reason) { setRemoveError(reason instanceof Error ? reason.message : "Could not remove the selected rows"); }
    finally { setRemovingPicklist(false); }
  };
  return <section className="db-panel db-product-panel">
    <div className="db-selection-actions">{sectionFilter}<div className="db-selection-buttons">{route === "picklist" && <button type="button" className="db-button" disabled={!picklistSections.length} onClick={() => setAddingPicklist(current => !current)}><Plus size={15} />{addingPicklist ? "Close" : "Add row"}</button>}<PrintMenu route={route} selectedIds={selectedIds} />{route === "picklist" && <button type="button" className="db-button danger" disabled={!selectedIds.size || removingPicklist} onClick={() => void removeSelected()}><Trash2 size={15} />{removingPicklist ? "Removing..." : selectedIds.size ? `Remove (${selectedIds.size})` : "Remove"}</button>}<button type="button" className="db-button primary" disabled={selectedIds.size === 0} onClick={() => onMail(route, "", [...selectedIds])}><Bell size={15} />Notify{selectedIds.size ? ` (${selectedIds.size})` : ""}</button></div></div>
    {removeError && <div className="db-banner" role="alert">{removeError}</div>}
    {route === "pickups" && <div className="db-pickup-label-tabs" role="tablist" aria-label="Pick ups view"><button type="button" role="tab" aria-selected={pickupTab === "all"} className={pickupTab === "all" ? "active" : ""} onClick={() => { setPickupTab("all"); setSelectedIds(new Set()); }}>All</button><button type="button" role="tab" aria-selected={pickupTab === "next-day"} aria-busy={refreshingNextDay} className={pickupTab === "next-day" ? "active" : ""} disabled={refreshingNextDay} onClick={() => void openNextDay()}>Next Day</button>{nextDayError && <span className="db-next-day-error" role="alert">{nextDayError}</span>}</div>}
    {tableTabs && <div className="db-table-section-tabs">{tableTabs}</div>}
    {rows.length || route === "pickups" || addingPicklist ? <><div className="db-table-wrap"><ColorableTable id="DispatchBoardPage-1"><table className="db-product-table db-order-table"><thead><tr><th className={`${PRODUCT_TABLE_HEADER_CELL} db-select-col`}><SelectAllCheckbox ids={selectableIds} selectedIds={selectedIds} setSelectedIds={setSelectedIds} /></th>{sheetColumns.map(column => <TableHead key={column.key} className={column.key === "column_a" ? "db-sticky-sku" : ""} column={column.key} label={column.label} sortColumn={sortColumn} direction={sortDirection} onSort={sortBy} />)}</tr></thead><tbody>{picklistEditor}{route === "pickups" ? (pickupTab === "all" && !rows.length ? null : pickupBody) : <OrderGroup vendor="" items={visibleRows} {...groupProps} />}</tbody></table></ColorableTable>{!rows.length && !addingPicklist && (route !== "pickups" || pickupTab === "all") && <div role="status" className="db-empty sticky left-0 w-full">No results found</div>}</div>{paginate && route !== "pickups" && <ProductTablePagination page={activePage} totalPages={pages} pageSize={PAGE_SIZE} totalCount={rows.length} noun="order lines" onPageChange={setPage} />}</> : <div role="status" className="db-empty">No results found</div>}
  </section>;
}

function PickupSlotEditorRow({ label, slot, sheetColumns, onSave }: { label: PickupLabel; slot: PickupSlot; sheetColumns: Array<{ key: string; label: string }>; onSave: (values: PickupRowValues) => Promise<void> }) {
  const initial: PickupRowValues = { label: label.name, label_row: label.row, row_number: slot.row, sku: slot.sku, channel: slot.channel || "SHOPIFY", order_number: slot.order_number, status: slot.status, notes: slot.notes, style: slot.style };
  const [values, setValues] = useState(initial), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const formId = useId(), colSpan = sheetColumns.length + 1;
  const keys: Partial<Record<string, keyof PickupRowValues>> = { column_a: "sku", column_f: "style", column_b: "channel", column_c: "order_number", column_d: "status", column_e: "notes" };
  const field = (key: keyof PickupRowValues, fieldLabel: string) => <input form={formId} aria-label={`${fieldLabel} row ${slot.row}`} placeholder={fieldLabel} value={values[key]} required={["sku", "channel", "order_number"].includes(key)} disabled={saving} maxLength={key === "notes" ? 2000 : 300} onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))} />;
  const save = async (event: FormEvent) => { event.preventDefault(); setSaving(true); setError(""); try { await onSave(values); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save the pickup row"); } finally { setSaving(false); } };
  return <><tr className="db-add-pickup-row"><td className="center db-select-col"><input type="checkbox" disabled aria-label={`Pick up row ${slot.row}`} /></td>{sheetColumns.map(column => column.key === PRODUCTS_COLUMN ? <td key={column.key}><form id={formId} onSubmit={save} className="db-add-pickup-actions"><button type="submit" className="db-button primary small" disabled={saving}>{saving ? "Saving..." : "Save row"}</button></form></td> : <td key={column.key} className={column.key === "column_a" ? "db-sticky-sku" : ""}>{keys[column.key] ? field(keys[column.key]!, column.label) : <SheetCell label={column.label} value="" />}</td>)}</tr>{error && <tr className="db-add-pickup-error"><td colSpan={colSpan}><div className="db-banner" role="alert">{error}</div></td></tr>}</>;
}

const PICKLIST_FIELDS: Record<string, keyof PicklistRowValues> = { sku: "sku", rack: "rack", channel: "channel", order_number: "order_number", notes: "notes" };

function PicklistAddRow({ section, sections, sheetColumns, onSave, onCancel }: { section: string; sections: string[]; sheetColumns: Array<{ key: string; label: string }>; onSave: (values: PicklistRowValues) => Promise<void>; onCancel: () => void }) {
  const [values, setValues] = useState<PicklistRowValues>({ section: section || sections[0] || "", sku: "", rack: "", channel: "SHOPIFY", order_number: "", notes: "" }), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const formId = useId(), colSpan = sheetColumns.length + 1;
  useEffect(() => { if (section) setValues(current => ({ ...current, section })); }, [section]);
  const field = (key: keyof PicklistRowValues, fieldLabel: string) => key === "section" ? <select form={formId} aria-label="Pick List category" value={values.section} required disabled={saving || Boolean(section)} onChange={event => setValues(current => ({ ...current, section: event.target.value }))}>{sections.map(option => <option key={option} value={option}>{option}</option>)}</select> : <input form={formId} aria-label={fieldLabel} placeholder={fieldLabel} value={values[key]} required={["sku", "channel", "order_number"].includes(key)} disabled={saving} maxLength={key === "notes" ? 2000 : key === "order_number" ? 120 : 300} onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))} />;
  const save = async (event: FormEvent) => { event.preventDefault(); setSaving(true); setError(""); try { await onSave(values); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not add the Pick List row"); } finally { setSaving(false); } };
  return <><tr className="db-add-pickup-row"><td className="center db-select-col" /><td colSpan={sheetColumns.length}><form id={formId} onSubmit={save} className="db-add-sheet-toolbar"><span>New Pick List row</span><button type="button" className="db-button small" disabled={saving} onClick={onCancel}>Cancel</button><button type="submit" className="db-button primary small" disabled={saving || !values.section}>{saving ? "Saving..." : "Save to sheet"}</button></form></td></tr><tr className="db-add-pickup-row"><td className="center db-select-col" />{sheetColumns.map(column => {
    const key = column.key === CATEGORY_COLUMN ? "section" : PICKLIST_FIELDS[column.key];
    return <td key={column.key} className={column.key === "column_a" ? "db-sticky-sku" : ""}>{key ? field(key, column.label) : null}</td>;
  })}</tr>{error && <tr className="db-add-pickup-error"><td colSpan={colSpan}><div className="db-banner" role="alert">{error}</div></td></tr>}</>;
}

function OrderGroup({ items, sheetColumns, selectedIds, setSelectedIds, onOpen, onViewItems, sheetAutosave, productsByOrder }: { vendor: string; items: Order[]; sheetColumns: Array<{ key: string; label: string }>; selectedIds: Set<string>; setSelectedIds: (ids: Set<string>) => void; onOpen: (id: string) => void; onViewItems: (order: Order) => void; sheetAutosave: DispatchSheetAutosave; productsByOrder: Map<string, DispatchOrderProduct[]> }) {
  return <>{items.map(order => <tr key={order.id} tabIndex={0} onClick={() => onOpen(order.orderNumber)} onKeyDown={event => event.key === "Enter" && onOpen(order.orderNumber)}><td className="center db-select-col"><input type="checkbox" aria-label={`Select order ${order.orderNumber}`} checked={selectedIds.has(order.id)} onClick={event => event.stopPropagation()} onChange={event => { const next = new Set(selectedIds); event.target.checked ? next.add(order.id) : next.delete(order.id); setSelectedIds(next); }} /></td>{sheetColumns.map(column => {
    if (column.key === PRODUCTS_COLUMN) return <td key={column.key}><OrderProductsCell products={productsByOrder.get(dispatchOrderKey(order.orderNumber, order.store)) || []} onOpen={() => onViewItems(order)} /></td>;
    if (column.key === CATEGORY_COLUMN) return <td key={column.key}><SheetCell label={column.label} value={order.sheetSection || "Uncategorized"} /></td>;
    const field = order.sheetFields.find(item => item.key === column.key);
    const editable = Boolean(field) && (order.queue === "pickup" && ["column_d", "column_e"].includes(column.key) || order.queue === "picklist" && column.key === "notes");
    return <td key={column.key} className={column.key === "column_a" ? "db-sticky-sku" : ""}>{editable ? <EditableSheetCell order={order} field={field!} autosave={sheetAutosave} /> : <SheetCell label={column.label} value={field?.value || ""} />}</td>;
  })}</tr>)}</>;
}

const RISK_ADD_FIELDS: Partial<Record<RiskColumn, keyof Omit<RiskRowValues, "source">>> = {
  "Order #": "order_number", "Review Status": "review_status", "Reviewer Notes": "reviewer_notes", Customer: "customer",
  "Date Flagged": "date_flagged", "Risk Level": "risk_level", "Order Value": "order_value", "Why It Was Flagged": "reason",
  "Warning Signs": "warning_signs", "What We Should Review": "review_action",
};
const RF_ADD_FIELDS = new Set<keyof Omit<RiskRowValues, "source">>(["order_number", "date_flagged", "review_status", "reviewer_notes"]);
const localToday = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; };

function RiskAddRow({ columns, reviewStatusOptions, rfReviewStatusOptions, onSave, onCancel }: { columns: string[]; reviewStatusOptions: string[]; rfReviewStatusOptions: string[]; onSave: (values: RiskRowValues) => Promise<void>; onCancel: () => void }) {
  const blank = { order_number: "", date_flagged: localToday(), customer: "", risk_level: "", order_value: "", reason: "", warning_signs: "", review_action: "", review_status: "", reviewer_notes: "" };
  const [source, setSource] = useState<RiskRowSource>("riskey"), [values, setValues] = useState(blank), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const formId = useId(), options = source === "riskey" ? reviewStatusOptions : rfReviewStatusOptions;
  const allowed = (key: keyof Omit<RiskRowValues, "source">) => source === "riskey" || RF_ADD_FIELDS.has(key);
  const save = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true); setError("");
    const payload: RiskRowValues = { source, ...values };
    if (source === "rf_hold") { payload.customer = ""; payload.risk_level = ""; payload.order_value = ""; payload.reason = ""; payload.warning_signs = ""; payload.review_action = ""; }
    try { await onSave(payload); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not add the risk row"); } finally { setSaving(false); }
  };
  const input = (column: RiskColumn) => {
    const key = RISK_ADD_FIELDS[column];
    if (!key) return null;
    if (!allowed(key)) return <span className="db-muted">RISKEY only</span>;
    if (key === "review_status" && options.length) return <select form={formId} aria-label={column} value={values.review_status} disabled={saving} onChange={event => setValues(current => ({ ...current, review_status: event.target.value }))}><option value="">Select status</option>{options.map(option => <option key={option} value={option}>{option}</option>)}</select>;
    return <input form={formId} type={key === "date_flagged" ? "date" : "text"} aria-label={column} placeholder={column} value={values[key]} required={key === "order_number"} disabled={saving} maxLength={key === "order_number" || key === "risk_level" || key === "order_value" || key === "review_status" ? 120 : key === "customer" ? 300 : key === "date_flagged" ? 80 : 2000} onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))} />;
  };
  return <><tr className="db-add-pickup-row"><td colSpan={columns.length + 1}><form id={formId} onSubmit={save} className="db-add-sheet-toolbar"><label>Save to<select aria-label="Risk sheet" value={source} disabled={saving} onChange={event => { const next = event.target.value as RiskRowSource; const nextOptions = next === "riskey" ? reviewStatusOptions : rfReviewStatusOptions; setSource(next); setValues(current => nextOptions.length && current.review_status && !nextOptions.includes(current.review_status) ? { ...current, review_status: "" } : current); }}><option value="riskey">RISKEY</option><option value="rf_hold">RF Hold Orders</option></select></label>{!columns.includes("Order #") && <input form={formId} aria-label="Order #" placeholder="Order #" value={values.order_number} required disabled={saving} maxLength={120} onChange={event => setValues(current => ({ ...current, order_number: event.target.value }))} />}<button type="button" className="db-button small" disabled={saving} onClick={onCancel}>Cancel</button><button type="submit" className="db-button primary small" disabled={saving}>{saving ? "Saving..." : "Save to sheet"}</button></form></td></tr><tr className="db-add-pickup-row">{columns.map(column => <td key={column}>{input(column as RiskColumn)}</td>)}<td className="db-row-actions" /></tr>{error && <tr className="db-add-pickup-error"><td colSpan={columns.length + 1}><div className="db-banner" role="alert">{error}</div></td></tr>}</>;
}

function RiskView({ cases, latest, loading = false, synced, columns, columnOverrides, reviewStatusOptions, rfReviewStatusOptions, query, setQuery, store, setStore, stores, onSync = () => {}, onReviewStatusChange, onReviewerNotesChange, onAddRiskRow, onDeleteRiskRow, onOpen }: { cases: RiskCase[]; latest: Map<string, CSContact>; loading?: boolean; synced: string; columns: string[]; columnOverrides?: Record<string, ColumnOverride>; reviewStatusOptions: string[]; rfReviewStatusOptions: string[]; query: string; setQuery: (value: string) => void; store: string; setStore: (value: string) => void; stores: string[]; onSync?: () => void; onReviewStatusChange: (risk: RiskCase, status: string) => Promise<void>; onReviewerNotesChange: (risk: RiskCase, value: string) => Promise<void>; onAddRiskRow: (values: RiskRowValues) => Promise<void>; onDeleteRiskRow: (orderNumber: string) => Promise<void>; onOpen: (id: string) => void }) {
  const [filter, setFilter] = useState("all"), [statusTab, setStatusTab] = useState<"active" | "resolved">("active"), [page, setPage] = useState(1), [sortColumn, setSortColumn] = useState<RiskColumn | "">(""), [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc"), [savingOrder, setSavingOrder] = useState(""), [statusError, setStatusError] = useState(""), [addingRisk, setAddingRisk] = useState(false);
  const reviewerNotesAutosave = useDispatchSheetAutosave((orderNumber, _fieldKey, value) => {
    const risk = cases.find(item => item.order_number === orderNumber);
    return risk ? onReviewerNotesChange(risk, value) : Promise.reject(new Error("Risk row is no longer available"));
  });
  const kpiRows = cases.filter(r => filter === "all" || filter === "returns" && hasReturns(r) || filter === "rf" && hasRF(r) || filter === "nocs" && !latest.has(r.order_number) || filter === "open" && latest.has(r.order_number) && latest.get(r.order_number)?.status !== "Resolved");
  const isResolved = (risk: RiskCase) => riskColumnValue(risk, "Review Status").trim().toLowerCase() === "resolved";
  const resolvedCount = kpiRows.filter(isResolved).length, activeCount = kpiRows.length - resolvedCount;
  const rows = kpiRows.filter(risk => statusTab === "resolved" ? isResolved(risk) : !isResolved(risk)).sort((left, right) => {
    if (!sortColumn) return 0;
    const result = riskColumnValue(left, sortColumn).localeCompare(riskColumnValue(right, sortColumn), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? result : -result;
  }), pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE)), activePage = Math.min(page, pages), visibleRows = rows.slice((activePage - 1) * PAGE_SIZE, activePage * PAGE_SIZE);
  const choose = (value: string) => { setFilter(value); setPage(1); };
  const chooseStatusTab = (value: "active" | "resolved") => { setStatusTab(value); setPage(1); };
  const visibleColumns = columns.filter(column => RISK_COLUMNS.includes(column as RiskColumn)) as RiskColumn[];
  const sortBy = (column: string) => { const next = column as RiskColumn; if (next === sortColumn) setSortDirection(current => current === "asc" ? "desc" : "asc"); else { setSortColumn(next); setSortDirection("asc"); } };
  const removeRisk = (risk: RiskCase) => {
    if (!window.confirm(`Remove order ${risk.order_number} from the dashboard and Google Sheet?`)) return;
    setStatusError(""); setSavingOrder(risk.order_number);
    void onDeleteRiskRow(risk.order_number).catch(reason => setStatusError(reason instanceof Error ? reason.message : "Could not remove the risk row")).finally(() => setSavingOrder(""));
  };

  return <div id="dispatch-view" role="tabpanel" aria-labelledby="dispatch-tab-risky"><div className="db-view-actions"><span className="db-muted">{synced ? `Sheet synced ${new Date(synced).toLocaleString()}` : "Sheet not synced"}</span><button className="db-button" disabled={loading} onClick={onSync}><RefreshCw size={16} />Sync sheet</button></div>{statusError && <div className="db-banner" role="alert">{statusError}</div>}<div className="db-kpis"><KPI active={filter === "all"} value={cases.length} label="Flagged orders" icon={ShieldAlert} tone="danger" onClick={() => choose("all")} /><KPI active={filter === "returns"} value={cases.filter(hasReturns).length} label="Return history" icon={RefreshCw} tone="violet" onClick={() => choose("returns")} /><KPI active={filter === "rf"} value={cases.filter(hasRF).length} label="Restocking fee" icon={Box} tone="warning" onClick={() => choose("rf")} /><KPI active={filter === "nocs"} value={cases.filter(r => !latest.has(r.order_number)).length} label="No CS contact yet" icon={MessageSquare} tone="sky" onClick={() => choose("nocs")} /><KPI active={filter === "open"} value={cases.filter(r => latest.has(r.order_number) && latest.get(r.order_number)?.status !== "Resolved").length} label="CS not resolved" icon={Clock3} tone="accent" onClick={() => choose("open")} /></div><section className="db-panel db-product-panel"><div className="db-selection-actions"><div className="db-table-filters" aria-label="Table filters"><div className="relative w-[240px] min-w-0 max-sm:w-full"><Search size={12} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" /><input aria-label="Search RF and risky orders" placeholder="Search risk records" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} className="input-field h-9 w-full !pl-9 text-xs" /></div><select aria-label="Filter by store" value={store} onChange={event => { setStore(event.target.value); setPage(1); }}><option value="">All stores</option>{stores.map(option => <option key={option} value={option}>{option}</option>)}</select></div><div className="db-sheet-tabs" role="tablist" aria-label="Risk review status"><button type="button" role="tab" aria-selected={statusTab === "active"} className={statusTab === "active" ? "active" : ""} onClick={() => chooseStatusTab("active")}>Active ({activeCount})</button><button type="button" role="tab" aria-selected={statusTab === "resolved"} className={statusTab === "resolved" ? "active" : ""} onClick={() => chooseStatusTab("resolved")}>Resolved ({resolvedCount})</button></div><div className="db-selection-buttons"><button type="button" className="db-button" onClick={() => setAddingRisk(current => !current)}><Plus size={15} />{addingRisk ? "Close" : "Add row"}</button></div></div><div className="db-table-wrap"><ColorableTable id="DispatchBoardPage-2"><table className="db-product-table db-risk-table"><thead><tr>{visibleColumns.map(column => <TableHead key={column} column={column} override={columnOverrides?.[column]} sortColumn={sortColumn} direction={sortDirection} onSort={sortBy} />)}<th className="db-row-actions" aria-label="Remove row" /></tr></thead><tbody>{addingRisk && <RiskAddRow columns={visibleColumns} reviewStatusOptions={reviewStatusOptions} rfReviewStatusOptions={rfReviewStatusOptions} onCancel={() => setAddingRisk(false)} onSave={async values => { await onAddRiskRow(values); setAddingRisk(false); }} />}{visibleRows.map(risk => <tr key={risk.order_number} tabIndex={0} onClick={() => onOpen(risk.order_number)} onKeyDown={event => event.key === "Enter" && onOpen(risk.order_number)}>{visibleColumns.map(column => {
    const value = riskColumnValue(risk, column);
    if (column === "Order #") return <td key={column}>{value ? <SheetCell label={column} value={value} /> : "—"}</td>;
    if (column === "Review Status") {
      const sourceOptions = risk.sources.includes("RISKEY") ? reviewStatusOptions : [...rfReviewStatusOptions, ...cases.map(item => item.rf_status).filter(Boolean)];
      const options = [...new Set([value, ...sourceOptions].filter(Boolean))];
      return <td key={column} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}><select className={`db-risk-status-select tone-${statusTone(value.toLowerCase()) || "neutral"}`} aria-label={`Review status for order ${risk.order_number}`} value={value} disabled={savingOrder === risk.order_number || !sourceOptions.length} onChange={event => { const next = event.target.value; setStatusError(""); setSavingOrder(risk.order_number); void onReviewStatusChange(risk, next).catch(reason => setStatusError(reason instanceof Error ? reason.message : "Could not update Review Status")).finally(() => setSavingOrder("")); }}>{!value && <option value="">Select status</option>}{options.map(option => <option key={option} value={option}>{option}</option>)}</select></td>;
    }
    if (column === "Reviewer Notes") return <td key={column}><EditableRiskNotesCell risk={risk} autosave={reviewerNotesAutosave} /></td>;
    return <td key={column}>{value ? <SheetCell label={column} value={value} /> : "—"}</td>;
  })}<td className="db-row-actions" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}><button type="button" className="db-row-remove" aria-label={`Remove order ${risk.order_number}`} disabled={savingOrder === risk.order_number} onClick={() => removeRisk(risk)}><Trash2 size={15} /></button></td></tr>)}</tbody></table></ColorableTable></div>{!rows.length && <div className="db-empty">Nothing matches this filter.</div>}<ProductTablePagination page={activePage} totalPages={pages} pageSize={PAGE_SIZE} totalCount={rows.length} noun="risk records" onPageChange={setPage} /></section></div>;
}

function CSView({ contacts, orders, onOpen, onNew, onResolve }: { contacts: CSContact[]; orders: Order[]; onOpen: (id: string) => void; onNew: () => void; onResolve: (c: CSContact) => void }) {
  const latest = contacts.filter((contact, index) => contacts.findIndex(item => item.order_number === contact.order_number) === index), customer = (id: string) => orders.find(o => o.orderNumber === id)?.customer || "Unknown customer";
  return <div id="dispatch-view" role="tabpanel" aria-labelledby="dispatch-tab-cs"><div className="db-view-actions"><button className="db-button primary" onClick={onNew}><Plus size={16} />Log CS contact</button></div><div className="db-cs-board">{(["Not resolved", "Pending", "Resolved"] as ContactStatus[]).map(status => { const rows = latest.filter(c => c.status === status); return <section className="db-cs-column" key={status}><h2><i className={`db-dot ${status === "Resolved" ? "ok" : status === "Pending" ? "warning" : "danger"}`} />{status} <span>{rows.length}</span></h2>{rows.map(contact => <article className="db-contact-card" key={contact.id} onClick={() => onOpen(contact.order_number)}><div><code>{contact.order_number}</code><span>{customer(contact.order_number)}</span></div><p>{contact.customer_message}</p><footer><span>{contact.method} · {contact.cs_person}</span><span>{ago(contact.created_at)}</span></footer>{status !== "Resolved" && <button className="db-button small" onClick={event => { event.stopPropagation(); onResolve(contact); }}>Mark resolved</button>}</article>)}{!rows.length && <div className="db-empty compact">Nothing here.</div>}</section>; })}</div></div>;
}

function SettingsView({ notifications, onSaved }: { notifications: NotificationSettings; onSaved: () => Promise<void> }) {
  const [status, setStatus] = useState(""), [pickupEmail, setPickupEmail] = useState(""), [picklistEmail, setPicklistEmail] = useState("");
  useEffect(() => { setPickupEmail(notifications.pickup_responsible_email); setPicklistEmail(notifications.picklist_responsible_email); }, [notifications]);
  const saveRecipients = async () => { try { await request("/dispatch-board/settings/notifications", { method: "PUT", body: JSON.stringify({ pickup_responsible_email: pickupEmail, picklist_responsible_email: picklistEmail }) }); setStatus("Notification recipients saved"); await onSaved(); } catch (e) { setStatus(e instanceof Error ? e.message : "Could not save recipients"); } };
  return <div id="dispatch-view" role="tabpanel" aria-labelledby="dispatch-tab-settings"><section className="db-panel"><header className="db-panel-head"><h2>Who gets notified</h2><span>Separate multiple email addresses with commas.</span></header><div className="db-form"><div className="db-form-grid"><label>Pick ups responsible person<input type="text" inputMode="email" value={pickupEmail} onChange={e => setPickupEmail(e.target.value)} placeholder="name@example.com, another@example.com" /></label><label>Warehouse responsible person<input type="text" inputMode="email" value={picklistEmail} onChange={e => setPicklistEmail(e.target.value)} placeholder="name@example.com, another@example.com" /></label></div><button className="db-button primary" disabled={!pickupEmail.trim() || !picklistEmail.trim()} onClick={() => void saveRecipients()}>Save recipients</button>{status && <p className="db-muted">{status}</p>}</div></section></div>;
}

function SheetFieldDetails({ title, fields, order }: { title: string; fields: SheetField[]; order?: string[] }) {
  if (!fields.length) return null;
  const displayed = order ? order.map(key => fields.find(field => field.key === key)).filter((field): field is SheetField => Boolean(field)) : fields;
  return <section className="db-sheet-details"><h4>{title}</h4><dl>{displayed.map(field => <Fragment key={field.key}><dt>{field.label}</dt><dd>{field.value || "—"}</dd></Fragment>)}</dl></section>;
}

function OrderDetailModal({ initial, pageId, orders, risks, contacts, users, onClose, onContactsChange, onLine }: { initial: string; pageId?: string; orders: Order[]; risks: RiskCase[]; contacts: CSContact[]; users: DashboardUser[]; onClose: () => void; onContactsChange: (contacts: CSContact[]) => void; onLine: (id: string, x: Partial<{ work_status: WorkStatus; confirmation_number: string; notes: string }>) => Promise<void> }) {
  const choices = [...new Set([...orders.map(o => o.orderNumber), ...risks.map(r => r.order_number)])], [orderNumber, setOrderNumber] = useState(initial || choices[0] || "");
  const order = orders.find(o => o.orderNumber === orderNumber), risk = risks.find(r => r.order_number === orderNumber), history = contacts.filter(c => c.order_number === orderNumber), position = choices.indexOf(orderNumber);
  const currentUser = users.find(user => user.current) || users[0];
  const currentUserLabel = currentUser ? `${currentUser.name} (you)` : "Signed-in user";
  const reachOutStore = useMemo<ReachOutRecordStore>(() => {
    const toStored = (contact: CSContact): StoredReachOut => ({
      id: contact.reachout_id,
      customer_key: contact.order_number,
      customer_id: null,
      occurred_at: contact.occurred_at || contact.created_at,
      author_name: contact.cs_person,
      channel: contact.method.toLowerCase().replaceAll(" ", "_"),
      worked: contact.worked < 0 ? contact.status !== "Not resolved" : Boolean(contact.worked),
      outcome: contact.outcome || (contact.status === "Resolved" ? "replied" : contact.status === "Pending" ? "requested_info" : "no_response"),
      notes: contact.notes || [contact.customer_message, contact.next_step && `Next: ${contact.next_step}`].filter(Boolean).join("\n"),
      created_at: contact.created_at,
      created_by: contact.cs_person,
    });
    return {
      load: async () => (await request<CSContact[]>("/dispatch-board/contacts", { cache: "no-store" })).filter(contact => contact.order_number === orderNumber).map(toStored),
      save: async (rows: StoredReachOut[]) => {
        const all = await request<CSContact[]>("/dispatch-board/contacts", { cache: "no-store" });
        const existing = all.filter(contact => contact.order_number === orderNumber);
        const kept = new Set(rows.map(row => Number(row.id)));
        await Promise.all(existing.filter(contact => !kept.has(contact.reachout_id)).map(contact => request(`/dispatch-board/contacts/${encodeURIComponent(contact.id)}`, { method: "DELETE" })));
        const existingIds = new Set(existing.map(contact => contact.reachout_id));
        await Promise.all(rows.filter(row => !existingIds.has(Number(row.id))).map(row => {
          const assignee = users.find(user => user.name === row.author_name.replace(/ \(you\)$/, "")) || currentUser;
          const summary = row.notes.trim() || row.outcome.replaceAll("_", " ");
          return request<CSContact>("/dispatch-board/contacts", { method: "POST", body: JSON.stringify({
            order_number: orderNumber, assignee_id: assignee?.id, method: row.channel,
            customer_message: summary, next_step: "", status: row.worked ? "Pending" : "Not resolved",
            occurred_at: row.occurred_at, worked: row.worked, outcome: row.outcome, notes: row.notes,
          }) });
        }));
        onContactsChange(await request<CSContact[]>("/dispatch-board/contacts", { cache: "no-store" }));
      },
    };
  }, [currentUser, onContactsChange, orderNumber, users]);
  const sourceFields = order?.sheetFields?.length ? order.sheetFields : risk?.riskey_fields || [];
  const row: Record<string, string> = { _row_id: order?.id || orderNumber, ...Object.fromEntries(sourceFields.map(field => [field.label, field.value])) };
  const rowHeaders = sourceFields.map(field => field.label).filter((label, index, labels) => labels.indexOf(label) === index);
  const orderSelect = !initial && <label className="db-modal-field">Order<select value={orderNumber} onChange={event => setOrderNumber(event.target.value)}>{choices.map(choice => <option key={choice}>{choice}</option>)}</select></label>;
  const info = <section className="db-modal-section db-modal-item">{orderSelect}<header className="db-modal-card-head"><span><Box size={17} /></span><div><h3>Item information</h3><p>Values from the connected Google Sheet</p></div></header>{order?.sheetFields?.length ? <SheetFieldDetails title={order.sheetSection || "Google Sheet row"} fields={order.sheetFields} /> : <p className="db-modal-empty">No matching Daily Orders row was found in the connected Google Sheet.</p>}</section>;
  const riskAndHistory = <section className="db-modal-section db-modal-risk"><header className="db-modal-card-head"><span><ShieldAlert size={17} /></span><div><h3>Risk &amp; CS</h3><p>RISKEY, RF Hold Orders, and customer activity</p></div></header>{risk ? <><div className="db-flags db-modal-flags">{hasReturns(risk) && <Pill tone="danger">Return history</Pill>}{hasRF(risk) && <Pill tone="warning">RF Hold</Pill>}</div><SheetFieldDetails title="RISKEY" fields={risk.riskey_fields || []} order={["column_a", "column_b", "column_c", "column_d", "column_h", "column_i", "column_j", "column_e", "column_f", "column_g"]} /><SheetFieldDetails title="RF Hold Orders" fields={risk.rf_hold_fields || []} />{!risk.riskey_fields?.length && !risk.rf_hold_fields?.length && <dl><dt>Risk</dt><dd>{risk.risk_level || "Manual review"}</dd><dt>Why</dt><dd>{risk.reason || risk.review_action || "—"}</dd></dl>}</> : <p className="db-modal-empty">No matching RISKEY or RF Hold Orders row was found.</p>}<div className="db-modal-subhead"><MessageSquare size={14} /><h3>CS history</h3></div>{history.length ? <div className="db-timeline">{history.map(contact => <article key={contact.id}><div><Pill tone={contact.status === "Resolved" ? "ok" : contact.status === "Pending" ? "warning" : "danger"}>{contact.status}</Pill><span>{contact.method} · {contact.cs_person} · {ago(contact.created_at)}</span></div><p>{contact.customer_message}</p>{contact.next_step && <p className="db-muted">Next: {contact.next_step}</p>}</article>)}</div> : <p className="db-modal-empty">Nobody from CS has contacted this customer yet.</p>}</section>;
  const fulfilment = <section className="db-modal-section db-modal-fulfilment"><header className="db-modal-card-head"><span><ClipboardCheck size={17} /></span><div><h3>Fulfilment</h3><p>Update the internal order progress</p></div></header>{order ? <div className="db-form-grid"><label>Status<select value={order.workStatus} onChange={event => void onLine(order.id, { work_status: event.target.value as WorkStatus })}>{["New", "Ordered", "Confirmed", "Out of stock", "Picked", "Resolved"].map(value => <option key={value}>{value}</option>)}</select></label><label>Confirmation number<input defaultValue={order.confirmationNumber} onBlur={event => event.target.value !== order.confirmationNumber && void onLine(order.id, { confirmation_number: event.target.value })} /></label><label className="wide">Internal notes<textarea rows={4} defaultValue={order.notes} onBlur={event => event.target.value !== order.notes && void onLine(order.id, { notes: event.target.value })} /></label></div> : <p className="db-modal-empty">Fulfilment is unavailable until this order is present in the connected Google Sheet.</p>}</section>;
  const reachouts = <div className="db-modal-reachouts">{orderSelect}<ReachOutsBody customerKey={orderNumber} currentUserName={currentUserLabel} canEdit={Boolean(orderNumber && users.length)} recordStore={reachOutStore} allowedAssignees={users.map(user => ({ id: user.id, name: `${user.name}${user.current ? " (you)" : ""}` }))} /></div>;
  const loadTagCatalog = pageId ? () => api.customPages.getTagCatalog(pageId, undefined, orderNumber, `Order ${orderNumber}`) : undefined;
  const saveTagCatalog = pageId ? (categories: Array<{ name: string; tags: string[] }>, selectedTags: string[], previousCategoryNames: string[]) => api.customPages.saveTagCatalog(pageId, { categories, previous_category_names: previousCategoryNames, record_key: orderNumber, record_name: `Order ${orderNumber}`, selected_tags: selectedTags }) : undefined;
  const dispatchInfoCards: RowModalInfoCardItem[] = [
    { id: "Item information", label: "Item information", content: info, defaultSize: { width: 600, height: 440 } },
    { id: "Risk & CS", label: "Risk & CS", content: riskAndHistory, defaultSize: { width: 680, height: 520 } },
    { id: "Fulfilment", label: "Fulfilment", content: fulfilment, defaultSize: { width: 440, height: 260 } },
  ];
  return <CustomPageRecordModal
    pageId={pageId}
    templateType="dispatch"
    sourceKey="dispatch"
    recordTitle={initial ? orderNumber : "Log CS contact"}
    contextLabel={warehouse(order || {} as Order) ? "Warehouse" : "Pick up"}
    headerContent={order && <Pill tone={warehouse(order) ? "accent" : "pickup"}>{warehouse(order) ? "Warehouse" : "Pick up"}</Pill>}
    row={row}
    rows={[row]}
    headers={rowHeaders}
    canEdit
    canConfigure
    onClose={onClose}
    infoCards={dispatchInfoCards}
    reachoutsContent={reachouts}
    tagsContent={!pageId ? <DispatchTagsTab orderNumber={orderNumber} /> : undefined}
    loadTagCatalog={loadTagCatalog}
    saveTagCatalog={saveTagCatalog}
    loadContent={loadEmptyModalContent}
    initialTabId={initial ? "overview" : "reachouts"}
    rowPosition={position >= 0 ? position + 1 : undefined}
    rowCount={choices.length}
    onPreviousRow={position > 0 ? () => setOrderNumber(choices[position - 1]) : undefined}
    onNextRow={position >= 0 && position < choices.length - 1 ? () => setOrderNumber(choices[position + 1]) : undefined}
  />;
}

function DispatchTagsTab({ orderNumber }: { orderNumber: string }) {
  const [value, setValue] = useState<Record<string, unknown>>({}), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const dirty = useRef(false);
  useEffect(() => { let active = true; setLoading(true); setError(""); dirty.current = false; void request<{ value: Record<string, unknown> }>(`/dispatch-board/orders/${encodeURIComponent(orderNumber)}/tags`, { cache: "no-store" }).then(response => { if (active) setValue(response.value || {}); }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Could not load tags"); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, [orderNumber]);
  useEffect(() => { if (loading || !dirty.current || !orderNumber) return; const timer = window.setTimeout(() => { dirty.current = false; void request(`/dispatch-board/orders/${encodeURIComponent(orderNumber)}/tags`, { method: "PUT", body: JSON.stringify({ value }) }).catch(reason => { dirty.current = true; setError(reason instanceof Error ? reason.message : "Could not save tags"); }); }, 350); return () => window.clearTimeout(timer); }, [loading, orderNumber, value]);
  if (loading) return <p className="db-muted">Loading tags...</p>;
  return <div className="db-modal-tags">{error && <div className="db-banner" role="alert">{error}</div>}<RowTagsPanel value={value} canEdit={Boolean(orderNumber)} onChange={next => { dirty.current = true; setValue(next); }} /></div>;
}

function MailModal({ section, vendor, lineIds, onClose, onSent }: { section: Route; vendor: string; lineIds: string[]; onClose: () => void; onSent: () => void }) {
  const [data, setData] = useState<NotificationData | null>(null), [toValue, setToValue] = useState(""), [ccValue, setCcValue] = useState(""), [error, setError] = useState(""), [sending, setSending] = useState(false), queue = section === "pickups" ? "pickup" : "picklist";
  const payload = { queue, vendor, ...(lineIds.length ? { line_ids: lineIds } : {}) };
  const emails = (value: string) => [...new Map(value.split(/[;,]/).map(email => email.trim()).filter(Boolean).map(email => [email.toLowerCase(), email])).values()];
  useEffect(() => { void request<NotificationData>("/dispatch-board/notifications/preview", { method: "POST", body: JSON.stringify(payload) }).then(result => { setData(result); setToValue((result.recipients || [result.recipient]).join(", ")); setCcValue((result.cc || []).join(", ")); }).catch(e => setError(e instanceof Error ? e.message : "Could not build email")); }, [queue, vendor, lineIds]);
  const send = async () => {
    const toEmails = emails(toValue), ccEmails = emails(ccValue);
    const invalid = [...toEmails, ...ccEmails].find(email => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email));
    if (!toEmails.length) { setError("At least one To email is required"); return; }
    if (invalid) { setError(`Invalid email address: ${invalid}`); return; }
    setError(""); setSending(true);
    try { await request("/dispatch-board/notifications/send", { method: "POST", body: JSON.stringify({ ...payload, to_emails: toEmails, cc_emails: ccEmails }), timeoutMs: 30000 }); onSent(); } catch (e) { setError(e instanceof Error ? e.message : "Could not send email"); setSending(false); }
  };
  return <div className="db-modal-scrim" onMouseDown={e => e.target === e.currentTarget && onClose()}><div className="db-modal" role="dialog" aria-modal="true" aria-labelledby="dispatch-email-title"><PopupHeader crumbs="Dispatch board" title={<h2 id="dispatch-email-title">Email preview</h2>} review={{ kind: "dispatch_details", label: "Dispatch details" }} actions={<button onClick={onClose} aria-label="Close email preview"><X size={17} /></button>} /><div className="db-modal-body">{error && <div className="db-banner" role="alert">{error}</div>}{!data && !error && <p>Preparing preview...</p>}{data && <><div className="db-email-fields"><label>To<input type="text" inputMode="email" value={toValue} onChange={event => setToValue(event.target.value)} placeholder="name@example.com, another@example.com" aria-describedby="dispatch-to-help" required /><small id="dispatch-to-help">Separate multiple addresses with commas.</small></label><label>CC (optional)<input type="text" inputMode="email" value={ccValue} onChange={event => setCcValue(event.target.value)} placeholder="cc@example.com" /></label></div><dl><dt>Subject</dt><dd>{data.subject}</dd></dl>{!data.columns?.length && <div className="db-banner" role="alert">The email preview data is outdated. Restart the backend and retry.</div>}{Boolean(data.columns?.length) && <div className="db-table-wrap"><ColorableTable id="DispatchBoardPage-3"><table className="db-product-table"><thead><tr>{data.columns!.map(column => <TableHead key={column.key}>{column.label}</TableHead>)}</tr></thead><tbody>{data.rows.map(row => <tr key={row.id}>{data.columns!.map(column => <td key={column.key}>{row.notification_values?.[column.key] || "—"}</td>)}</tr>)}</tbody></table></ColorableTable></div>}</>}</div><footer><button className="db-button" onClick={onClose}>Cancel</button><button className="db-button primary" disabled={!data?.columns?.length || sending || !toValue.trim()} onClick={() => void send()}><Check size={16} />{sending ? "Sending..." : "Send notification"}</button></footer></div></div>;
}
