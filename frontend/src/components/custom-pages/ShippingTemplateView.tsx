import { PanelTitle } from "../products/PanelTitle";
import ColorableTable from "../table/ColorableTable";
import { useWorkspaceSubtabs } from "../../lib/workspaceSubtabs";
import { createShippingInfoCards, ShippingInfoOverview, shippingStatusSummary, shippingDelivered, shippingMoving, shippingDueLabel } from "./ShippingOrderInfo";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatTemplateDate, parseDateSafe } from "../../lib/dates";
import { shippingDateMatches, shippingDateRange } from "./shippingDateFilters";
import { ThemedTooltip } from "../ui/ThemedTooltip";
import { Activity, AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, Box, CalendarClock, CalendarDays, CheckCircle2, ChevronDown, ClipboardList, Clock3, Columns3, ExternalLink, GripVertical, MapPin, PackageCheck, Palette, Plus, RefreshCw, Save, Settings2, Smile, Square, Tags, Truck, UserRound, X } from "lucide-react";
import type { RowModalInfoCardSize } from "../data-workspace/ConfigurableRowModal";
import { ConnectionDiagnostics, type ConnectionCard } from "../data-workspace/ConnectionDiagnostics";
import { ColumnPill } from "../ColumnPill";
import { PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL, ProductTablePagination } from "../ProductTableChrome";
import { CustomDropdown } from "../ui/CustomDropdown";
import { connectedRecordKey } from "../customer-master/connectedCustomerFields";
import { Filters } from "./Filters";
import { EmojiLibraryPicker } from "./EmojiLibraryPicker";
import { DraggableColorPicker } from "./DraggableColorPicker";
import { mergeDashboardCustomization, type DashboardCustomization, type DashboardCustomizationDefinition, type RowModalTabCustomization } from "../../features/dashboardCustomization";
import { api, type CustomPageShippingData, type CustomPageShippingRecord } from "../../lib/api";

import { ShippingCarrier } from "./ShippingCarrier";
import { summarizeShippingAttention } from "./shippingAttentionSummary";
import "./ShippingTemplateView.css";

const ConnectedReachoutsTab = React.lazy(() => import("../customer-master/ConnectedCustomerTabs").then(module => ({ default: module.ConnectedReachoutsTab })));
const CustomPageRecordModal = React.lazy(() => import("./CustomPageRecordModal").then(module => ({ default: module.CustomPageRecordModal })));
const CustomPageConnections = React.lazy(() => import("../data-workspace/DataWorkspaceConnections").then(module => ({ default: module.DataWorkspaceConnections })));
const DashboardCustomizationModal = React.lazy(() => import("../dashboard-customization/DashboardCustomizationModal").then(module => ({ default: module.DashboardCustomizationModal })));
const shippingPanelFallback = <div role="status" className="p-4 text-xs text-dark-text3">Loading view…</div>;

type Queue = NonNullable<CustomPageShippingRecord["queues"]>[number];
type User = { id: number; name: string; email?: string };
type QueueView = Queue | "all" | "sync" | "connection";
type ShippingCustomColumn = { id: string; name: string; type: "dropdown" | "text" | "emoji" | "color" | "date" | "url"; options: string[]; default_value?: string };
type ShippingWorkspace = {
  shipping_sync_interval_seconds?: number;
  tabs_by_source: Record<string, RowModalTabCustomization[]>;
  color_rules_by_source: Record<string, Record<string, any[]>>;
  modal_fields_by_source: Record<string, string[]>;
  modal_field_sizes_by_source: Record<string, Record<string, RowModalInfoCardSize>>;
  reach_out_user_ids: number[];
  dashboard?: Partial<DashboardCustomization>;
  shipping_columns: ShippingCustomColumn[];
  column_overrides?: Record<string, { emoji?: string; color?: string }>;
  shipping_column_widths_by_tab?: Record<string, Record<string, number>>;
  [key: string]: any;
};

const LAST_UPDATED_COLUMN = "Last synced / updated";
const EMPTY_COLUMN_WIDTHS: Record<string, number> = {};
const FIXED_COLUMNS = ["Order", "Order date", "Ship by", "Shipping status", "Label created", "Tracking number", "Carrier / service", "Carrier acceptance", "Latest update", "Delivery estimate", "Delivered", "Packages", "Attention reason", "Blocker or next action", "Owner", LAST_UPDATED_COLUMN];
// Same sticky-column edge as the Products table.
const STICKY_EDGE = "1px 0 0 rgb(var(--border)), 6px 0 8px -6px rgba(0,0,0,0.20)";
const SHIPPING_SELECTION_WIDTH = 40;
// Base widths preserve readable columns when the table needs horizontal scrolling.
const SHIPPING_COLUMN_WIDTHS: Record<string, number> = {
  Order: 170, "Order date": 140, "Ship by": 130, "Shipping status": 160, "Label created": 150, "Tracking number": 190, "Carrier / service": 160,
  "Carrier acceptance": 180, "Latest update": 220, "Delivery estimate": 150, Delivered: 160, Packages: 160,
  "Attention reason": 220, "Blocker or next action": 220, Owner: 160, [LAST_UPDATED_COLUMN]: 176,
};
const SHIPPING_COLUMN_ICONS: Record<string, typeof Truck> = {
  Order: ClipboardList,
  "Order date": CalendarDays,
  "Ship by": CalendarClock,
  "Shipping status": Activity,
  "Label created": Tags,
  "Tracking number": MapPin,
  "Carrier / service": Truck,
  "Carrier acceptance": PackageCheck,
  "Latest update": RefreshCw,
  "Delivery estimate": CalendarClock,
  Delivered: CheckCircle2,
  Packages: Box,
  "Attention reason": AlertTriangle,
  "Blocker or next action": AlertTriangle,
  Owner: UserRound,
  [LAST_UPDATED_COLUMN]: Clock3,
};
const LEGACY_FIXED_COLUMNS = ["Order", "Ship by", "Shipping status", "Carrier / service", "Packages", "Blocker or next action", "Owner"];
const PREVIOUS_COLUMNS_BY_TAB: Record<string, string[]> = {
  all: ["Order", "Order date", "Ship by", "Shipping status", "Carrier / service", "Tracking number", "Packages", "Owner", LAST_UPDATED_COLUMN],
  needs_shipping: ["Order", "Order date", "Carrier / service", "Blocker or next action", "Owner", LAST_UPDATED_COLUMN],
  label_created: ["Order", "Shipping status", "Label created", "Ship by", "Carrier acceptance", "Carrier / service", "Packages", "Tracking number", "Owner", LAST_UPDATED_COLUMN],
  in_transit: ["Order", "Carrier / service", "Tracking number", "Latest update", "Delivery estimate", "Packages", "Owner", LAST_UPDATED_COLUMN],
  needs_attention: ["Order", "Attention reason", "Blocker or next action", "Ship by", "Tracking number", "Latest update", "Carrier / service", "Owner", LAST_UPDATED_COLUMN],
  delivered: ["Order", "Delivered", "Packages", "Carrier / service", "Tracking number", "Owner", LAST_UPDATED_COLUMN],
  sync: [], connection: [],
};
const DEFAULT_COLUMNS_BY_TAB: Record<string, string[]> = {
  all: ["Order", "Ship by", "Shipping status", "Carrier / service", "Owner"],
  needs_shipping: ["Order", "Ship by", "Blocker or next action", "Owner"],
  label_created: ["Order", "Tracking number", "Carrier / service", "Carrier acceptance", "Owner"],
  in_transit: ["Order", "Tracking number", "Carrier / service", "Latest update", "Delivery estimate", "Owner"],
  needs_attention: ["Order", "Attention reason", "Ship by", "Blocker or next action", "Owner"],
  delivered: ["Order", "Delivered", "Carrier / service", "Owner"],
  sync: [], connection: [],
};
const SHIPPING_INFO_CARDS = ["Order summary", "Attention and blockers", "Items", "Packages and tracking"];
const DEFAULT_WORKSPACE: ShippingWorkspace = { tabs_by_source: {}, color_rules_by_source: {}, modal_fields_by_source: {}, modal_field_sizes_by_source: {}, reach_out_user_ids: [], shipping_columns: [], column_overrides: {} };

function shippingCustomizationDefinition(pageId: string, title: string, columns: string[]): DashboardCustomizationDefinition {
  const tools = { search: true, filter: true, table: true, columns: true, sorting: true, pagination: false, show_sync: true, show_export: false };
  return {
    dashboardId: `custom_page_${pageId}`,
    savedViewFields: [],
    defaultConfig: {
      version: 1,
      general: { display_name: title, description: "ShipStation shipping workspace", default_tab: "all", refresh_seconds: 60 },
      tools,
      tools_by_tab: {},
      tabs: SHIPPING_TABS.map((tab, order) => ({ key: tab.id, label: tab.label, visible: true, order })),
      metrics: [], sections: [],
      tables: Object.fromEntries(SHIPPING_TABS.map(tab => [tab.id, { columns: (DEFAULT_COLUMNS_BY_TAB[tab.id] || columns).map((label, order) => ({ key: label, label, visible: true, order })), page_size: 50 }])),
      default_filters: { period: "", channel: "", exception: "", search: "" },
      filter_columns: ["Store", "Carrier", "Status", "Ship by"],
      visible_columns_by_tab: Object.fromEntries(SHIPPING_TABS.map(tab => [tab.id, DEFAULT_COLUMNS_BY_TAB[tab.id] || columns])), pinned_columns_by_tab: {}, filter_columns_by_tab: {},
      tab_labels: {}, hidden_tabs: [], display: { variance_warning: 10, variance_danger: 25, empty_value: "—" }, saved_views: [],
      row_modal: { tabs_by_sheet: {}, enabled_by_sheet: { shipping: true }, column_color_rules_by_sheet: {} },
    },
  };
}

const QUEUES: Array<{ id: Queue; label: string; description: string; icon: typeof Truck; tone: string }> = [
  { id: "needs_shipping", label: "Needs shipping", description: "Unshipped and due", icon: Box, tone: "text-amber-400" },
  { id: "label_created", label: "Label created", description: "Waiting for acceptance", icon: PackageCheck, tone: "text-sky-400" },
  { id: "in_transit", label: "In transit", description: "Moving with carrier", icon: Truck, tone: "text-indigo-400" },
  { id: "needs_attention", label: "Needs attention", description: "Late, stopped or exception", icon: AlertTriangle, tone: "text-red-400" },
  { id: "delivered", label: "Delivered", description: "Confirmed by carrier", icon: CheckCircle2, tone: "text-emerald-400" },
];
const SHIPPING_TABS = [{ id: "all", label: "All" }, ...QUEUES.map(item => ({ id: item.id, label: item.label })), { id: "sync", label: "Sync" }, { id: "connection", label: "Connection" }];
const REPORTING_WINDOWS = [7, 14, 30, 60, 90] as const;
const SYNC_SCHEDULE_OPTIONS = [
  { value: "60", label: "Automatic (every minute)" },
  { value: "3600", label: "Hourly sync" },
  { value: "21600", label: "Every 6 hours" },
  { value: "86400", label: "Daily sync" },
];

const STATUS_OPTIONS = ["Pending", "In progress", "Waiting", "Blocked", "Complete"];

function ShippingLoadingView({ title, embedded }: { title: string; embedded: boolean }) {
  return <div className={`flex min-h-0 w-full min-w-0 flex-1 flex-col bg-dark-bg ${embedded ? "p-3" : "p-4 lg:p-6"}`} role="status" aria-label="Loading Shipping dashboard">
    <div className="flex w-full min-w-0 flex-1 flex-col gap-4">
      <header className="flex items-start justify-between gap-4"><div className="flex items-center gap-2"><span className="grid h-9 w-9 place-items-center rounded-lg border border-sky-500/25 bg-sky-500/10 text-sky-300"><Truck size={17} /></span><div><PanelTitle className="text-xs font-bold text-dark-text">{title}</PanelTitle><p className="text-[10px] text-dark-text3">Orders, packages and actual carrier movement in one place</p></div></div></header>
      <nav className="grid grid-cols-2 gap-2 lg:grid-cols-5">{QUEUES.map((item, index) => { const Icon = item.icon; return <div key={item.id} className={`rounded-xl border p-3 ${index === 0 ? "border-sky-500/35 bg-sky-500/[0.06]" : "border-dark-border bg-dark-bg2"}`}><div className="flex items-center justify-between"><Icon size={15} className={item.tone} /><span className="h-6 w-8 animate-pulse rounded bg-dark-bg3" /></div><p className="mt-2 text-[11px] font-bold text-dark-text2">{item.label}</p><span className="mt-1 block h-2 w-20 animate-pulse rounded bg-dark-bg3" /></div>; })}</nav>
      <section className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2"><div className="flex gap-2 border-b border-dark-border p-3"><span className="h-9 flex-1 animate-pulse rounded-lg bg-dark-bg3" /><span className="hidden h-9 w-36 animate-pulse rounded-lg bg-dark-bg3 sm:block" /><span className="hidden h-9 w-36 animate-pulse rounded-lg bg-dark-bg3 lg:block" /></div><div className="overflow-x-auto"><ColorableTable id="ShippingTemplateView-1"><table className="w-full min-w-[1020px] text-left"><thead><tr className="border-b-2 border-dark-border text-[10px] font-semibold text-dark-text3"><th className="px-2 py-2.5">Order</th><th className="px-2 py-2.5">Ship by</th><th className="px-2 py-2.5">Shipping status</th><th className="px-2 py-2.5">Carrier / service</th><th className="px-2 py-2.5">Owner</th></tr></thead><tbody>{Array.from({ length: 5 }).map((_, row) => <tr key={row} className="border-b border-dark-border/50 last:border-0 h-10">{Array.from({ length: 5 }).map((__, column) => <td key={column} className="px-2 py-2"><span className="block h-2.5 animate-pulse rounded bg-dark-bg3" style={{ width: `${55 + ((row + column) % 4) * 10}%` }} /></td>)}</tr>)}</tbody></table></ColorableTable></div></section>
    </div>
  </div>;
}

function textDate(value: string | null | undefined, includeTime = false) {
  if (!value) return "—";
  const parsed = parseDateSafe(value);
  if (!parsed) return value;
  const day = formatTemplateDate(value);
  return includeTime && value.length !== 10 ? `${day}, ${parsed.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZoneName: "short" })}` : day;
}

type ShippingPillTone = "amber" | "blue" | "emerald" | "indigo" | "rose" | "slate" | "violet";

const SHIPPING_PILL_TONES: Record<ShippingPillTone, string> = {
  amber: "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300",
  blue: "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300",
  emerald: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300",
  indigo: "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300",
  rose: "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300",
  slate: "border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-500/30 dark:bg-slate-500/10 dark:text-slate-300",
  violet: "border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300",
};

function shippingPillTone(value: string): ShippingPillTone {
  const normalized = value.toLowerCase().replace(/[_-]/g, " ");
  if (["confirmed delivered", "delivered", "complete", "carrier accepted", "success"].includes(normalized)) return "emerald";
  if (/exception|attempt|failed|cancel|undeliver/.test(normalized)) return "rose";
  if (/transit|progress|moving|shipped/.test(normalized)) return "blue";
  if (/label created|label purchased|ready/.test(normalized)) return "indigo";
  if (/hold|block|attention|late|exception|failed|cancel/.test(normalized)) return "rose";
  if (/unassigned/.test(normalized)) return "violet";
  if (/pending|waiting|awaiting|no label|label syncing/.test(normalized)) return "amber";
  return "slate";
}

function ShippingStatePill({ value, icon }: { value: string; icon?: React.ReactNode }) {
  const tone = shippingPillTone(value);
  return <span className={`shipping-state-pill shipping-tone-${tone} inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9px] font-bold leading-none ${SHIPPING_PILL_TONES[tone]}`}>
    {icon}
    <span className="truncate">{value}</span>
  </span>;
}

function ShippingEmojiCell({ value, saving, onChange }: { value: string; saving: boolean; onChange: (value: string) => void }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  return <details ref={detailsRef} onToggle={event => setOpen(event.currentTarget.open)} className="group/shipping-emoji relative inline-block" onClick={event => event.stopPropagation()}>
    <summary className="grid h-8 min-w-8 cursor-pointer list-none place-items-center rounded-md border border-dark-border bg-dark-bg3 px-1 text-xs hover:bg-dark-bg [&::-webkit-details-marker]:hidden" title="Choose an emoji">{saving ? "…" : value || "+"}</summary>
    <span className="absolute right-0 top-full z-50 mt-1.5 hidden w-[300px] overflow-hidden rounded-lg border border-dark-border bg-dark-bg2 p-2 shadow-xl shadow-black/40 group-open/shipping-emoji:block">
      {open && <EmojiLibraryPicker height={280} onSelect={emoji => { onChange(emoji); detailsRef.current?.removeAttribute("open"); }} />}
      {value && <button type="button" onClick={() => { onChange(""); detailsRef.current?.removeAttribute("open"); }} className="mt-2 h-8 w-full rounded-md border border-dark-border text-[9px] font-semibold text-dark-text3 hover:bg-dark-bg3">Reset emoji</button>}
    </span>
  </details>;
}

function ShippingColorCell({ value, saving, onChange }: { value: string; saving: boolean; onChange: (value: string) => void }) {
  const color = /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : "";
  return <span className="inline-flex items-center gap-2" onClick={event => event.stopPropagation()}>
    <label className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border border-dark-border bg-dark-bg3 px-2 hover:bg-dark-bg" title="Choose a color">
      <input type="color" value={color || "#6366F1"} disabled={saving} onChange={event => onChange(event.target.value.toUpperCase())} className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0" aria-label="Choose cell color" />
      <span className="text-[9px] font-semibold tabular-nums text-dark-text3">{saving ? "Saving…" : color || "Choose"}</span>
    </label>
    {color && <button type="button" disabled={saving} onClick={() => onChange("")} className="text-[9px] font-semibold text-dark-text3 hover:text-dark-text" aria-label="Reset cell color">Reset</button>}
  </span>;
}

function relative(value: string | null | undefined) {
  if (!value) return "Never";
  const elapsed = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(elapsed)) return value;
  const minutes = Math.max(0, Math.round(elapsed / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function ShippingConnectionDetails({ data, refreshSeconds, refreshing, onRefresh }: { data: CustomPageShippingData; refreshSeconds: number; refreshing: boolean; onRefresh: () => void }) {
  const status = data.shipstation_configured === false ? "Not configured" : data.syncing ? "Syncing" : data.warning ? "Needs attention" : data.last_success_at ? "Last sync succeeded" : data.shipstation_configured ? "Ready for first sync" : "Status unavailable";
  const cadence = SYNC_SCHEDULE_OPTIONS.find(option => Number(option.value) === refreshSeconds)?.label || "Automatic (every minute)";
  const lastBatch = data.last_success_at && data.last_sync_shipments != null && data.last_sync_labels != null
    ? `${data.last_sync_shipments.toLocaleString()} shipments · ${data.last_sync_labels.toLocaleString()} labels`
    : "Not available";
  const cards: ConnectionCard[] = [
    {
      name: "ShipStation", type: "Shipping API v2", icon: <Truck size={16} />, description: "Supplies orders, labels, packages and carrier tracking. The API key is held only by the backend.", usedIn: ["All orders", "Shipping queues", "Tracking", "Needs attention"], details: [
        { label: "Connection status", value: status },
        { label: "Authentication", value: data.shipstation_configured === undefined ? "Status unavailable" : data.shipstation_configured ? "API key configured" : "API key missing" },
        { label: "Last attempt", value: textDate(data.last_attempt_at, true) },
        { label: "Last successful sync", value: textDate(data.last_success_at, true) },
        { label: "Last successful batch", value: lastBatch },
      ]
    },
    {
      name: "Application Database", type: "Shipping data cache", icon: <Box size={16} />, description: "Stores the last synced shipments and team work so the page can still show previous data after a failed API request.", usedIn: ["All orders", "Work status", "Notes and assignments"], details: [
        { label: "Saved shipments", value: data.records.length.toLocaleString() },
        { label: "Sync schedule", value: cadence },
        { label: "Initial API lookback", value: `${data.rules.lookback_days} days` },
        { label: "Movement alert", value: `${data.rules.no_movement_hours} hours` },
      ]
    },
  ];
  return <div className="space-y-4">
    <ConnectionDiagnostics cards={cards} description="This page reads ShipStation data through the managed API and stores a working copy in the application database." />
    {data.warning && <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-300"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>{data.warning}</span></div>}
    <button type="button" className="btn-secondary" disabled={refreshing || data.syncing || data.shipstation_configured === false} onClick={onRefresh}><RefreshCw size={14} className={refreshing || data.syncing ? "animate-spin" : ""} />{refreshing || data.syncing ? "Syncing…" : "Refresh now"}</button>
  </div>;
}

function AddShippingColumnModal({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (column: Omit<ShippingCustomColumn, "id">) => Promise<void> }) {
  const [name, setName] = useState("");
  const [type, setType] = useState<ShippingCustomColumn["type"]>("dropdown");
  const [optionText, setOptionText] = useState("");
  const [defaultValue, setDefaultValue] = useState("");
  const [emojiLibraryOpen, setEmojiLibraryOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (open) { setName(""); setType("dropdown"); setOptionText(""); setDefaultValue(""); setEmojiLibraryOpen(false); setError(""); } }, [open]);
  if (!open) return null;
  const options = Array.from(new Set(optionText.split(/[,\n]/).map(value => value.trim()).filter(Boolean))).slice(0, 100);
  const submit = async () => {
    if (!name.trim() || saving) return;
    setSaving(true); setError("");
    try {
      await onCreate({ name: name.trim(), type, options: type === "dropdown" ? options : [], default_value: defaultValue });
      onClose();
    } catch (reason: any) { setError(reason?.message || "Could not create column."); }
    finally { setSaving(false); }
  };
  return <><div className="tdo-dialog-scrim fixed inset-0 z-[150] bg-slate-900/40 backdrop-blur-md" onMouseDown={() => !saving && onClose()} /><div className="fixed inset-0 z-[151] grid place-items-center p-4" onMouseDown={() => !saving && onClose()}><form role="dialog" aria-modal="true" aria-label="Add a shared shipping column" onKeyDown={event => { if (event.key === "Escape" && !saving) onClose(); }} onSubmit={event => { event.preventDefault(); void submit(); }} onMouseDown={event => event.stopPropagation()} className="max-h-[calc(100vh-32px)] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200/80 bg-white/95 shadow-2xl shadow-slate-950/30 backdrop-blur-xl dark:border-dark-border dark:bg-dark-bg2/95 dark:shadow-black/60"><header className="flex items-start justify-between border-b border-dark-border px-5 py-4"><div><p className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">Shipping table</p><h2 className="mt-1 text-xs font-bold text-dark-text">Add a shared column</h2><p className="mt-1 text-[10px] text-dark-text3">The column and its values are shared with everyone using this page.</p></div><button type="button" onClick={onClose} className="rounded-lg p-2 text-dark-text3 hover:bg-dark-bg3"><X size={16} /></button></header><div className="space-y-4 p-5"><label className="block text-xs font-semibold text-dark-text2">Column name<input autoFocus required maxLength={100} value={name} onChange={event => setName(event.target.value)} className="input-field mt-1 h-10 w-full" placeholder="e.g. Warehouse note" /></label><label className="block text-xs font-semibold text-dark-text2">Type<CustomDropdown portal value={type} onChange={value => { setType(value as ShippingCustomColumn["type"]); setDefaultValue(""); setEmojiLibraryOpen(false); }} options={[{ value: "dropdown", label: "Dropdown" }, { value: "text", label: "Text" }, { value: "emoji", label: "Emoji" }, { value: "color", label: "Color" }, { value: "date", label: "Date" }, { value: "url", label: "URL" }]} className="mt-1 w-full" /></label>{type === "dropdown" && <label className="block text-xs font-semibold text-dark-text2">Dropdown values<textarea value={optionText} onChange={event => setOptionText(event.target.value)} className="input-field mt-1 min-h-24 w-full py-2" placeholder={"Open\nWaiting\nComplete"} /></label>}{type === "emoji" ? <div><span className="block text-xs font-semibold text-dark-text2">Default emoji</span><button type="button" onClick={() => setEmojiLibraryOpen(value => !value)} className="input-field mt-1 flex h-10 w-full items-center justify-between px-3 text-left text-xs"><span>{defaultValue ? <><span className="mr-2 text-xs">{defaultValue}</span>Applied to empty cells</> : "Choose an optional emoji"}</span><ChevronDown size={13} /></button>{emojiLibraryOpen && <div className="mt-2 overflow-hidden rounded-lg border border-dark-border"><EmojiLibraryPicker height={230} onSelect={emoji => { setDefaultValue(emoji); setEmojiLibraryOpen(false); }} /></div>}{defaultValue && <button type="button" onClick={() => setDefaultValue("")} className="mt-2 h-8 w-full rounded-md border border-dark-border text-[9px] font-semibold text-dark-text3 hover:bg-dark-bg3">Reset emoji</button>}</div> : type === "color" ? <div><span className="block text-xs font-semibold text-dark-text2">Default color</span><label className="mt-1 flex cursor-pointer items-center gap-3 rounded-md border border-dark-border bg-dark-bg px-3 py-2"><input type="color" value={/^#[0-9a-f]{6}$/i.test(defaultValue) ? defaultValue : "#6366F1"} onChange={event => setDefaultValue(event.target.value.toUpperCase())} className="h-8 w-11 cursor-pointer border-0 bg-transparent p-0" /><span className="text-[11px] font-semibold tabular-nums text-dark-text2">{defaultValue || "Choose an optional color"}</span></label>{defaultValue && <button type="button" onClick={() => setDefaultValue("")} className="mt-2 h-8 w-full rounded-md border border-dark-border text-[9px] font-semibold text-dark-text3 hover:bg-dark-bg3">Reset color</button>}</div> : <label className="block text-xs font-semibold text-dark-text2">Default value<input type={type === "date" ? "date" : type === "url" ? "url" : "text"} value={defaultValue} onChange={event => setDefaultValue(event.target.value)} className="input-field mt-1 h-10 w-full" placeholder="Optional" /></label>}{error && <p role="alert" className="text-xs text-red-400">{error}</p>}</div><footer className="flex justify-end gap-2 border-t border-dark-border px-5 py-4"><button type="button" disabled={saving} onClick={onClose} className="btn-secondary">Cancel</button><button type="submit" disabled={saving || !name.trim()} className="btn-primary"><Save size={12} />{saving ? "Creating…" : "Create column"}</button></footer></form></div></>;
}

function ShippingDataTable({ rows, columns, customColumns, users, queue, onOpen, onSaveCustom, onSaveWork, columnOverrides, canEdit, columnWidths, onColumnWidthsChange, onMoveColumn, onVisibleShipmentsChange }: {
  rows: CustomPageShippingRecord[];
  columns: string[];
  customColumns: ShippingCustomColumn[];
  users: User[];
  queue: QueueView;
  onOpen: (record: CustomPageShippingRecord, visibleRows: CustomPageShippingRecord[]) => void;
  onSaveCustom: (shipmentId: string, column: ShippingCustomColumn, value: string) => Promise<void>;
  onSaveWork: (record: CustomPageShippingRecord, patch: Partial<Pick<CustomPageShippingRecord, "assignee_id" | "work_status" | "next_action" | "note">>) => Promise<void>;
  columnOverrides?: Record<string, { emoji?: string; color?: string }>;
  canEdit: boolean;
  columnWidths: Record<string, number>;
  onColumnWidthsChange: (widths: Record<string, number>) => void;
  onMoveColumn: (from: string, to: string) => void;
  onVisibleShipmentsChange: (shipmentIds: string[]) => void;
}) {
  const [editingCell, setEditingCell] = useState<{ shipmentId: string; column: string; value: string } | null>(null);
  const [savingCell, setSavingCell] = useState("");
  const [saveError, setSaveError] = useState("");
  const [sort, setSort] = useState<{ column: string; direction: "asc" | "desc" } | null>(null);
  const [draftWidths, setDraftWidths] = useState(columnWidths);
  const [draggingColumn, setDraggingColumn] = useState("");
  const resizeCleanup = useRef<(() => void) | null>(null);
  useEffect(() => { setDraftWidths(columnWidths); }, [columnWidths]);
  useEffect(() => () => resizeCleanup.current?.(), []);
  const maxWidthOf = (column: string) => {
    if (column === "Attention reason") return 300;
    if (queue !== "needs_attention") return 800;
    // Old saved widths must not turn short dates/owners into near-empty columns.
    return ({ Order: 220, "Order date": 180, "Ship by": 180, Owner: 200,
      "Carrier / service": 240, "Tracking number": 260 } as Record<string, number>)[column] || 360;
  };
  const widthOf = (column: string) => Math.max(60, Math.min(maxWidthOf(column), Number(draftWidths[column]) || SHIPPING_COLUMN_WIDTHS[column] || 160));
  const tableWidth = SHIPPING_SELECTION_WIDTH + columns.reduce((sum, column) => sum + widthOf(column), 0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const measure = () => setContainerWidth(container.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  const renderedTableWidth = Math.max(tableWidth, containerWidth);
  // Keep the order beside its checkbox; share spare width among the detail columns.
  const attentionWidth = columns.includes("Attention reason") && columns.length > 1 ? widthOf("Attention reason") : 0;
  const orderWidth = columns.includes("Order") && columns.some(column => column !== "Order" && column !== "Attention reason") ? widthOf("Order") : 0;
  const fixedWidth = SHIPPING_SELECTION_WIDTH + attentionWidth + orderWidth;
  const flexibleWidth = tableWidth - fixedWidth;
  const columnScale = flexibleWidth > 0 ? (renderedTableWidth - fixedWidth) / flexibleWidth : 1;
  const attentionFillColumn = queue === "needs_attention"
    ? ["Blocker or next action", "Latest update"].find(column => columns.includes(column))
    : undefined;
  const renderedWidthOf = (column: string) => {
    // In this queue, keep brief fields compact and let the actual explanation use spare space.
    if (attentionFillColumn) return widthOf(column) + (column === attentionFillColumn ? renderedTableWidth - tableWidth : 0);
    return column === "Order" && orderWidth ? orderWidth : column === "Attention reason" && attentionWidth ? attentionWidth : widthOf(column) * columnScale;
  };
  const resizeColumn = (event: React.PointerEvent<HTMLButtonElement>, column: string) => {
    event.preventDefault(); event.stopPropagation();
    resizeCleanup.current?.();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const initialWidth = widthOf(column);
    const maxWidth = maxWidthOf(column);
    let finalWidth = initialWidth;
    const move = (pointer: PointerEvent) => {
      finalWidth = Math.round(Math.max(60, Math.min(maxWidth, initialWidth + pointer.clientX - startX)));
      setDraftWidths(current => ({ ...current, [column]: finalWidth }));
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      resizeCleanup.current = null;
    };
    const finish = () => { cleanup(); onColumnWidthsChange({ ...draftWidths, [column]: finalWidth }); };
    const cancel = () => { cleanup(); setDraftWidths(columnWidths); };
    resizeCleanup.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
    window.addEventListener("pointercancel", cancel, { once: true });
  };
  const wrapWithOverride = (content: React.ReactNode, columnName: string) => {
    const colOverride = columnOverrides?.[columnName];
    if (!colOverride || (!colOverride.emoji && !colOverride.color)) return content;
    return (
      <span
        className={`inline-flex items-center gap-1.5 max-w-full ${colOverride.color ? "rounded-md px-2 py-0.5" : ""
          }`}
        style={
          colOverride.color
            ? {
              backgroundColor: `${colOverride.color}45`,
              border: `1px solid ${colOverride.color}80`,
            }
            : undefined
        }
      >
        {colOverride.emoji && (
          <span className="inline-flex w-5 h-5 items-center justify-center text-xs shrink-0 leading-none select-none">
            {colOverride.emoji}
          </span>
        )}
        <span className="min-w-0 truncate text-slate-900 dark:text-dark-text font-semibold">
          {content}
        </span>
      </span>
    );
  };
  const wrapCellTd = (tdNode: React.ReactNode, columnName: string) => {
    if (!React.isValidElement(tdNode)) return tdNode;
    const colOverride = columnOverrides?.[columnName];
    if (!colOverride || (!colOverride.emoji && !colOverride.color)) return tdNode;
    const children = (tdNode.props as any)?.children;
    return React.cloneElement(tdNode as React.ReactElement<any>, {
      children: wrapWithOverride(children, columnName),
    });
  };
  // Edit column (same idea as Products): tick rows, then apply owner/status to all of them.
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);
  useEffect(() => {
    const ids = new Set(rows.map(row => row.shipment_id));
    setChecked(current => new Set([...current].filter(id => ids.has(id))));
  }, [rows]);
  const toggleRow = (id: string) => setChecked(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const allChecked = rows.length > 0 && rows.every(row => checked.has(row.shipment_id));
  const bulkDisabled = !canEdit || bulkSaving || checked.size === 0;
  const applyBulk = async (patch: Partial<Pick<CustomPageShippingRecord, "assignee_id" | "work_status">>) => {
    if (bulkDisabled) return;
    setBulkSaving(true); setSaveError("");
    try { for (const record of rows.filter(row => checked.has(row.shipment_id))) await onSaveWork(record, patch); }
    catch (reason: any) { setSaveError(reason?.message || "Some orders could not be updated."); }
    finally { setBulkSaving(false); }
  };
  const customByName = useMemo(() => new Map(customColumns.map(column => [column.name, column])), [customColumns]);
  const sortedRows = useMemo(() => {
    if (!sort) return rows;
    const ownerNames = new Map(users.map(user => [user.id, user.name]));
    const valueFor = (record: CustomPageShippingRecord): string | number => {
      const activePackages = (record.packages || []).filter(pkg => !/(void|cancel)/i.test(pkg.label_status || ""));
      const latest = (field: "label_created_at" | "accepted_at" | "last_scan_at" | "estimated_delivery_at" | "delivered_at") => activePackages.reduce((value, pkg) => String(pkg[field] || "") > value ? String(pkg[field] || "") : value, "");
      const customColumn = customByName.get(sort.column);
      if (customColumn) return record.custom_values?.[customColumn.id] ?? customColumn.default_value ?? "";
      switch (sort.column) {
        case "Order": return record.order_number || record.shipment_id;
        case "Order date": return record.created_at || "";
        case "Ship by": return record.ship_by_date || record.ship_date || "";
        case "Shipping status": return record.latest_tracking_status !== "Unknown" ? record.latest_tracking_status : record.shipment_status || "";
        case "Label created": return latest("label_created_at");
        case "Tracking number": return activePackages.map(pkg => pkg.tracking_number).filter(Boolean).join(" ");
        case "Carrier / service": return `${record.carrier || ""} ${record.service || ""}`;
        case "Carrier acceptance": return latest("accepted_at");
        case "Latest update": return latest("last_scan_at");
        case "Delivery estimate": return latest("estimated_delivery_at");
        case "Delivered": return latest("delivered_at");
        case "Packages": return record.package_count || 0;
        case "Attention reason": return (record.attention_reasons || []).join(" ") || record.blockers?.[0]?.label || "";
        case "Blocker or next action": return record.next_action || record.attention_reasons?.[0] || record.blockers?.[0]?.label || "";
        case "Owner": return `${record.assignee_id ? ownerNames.get(record.assignee_id) || "" : ""} ${record.work_status || ""}`;
        case LAST_UPDATED_COLUMN: return record.last_synced_updated || "";
        default: return "";
      }
    };
    const values = new Map(rows.map(record => [record.shipment_id, valueFor(record)]));
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    return [...rows].sort((left, right) => {
      const leftValue = values.get(left.shipment_id) ?? "";
      const rightValue = values.get(right.shipment_id) ?? "";
      const emptyOrder = leftValue === "" ? 1 : rightValue === "" ? -1 : 0;
      if (emptyOrder) return emptyOrder;
      const comparison = typeof leftValue === "number" && typeof rightValue === "number"
        ? leftValue - rightValue
        : collator.compare(String(leftValue), String(rightValue));
      return sort.direction === "asc" ? comparison : -comparison;
    });
  }, [customByName, rows, sort, users]);

  const [tablePage, setTablePage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(sortedRows.length / 50));
  useEffect(() => { setTablePage(page => Math.min(page, pageCount)); }, [pageCount]);
  useEffect(() => { setTablePage(1); }, [queue, sort]);
  const displayedRows = useMemo(() => sortedRows.slice((Math.min(tablePage, pageCount) - 1) * 50, Math.min(tablePage, pageCount) * 50), [sortedRows, tablePage, pageCount]);
  // Package facts are shared by all cells in a row, including custom columns.
  const packageFacts = useMemo(() => new Map(displayedRows.map(record => {
    const activePackages = (record.packages || []).filter(pkg => !/(void|cancel)/i.test(pkg.label_status || ""));
    const latest = (value: (pkg: typeof activePackages[number]) => string) => activePackages.reduce<typeof activePackages[number] | undefined>((best, pkg) => !best || value(pkg).localeCompare(value(best)) > 0 ? pkg : best, undefined);
    return [record.shipment_id, {
      activePackages,
      latestPackage: latest(pkg => String(pkg.last_scan_at || pkg.label_created_at || "")),
      latestLabel: latest(pkg => String(pkg.label_created_at || "")),
      latestDelivery: latest(pkg => String(pkg.delivered_at || "")),
      trackingNumbers: Array.from(new Set(activePackages.map(pkg => pkg.tracking_number).filter(Boolean))),
    }] as const;
  })), [displayedRows]);
  const visibleShipmentKey = Array.from(new Set(displayedRows.flatMap(row => row.member_ids || [row.shipment_id]).filter(id => !id.startsWith("shopify:")))).slice(0, 100).sort().join(",");
  useEffect(() => {
    onVisibleShipmentsChange(visibleShipmentKey ? visibleShipmentKey.split(",") : []);
  }, [visibleShipmentKey, onVisibleShipmentsChange]);

  // asc → desc → off, same cycle as the other custom tables.
  const sortBy = (column: string) => setSort(current => current?.column !== column
    ? { column, direction: "asc" }
    : current.direction === "asc" ? { column, direction: "desc" } : null);

  const saveCell = async (key: string, action: () => Promise<void>) => {
    setSavingCell(key); setSaveError("");
    try { await action(); }
    catch (reason: any) { setSaveError(reason?.message || "The cell could not be saved."); }
    finally { setSavingCell(current => current === key ? "" : current); }
  };

  const editableCellClass = "rounded px-1 py-1 transition-colors hover:bg-dark-bg3";
  const renderCell = (record: CustomPageShippingRecord, columnName: string) => {
    const cellKey = `${record.shipment_id}:${columnName}`;
    const editing = editingCell?.shipmentId === record.shipment_id && editingCell.column === columnName;
    const stop = (event: React.SyntheticEvent) => event.stopPropagation();
    const customColumn = customByName.get(columnName);
    const { activePackages, latestPackage, latestLabel, latestDelivery, trackingNumbers } = packageFacts.get(record.shipment_id)!;
    const blockers = record.blockers || [];
    const attentionReasons = record.attention_reasons || [];

    if (customColumn) {
      const value = record.custom_values?.[customColumn.id] ?? customColumn.default_value ?? "";
      const commit = (nextValue: string) => { if (!canEdit) return; setEditingCell(null); void saveCell(cellKey, () => onSaveCustom(record.shipment_id, customColumn, nextValue)); };
      return <td key={columnName} onClick={stop} onDoubleClick={event => { stop(event); if (!canEdit) return; setEditingCell({ shipmentId: record.shipment_id, column: columnName, value }); }} className="min-w-36 px-2 py-2 text-dark-text2">
        {customColumn.type === "emoji" ? <ShippingEmojiCell value={value} saving={savingCell === cellKey} onChange={commit} />
          : customColumn.type === "color" ? <ShippingColorCell value={value} saving={savingCell === cellKey} onChange={commit} />
            : editing ? customColumn.type === "dropdown" ? <CustomDropdown portal value={editingCell.value} onChange={nextValue => { setEditingCell({ ...editingCell, value: nextValue }); commit(nextValue); }} className="w-28" ariaLabel={columnName} options={[{ value: "", label: "?" }, ...customColumn.options.map(value => ({ value, label: value }))]} /> : <input autoFocus type={customColumn.type === "date" ? "date" : customColumn.type === "url" ? "url" : "text"} value={editingCell.value} onChange={event => setEditingCell({ ...editingCell, value: event.target.value })} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setEditingCell(null); }} onBlur={() => commit(editingCell.value)} className="input-field h-8 w-32" /> : <span className={`block min-h-6 ${editableCellClass}`} title="Double-click to edit">{savingCell === cellKey ? "Saving…" : customColumn.type === "url" && /^(https?:\/\/|www\.)/i.test(value) ? <a href={value.startsWith("www.") ? `https://${value}` : value} target="_blank" rel="noopener noreferrer" onClick={stop} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-indigo-500/25 bg-indigo-500/10 text-indigo-300 transition-colors hover:bg-indigo-500/20" title={`Open ${columnName}`} aria-label={`Open ${columnName}`}><ExternalLink size={12} /></a> : <span className="shipping-cell-pill shipping-cell-neutral">{value || "—"}</span>}</span>}
      </td>;
    }

    if (columnName === "Order") {
      const itemCount = record.item_count ?? (record.items || []).reduce((total, item) => total + Number(item.quantity || 0), 0);
      return <td key={columnName} className="sticky z-10 bg-dark-bg2" style={{ left: SHIPPING_SELECTION_WIDTH, boxShadow: STICKY_EDGE }}>
        <span className="inline-flex max-w-full items-center gap-1.5"><span className="shipping-order-number min-w-0 truncate font-bold tabular-nums text-dark-text" title={record.order_number || undefined}>{record.order_number || "Order unknown"}</span>
          {record.shipstation_url && <a href={record.shipstation_url} target="_blank" rel="noopener noreferrer" onClick={stop} title="Open this order in ShipStation" aria-label={`Open order ${record.order_number} in ShipStation`} className="grid h-5 w-5 shrink-0 place-items-center rounded-md border border-indigo-500/25 bg-indigo-500/10 text-indigo-500 transition-colors hover:bg-indigo-500/20 dark:text-indigo-300"><ExternalLink size={10} /></a>}</span>
        <span className="mt-1.5 flex flex-wrap items-center justify-center gap-1">
          <span className="max-w-[120px] truncate rounded-md border border-dark-border bg-dark-bg3 px-1.5 py-0.5 text-[9px] font-semibold text-dark-text2" title={record.store_name || record.store_id || "Store unknown"}>{record.store_name || record.store_id || "Store unknown"}</span>
          <span className="rounded-md border border-dark-border bg-dark-bg3 px-1.5 py-0.5 text-[9px] font-semibold tabular-nums text-dark-text2">{record.items.length ? `${itemCount} ${itemCount === 1 ? "item" : "items"}` : "Items unavailable"}</span>
        </span>
      </td>;
    }
    if (columnName === "Order date") return <td key={columnName} className="font-semibold text-dark-text2" title={record.order_date_source || "Source creation date"}><span className="shipping-cell-pill shipping-cell-violet">{textDate(record.created_at)}</span></td>;
    if (columnName === "Ship by") return <td key={columnName} className="min-w-28 px-2 py-2 font-semibold text-dark-text2" title={record.ship_by_date ? "Ship-by deadline" : record.ship_date ? "ShipStation ship date" : "Shipping date unavailable"}><span className="shipping-cell-pill shipping-cell-violet">{textDate(record.ship_by_date || record.ship_date)}</span>{(record.ship_by_date ? shippingDueLabel(record.due_state) : record.ship_date ? "Ship date" : "Shipping date unavailable") && <span className="mt-1 block text-[9px] text-dark-text3">{record.ship_by_date ? shippingDueLabel(record.due_state) : record.ship_date ? "Ship date" : "Shipping date unavailable"}</span>}</td>;
    if (columnName === "Shipping status") {
      return <td key={columnName} className="min-w-52 px-2 py-2" title="Each shipment's source status and confirmed carrier tracking"><ShippingStatePill value={shippingStatusSummary(record)} /></td>;
    }
    if (columnName === "Label created") return <td key={columnName} className="min-w-32 px-2 py-2" title="Available ShipStation / Shopify source data"><span className="shipping-cell-pill shipping-cell-violet">{textDate(latestLabel?.label_created_at)}</span><span className="mt-0.5 block text-[9px] text-dark-text3">{record.label_count ? `${record.label_count} active label${record.label_count === 1 ? "" : "s"}` : "No recorded active label"}</span></td>;
    if (columnName === "Tracking number") return <td key={columnName} className="min-w-44 px-2 py-2" title="Available ShipStation / Shopify source data">{trackingNumbers.length ? <div className="space-y-1">{trackingNumbers.slice(0, 2).map(number => { const pkg = activePackages.find(item => item.tracking_number === number); return pkg?.tracking_url ? <a key={number} href={pkg.tracking_url} target="_blank" rel="noreferrer" onClick={stop} className="shipping-cell-pill shipping-cell-sky gap-1 hover:underline"><span className="max-w-36 truncate">{number}</span><ExternalLink size={9} /></a> : <span key={number} className="shipping-cell-pill shipping-cell-sky"><span className="truncate">{number}</span></span>; })}{trackingNumbers.length > 2 && <span className="block text-[9px] text-dark-text3">+{trackingNumbers.length - 2} more</span>}</div> : <ShippingStatePill value={record.tracking_load_status === "pending" ? "Tracking details not loaded yet" : record.tracking_load_status === "unavailable" ? "Tracking unavailable from ShipStation" : "Tracking unavailable"} />}</td>;
    if (columnName === "Carrier / service") return <td key={columnName} className="min-w-36 px-2 py-2"><ShippingCarrier carrier={record.carrier} service={record.service} selectionOnly={record.carrier_selection_only} /></td>;
    if (columnName === "Carrier acceptance") {
      const acceptedPackages = activePackages.filter(pkg => shippingMoving(pkg.tracking_status) || shippingDelivered(pkg.tracking_status) || pkg.accepted_at);
      const acceptanceTimes = acceptedPackages.map(pkg => pkg.accepted_at).filter(Boolean).sort((left, right) => (parseDateSafe(right)?.getTime() || 0) - (parseDateSafe(left)?.getTime() || 0));
      return <td key={columnName} className="min-w-44 px-2 py-2" title="Carrier acceptance across all recorded active packages">
        <ShippingStatePill value={acceptedPackages.length ? activePackages.length > 1 ? `${acceptedPackages.length} of ${activePackages.length} packages carrier accepted` : "Carrier accepted" : "Carrier acceptance unconfirmed"} />
        <span className="mt-1 block text-[9px] text-dark-text3">{acceptedPackages.length ? acceptanceTimes[0] ? `${activePackages.length > 1 ? "Latest acceptance: " : ""}${textDate(acceptanceTimes[0], true)}` : "Acceptance time unavailable" : "A label is not proof of shipment"}</span>
      </td>;
    }
    if (columnName === "Latest update") {
      const event = latestPackage?.events?.[0];
      const message = event?.description || latestPackage?.tracking_description || latestPackage?.tracking_status || "Tracking update unavailable";
      const timestamp = latestPackage?.last_scan_at ? `${textDate(latestPackage.last_scan_at, true)} · ${relative(latestPackage.last_scan_at)}` : "Tracking event time unavailable";
      return <td key={columnName} className="min-w-52 max-w-xs px-2 py-2">
        <div className="shipping-latest-update">
          <ThemedTooltip content={<div className="space-y-1 text-left"><p>{message}</p><p className="text-dark-text3">{timestamp}</p></div>}>
            <span tabIndex={0} className="shipping-latest-message">{message}</span>
          </ThemedTooltip>
          <span className="shipping-latest-time" title={timestamp}>{timestamp}</span>
        </div>
      </td>;
    }
    if (columnName === "Delivery estimate") return <td key={columnName} className="min-w-32 px-2 py-2" title="Delivery estimates for each recorded active package"><div className="space-y-1">{activePackages.length ? activePackages.map((pkg, index) => <span key={pkg.package_id || index} className={`shipping-cell-pill ${pkg.estimated_delivery_at ? "shipping-cell-violet" : "shipping-cell-neutral"}`}>{activePackages.length > 1 ? `Package ${index + 1}: ` : ""}{pkg.estimated_delivery_at ? textDate(pkg.estimated_delivery_at) : "Estimate unavailable"}</span>) : <span className="shipping-cell-pill shipping-cell-neutral">Estimate unavailable</span>}</div></td>;
    if (columnName === "Delivered") return <td key={columnName} className="min-w-36 px-2 py-2" title="Actual delivery time from ShipStation tracking, shown in your local timezone">{latestDelivery?.delivered_at ? <span className="shipping-cell-pill shipping-cell-ok">{textDate(latestDelivery.delivered_at, true)}</span> : <span className="shipping-cell-pill shipping-cell-neutral">{activePackages.length > 0 && activePackages.every(p => shippingDelivered(p.tracking_status)) ? activePackages.some(p => !p.tracking_checked_at && !p.tracking_error) ? "Delivery time not loaded yet" : "Delivery time unavailable" : "Not confirmed"}</span>}<span className="mt-1 block text-[9px] text-dark-text3">{activePackages.filter(pkg => shippingDelivered(pkg.tracking_status)).length} of {activePackages.length} packages</span></td>;
    if (columnName === "Packages") return <td key={columnName} title="Available ShipStation / Shopify source data">{record.package_count
      ? <><span className="shipping-cell-pill shipping-cell-neutral">{record.package_count} {record.package_count === 1 ? "package" : "packages"}</span><span className="mt-0.5 block text-[9px] text-dark-text3">{record.label_count} {record.label_count === 1 ? "label" : "labels"}</span></>
      : <ShippingStatePill value={/label_purchased|shipped/i.test(record.shipment_status || "") ? "Label details unavailable" : "Label data unavailable"} />}</td>;
    if (columnName === "Attention reason") {
      const reasons = attentionReasons.length ? attentionReasons : [blockers[0]?.label || "No recorded attention reason"];
      const issues = summarizeShippingAttention(reasons);
      const movement = latestPackage?.last_movement_at || latestPackage?.accepted_at;
      return <td key={columnName} className="min-w-52 max-w-xs px-2 py-2"><ThemedTooltip content={<div className="space-y-2 break-words text-left">{reasons.map((reason, i) => <p key={i}>{reason}</p>)}</div>}><span tabIndex={0} className="shipping-cell-pill shipping-cell-danger cursor-help focus-visible:outline focus-visible:outline-1 focus-visible:outline-sky-400">{issues[0] || "Reason unavailable"}{issues.length > 1 && <span className="ml-1.5 inline-flex rounded-full bg-red-500/10 px-1.5 py-0.5 text-[10px]" aria-label={`${issues.length - 1} more issues`}>+{issues.length - 1}</span>}</span></ThemedTooltip>{movement && <span className="mt-0.5 block text-[9px] text-dark-text3">Last movement {relative(movement)}</span>}</td>;
    }
    if (columnName === "Blocker or next action") {
      const blocker = attentionReasons[0] || blockers[0]?.label || "";
      const value = record.next_action || "";
      const commit = () => { const nextValue = editingCell?.value ?? value; setEditingCell(null); if (nextValue !== value) void saveCell(cellKey, () => onSaveWork(record, { next_action: nextValue })); };
      return <td key={columnName} onClick={stop} onDoubleClick={event => { stop(event); if (!canEdit) return; setEditingCell({ shipmentId: record.shipment_id, column: columnName, value }); }} className="min-w-56 max-w-xs px-2 py-2">
        {editing ? <input autoFocus maxLength={2000} value={editingCell.value} onChange={event => setEditingCell({ ...editingCell, value: event.target.value })} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setEditingCell(null); }} onBlur={commit} placeholder="Add next action" className="input-field h-8 w-48" /> : <div className={`shipping-cell-note shipping-cell-warning ${editableCellClass}`} title="Double-click to edit the next action">{blockers[0]?.url ? <a href={blockers[0].url} onClick={stop} className="flex items-center gap-1 text-amber-300 hover:underline"><span className="line-clamp-1">{blocker}</span><ExternalLink size={9} className="shrink-0" /></a> : blocker && <span className="line-clamp-1 text-amber-300">{blocker}</span>}<span className="line-clamp-2 text-dark-text2">{savingCell === cellKey ? "Saving…" : value || (blocker ? "Next action needed" : shippingStatusSummary(record))}</span></div>}
      </td>;
    }
    if (columnName === "Owner") {
      return <td key={columnName} onClick={stop} onDoubleClick={event => { stop(event); if (!canEdit) return; setEditingCell({ shipmentId: record.shipment_id, column: columnName, value: "" }); }} className="min-w-44 px-2 py-2">
        {editing ? <div className="flex min-w-40 flex-col gap-1.5" onKeyDown={event => { if (event.key === "Escape") setEditingCell(null); }}><CustomDropdown portal value={String(record.assignee_id ?? "")} onChange={value => void saveCell(`${cellKey}:assignee`, () => onSaveWork(record, { assignee_id: value ? Number(value) : null }))} className="w-36" ariaLabel="Order owner" options={[{ value: "", label: "Unassigned" }, ...users.map(user => ({ value: String(user.id), label: user.name }))]} /><CustomDropdown portal value={record.work_status || "Pending"} onChange={value => void saveCell(`${cellKey}:status`, () => onSaveWork(record, { work_status: value }))} className="w-36" ariaLabel="Order work status" options={STATUS_OPTIONS.map(value => ({ value, label: value }))} /><button type="button" onClick={() => setEditingCell(null)} className="self-start text-[9px] font-bold text-sky-300">Done</button></div> : <div className={`${editableCellClass} flex flex-col items-center gap-1.5`} title="Double-click to edit owner and work status"><ShippingStatePill value={users.find(user => user.id === record.assignee_id)?.name || "Unassigned"} icon={<UserRound size={10} />} /><ShippingStatePill value={savingCell.startsWith(cellKey) ? "Saving..." : record.work_status || "Pending"} /></div>}
      </td>;
    }
    if (columnName === LAST_UPDATED_COLUMN) return <td key={columnName} className="min-w-40 px-2 py-2" title="Most recent source sync or saved change"><span className="shipping-cell-pill shipping-cell-violet">{textDate(record.last_synced_updated, true)}</span><span className="mt-1 block text-[9px] text-dark-text3">{relative(record.last_synced_updated)}</span></td>;
    return null;
  };

  return <div className="shipping-data-table">
    <div role="group" aria-label="Order selection" className="shipping-selection flex flex-wrap items-center gap-2 border-b border-dark-border bg-dark-bg3/60 px-4 py-3 text-xs">
      <span role="status" aria-live="polite" className="shipping-selection-count min-w-[104px] justify-center">{checked.size.toLocaleString()} selected</span>
      <CustomDropdown portal appearance="input" disabled={bulkDisabled} value="" placeholder="Set owner" onChange={value => { if (value) void applyBulk({ assignee_id: value === "none" ? null : Number(value) }); }} className="w-40 max-w-full [&>div:first-child]:h-9" ariaLabel="Set owner for selected orders" options={[{ value: "none", label: "Unassigned" }, ...users.map(user => ({ value: String(user.id), label: user.name }))]} />
      <CustomDropdown portal appearance="input" disabled={bulkDisabled} value="" placeholder="Set status" onChange={value => { if (value) void applyBulk({ work_status: value }); }} className="w-36 max-w-full [&>div:first-child]:h-9" ariaLabel="Set status for selected orders" options={STATUS_OPTIONS.map(value => ({ value, label: value }))} />
      {bulkSaving && <span className="text-[10px] font-semibold text-indigo-500 dark:text-indigo-300">Saving…</span>}
      <button type="button" disabled={bulkDisabled} onClick={() => setChecked(new Set())} className="btn-secondary ml-auto inline-flex h-9 shrink-0 items-center justify-center gap-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"><X size={13} aria-hidden="true" />Clear selection</button>
    </div>
    {saveError && <p role="alert" className="border-b border-red-500/20 bg-red-500/10 px-3 py-2 text-[10px] text-red-300">{saveError}</p>}
    <div ref={scrollRef} className="shipping-table-scroll">
    <ColorableTable id="ShippingTemplateView-2"><table className="shipping-table w-full table-fixed border-separate border-spacing-0 text-center [&_td:not([colspan])]:h-[68px] [&_td]:border-b [&_td]:border-dark-border/60 [&_td:not([colspan])]:!px-3 [&_td:not([colspan])]:!py-2 [&_td]:align-middle [&_td]:!min-w-0 [&_td]:overflow-hidden [&_td>*]:mx-auto [&_td_a]:justify-center [&_td_span.inline-flex]:justify-center" style={{ width: renderedTableWidth }}><colgroup><col style={{ width: SHIPPING_SELECTION_WIDTH }} />{columns.map(column => <col key={column} style={{ width: renderedWidthOf(column) }} />)}</colgroup><thead className="bg-dark-bg2"><tr><th className={`${PRODUCT_TABLE_HEADER_CELL} left-0 z-30`}><input type="checkbox" disabled={!canEdit || bulkSaving} checked={allChecked} onChange={() => setChecked(allChecked ? new Set() : new Set(rows.map(row => row.shipment_id)))} aria-label="Select all orders" className="h-4 w-4 cursor-pointer accent-indigo-600" /></th>{columns.map(column => { const active = sort?.column === column; const SortIcon = sort?.direction === "desc" ? ArrowDown : ArrowUp; const HeaderIcon = SHIPPING_COLUMN_ICONS[column] || Columns3; const colOverride = columnOverrides?.[column]; return <th key={column} onDragOver={event => { if (canEdit && draggingColumn) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }} onDrop={event => { event.preventDefault(); if (canEdit && draggingColumn) onMoveColumn(draggingColumn, column); setDraggingColumn(""); }} className={`${PRODUCT_TABLE_HEADER_CELL} group/header text-center ${draggingColumn === column ? "opacity-50" : ""} ${column === "Order" ? "z-30" : ""}`} style={column === "Order" ? { left: SHIPPING_SELECTION_WIDTH, boxShadow: STICKY_EDGE } : undefined} aria-sort={active ? sort.direction === "asc" ? "ascending" : "descending" : "none"}><div className="flex min-w-0 items-center justify-center gap-1 pr-1">{canEdit && <button type="button" draggable onDragStart={event => { setDraggingColumn(column); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", column); }} onDragEnd={() => setDraggingColumn("")} onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) { event.preventDefault(); const target = columns[columns.indexOf(column) + (event.key === "ArrowLeft" ? -1 : 1)]; if (target) onMoveColumn(column, target); } }} aria-label={`Move ${column} column`} className="shrink-0 cursor-grab text-dark-text3 opacity-40 hover:opacity-100 focus:opacity-100 active:cursor-grabbing"><GripVertical size={12} /></button>}<button type="button" onClick={() => sortBy(column)} className={`${PRODUCT_TABLE_HEADER_PILL} shipping-header-pill min-w-0 max-w-full gap-1.5 overflow-hidden !whitespace-normal text-center transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:hover:border-indigo-500/40 dark:hover:text-indigo-300`} style={colOverride?.color ? { backgroundColor: `${colOverride.color}35`, borderColor: `${colOverride.color}70` } : undefined} title={`Sort by ${column}`}>{colOverride?.emoji ? <span className="inline-flex w-4 h-4 items-center justify-center shrink-0 text-xs leading-none select-none">{colOverride.emoji}</span> : <HeaderIcon size={11} aria-hidden="true" className="shrink-0 text-indigo-500 dark:text-indigo-300" />}<span className="line-clamp-2 whitespace-normal break-words leading-tight">{column}</span>{active && <SortIcon size={10} className="text-indigo-500 dark:text-indigo-300" />}</button></div>{canEdit && <button type="button" draggable={false} role="separator" aria-orientation="vertical" aria-valuemin={60} aria-valuemax={maxWidthOf(column)} aria-valuenow={widthOf(column)} aria-label={`Resize ${column} column`} onPointerDown={event => resizeColumn(event, column)} onClick={event => event.stopPropagation()} onKeyDown={event => { if (["ArrowLeft", "ArrowRight"].includes(event.key)) { event.preventDefault(); const next = { ...draftWidths, [column]: Math.max(60, Math.min(maxWidthOf(column), widthOf(column) + (event.key === "ArrowLeft" ? -10 : 10))) }; setDraftWidths(next); onColumnWidthsChange(next); } }} className="absolute right-0 top-0 z-40 h-full w-2 touch-none cursor-col-resize border-r border-indigo-400/30 hover:bg-indigo-400/20 focus:bg-indigo-400/20" />}</th>; })}</tr></thead><tbody>{displayedRows.map(record => <tr key={record.shipment_id} tabIndex={0} onClick={() => onOpen(record, sortedRows)} onKeyDown={event => { if (event.key === "Enter") onOpen(record, sortedRows); }} className="cursor-pointer border-b border-dark-border/50 text-[11px] transition-colors last:border-0 hover:bg-sky-500/[0.05] focus:outline-none focus:ring-1 focus:ring-inset focus:ring-sky-500 h-10"><td className="sticky left-0 z-10 bg-dark-bg2" onClick={event => event.stopPropagation()}><input type="checkbox" disabled={!canEdit || bulkSaving} checked={checked.has(record.shipment_id)} onChange={() => toggleRow(record.shipment_id)} aria-label={`Select order ${record.order_number}`} className="h-4 w-4 cursor-pointer accent-indigo-600" /></td>{columns.map(column => wrapCellTd(renderCell(record, column), column))}</tr>)}{!rows.length && <tr><td colSpan={columns.length + 1} className="px-4 py-14 text-center"><Clock3 size={22} className="mx-auto text-dark-text3" /><p className="mt-2 text-xs font-semibold text-dark-text2">{queue === "label_created" ? "No labels are waiting for carrier acceptance" : "No orders match this view"}</p><p className="mt-1 text-[10px] text-dark-text3">{queue === "label_created" ? "Once ShipStation reports a carrier scan, the order moves to In transit." : "Change the search or filters to see other orders."}</p></td></tr>}</tbody></table></ColorableTable>
    </div>
    <ProductTablePagination page={tablePage} totalPages={pageCount} pageSize={50} totalCount={rows.length} noun="orders" onPageChange={setTablePage} />
  </div>;
}

export function ShippingTemplateView({ pageId, title, embedded = false }: { pageId: string; title: string; embedded?: boolean }) {
  const [data, setData] = useState<CustomPageShippingData | null>(null);
  const [queue, setQueue] = useState<QueueView>("all");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [visibleShipmentIds, setVisibleShipmentIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [tableFiltersTarget, setTableFiltersTarget] = useState<HTMLDivElement | null>(null);
  const [store, setStore] = useState("");
  const [carrier, setCarrier] = useState("");
  const [status, setStatus] = useState("");
  const [dueFilter, setDueFilter] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [analyticsWindow, setAnalyticsWindow] = useState(0);
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState<CustomPageShippingRecord | null>(null);
  const [navRows, setNavRows] = useState<CustomPageShippingRecord[]>([]);
  const navIndex = selected ? navRows.findIndex(record => record.shipment_id === selected.shipment_id) : -1;
  const [workspace, setWorkspace] = useState<ShippingWorkspace>(DEFAULT_WORKSPACE);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [customizationSaving, setCustomizationSaving] = useState(false);
  const [addColumnOpen, setAddColumnOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [draggedColumn, setDraggedColumn] = useState("");
  const columnsMenuRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef(workspace);
  const dataRef = useRef(data);
  const activePageId = useRef(pageId);
  const dataRequestVersion = useRef(0);
  const snapshotRequestVersion = useRef(0);
  const [trackingRequests, setTrackingRequests] = useState(0);
  const syncSeconds = Number(workspace.shipping_sync_interval_seconds ?? 60);
  workspaceRef.current = workspace;
  dataRef.current = data;
  activePageId.current = pageId;

  const load = useCallback(async (refresh = false, silent = false) => {
    const requestVersion = dataRequestVersion.current;
    const snapshotVersion = ++snapshotRequestVersion.current;
    if (!silent) setLoading(true);
    if (refresh && !silent) setRefreshing(true);
    if (!silent) setError("");
    try {
      const result = await api.customPageShipping.getData(pageId, refresh, "", refresh && !silent);
      if (activePageId.current !== pageId || requestVersion !== dataRequestVersion.current || snapshotVersion !== snapshotRequestVersion.current) return;
      setData(result);
      setSelected(current => current ? result.records.find(row => row.shipment_id === current.shipment_id || row.member_ids?.includes(current.shipment_id)) || current : null);
      setNavRows(current => {
        if (!current.length) return current;
        const byId = new Map(result.records.map(record => [record.shipment_id, record]));
        return current.map(row => byId.get(row.shipment_id) || row);
      });
      setError("");
    } catch (reason: any) {
      if (activePageId.current !== pageId || requestVersion !== dataRequestVersion.current || snapshotVersion !== snapshotRequestVersion.current) return;
      const message = String(reason?.message || "");
      setError(/failed to fetch|networkerror|network request failed/i.test(message) ? "Shipping could not reach the server to refresh." : message || "Shipping data could not be loaded.");
    } finally { if (activePageId.current === pageId) { setLoading(false); setRefreshing(false); } }
  }, [pageId]);

  const refreshVisibleTracking = async () => {
    if (!data?.can_edit || data.sync_job?.paused || !visibleShipmentIds.length || trackingRequests) return;
    setTrackingRequests(count => count + 1);
    const requestVersion = ++dataRequestVersion.current;
    try {
      const result = await api.customPageShipping.refreshTracking(pageId, visibleShipmentIds);
      if (activePageId.current !== pageId || requestVersion !== dataRequestVersion.current) return;
      dataRequestVersion.current += 1;
      setData(result);
      setSelected(current => current ? result.records.find(row => row.shipment_id === current.shipment_id || row.member_ids?.includes(current.shipment_id)) || current : null);
      setError("");
    } catch (reason: any) {
      if (activePageId.current === pageId && requestVersion === dataRequestVersion.current) setError(reason?.message || "Tracking refresh failed; saved data kept.");
    } finally { setTrackingRequests(count => count - 1); }
  };

  const [syncControlBusy, setSyncControlBusy] = useState(false);
  const [syncScheduleSaving, setSyncScheduleSaving] = useState(false);
  const controlSync = async (action: "start" | "stop") => {
    if (syncControlBusy || data?.sync_job?.status === "stopping") return;
    setSyncControlBusy(true);
    try {
      await api.customPageShipping.controlSync(pageId, action);
      if (activePageId.current !== pageId) return;
      // Read after the action: its response can predate a concurrent tracking update.
      dataRequestVersion.current += 1;
      await load(false, true);
    } catch (reason: any) {
      if (activePageId.current === pageId) setError(reason?.message || "Could not update synchronization.");
    } finally { setSyncControlBusy(false); }
  };

  useEffect(() => {
    void load();
    void api.customPages.listReachOutUsers().then(result => setUsers(result.users || [])).catch(() => setUsers([]));
    void api.customPages.getWorkspace(pageId).then(result => {
      const config = result.config || {};
      setWorkspace({
        ...config,
        tabs_by_source: config.tabs_by_source && typeof config.tabs_by_source === "object" ? config.tabs_by_source : {},
        color_rules_by_source: config.color_rules_by_source && typeof config.color_rules_by_source === "object" ? config.color_rules_by_source : {},
        modal_fields_by_source: config.modal_fields_by_source && typeof config.modal_fields_by_source === "object" ? config.modal_fields_by_source : {},
        modal_field_sizes_by_source: config.modal_field_sizes_by_source && typeof config.modal_field_sizes_by_source === "object" ? config.modal_field_sizes_by_source : {},
        reach_out_user_ids: Array.isArray(config.reach_out_user_ids) ? config.reach_out_user_ids.map(Number).filter(Number.isSafeInteger) : [],
        shipping_columns: Array.isArray(config.shipping_columns) ? config.shipping_columns : [],
        column_overrides: config.column_overrides || (() => { try { const raw = localStorage.getItem(`custom-page:${pageId}:column-overrides`); return raw ? JSON.parse(raw) : {}; } catch { return {}; } })(),
      } as ShippingWorkspace);
    }).catch(() => setWorkspace(DEFAULT_WORKSPACE));
  }, [load, pageId]);


  useEffect(() => {
    if (!data?.syncing && !trackingRequests) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(false, true); }, data?.records.length ? 10_000 : 2_000);
    return () => window.clearInterval(timer);
  }, [data?.syncing, Boolean(data?.records.length), trackingRequests, load]);







  const stores = useMemo(() => Array.from(new Set([...(data?.coverage || []).map(item => item.store_name || item.store_id), ...(data?.records || []).map(record => record.store_name || record.store_id)].filter(Boolean))).sort(), [data]);
  const carriers = useMemo(() => Array.from(new Set((data?.records || []).flatMap(record => [record.carrier, ...record.packages.map(p => p.carrier_code)]).filter(Boolean))).sort(), [data]);
  const statuses = useMemo(() => Array.from(new Set([...(data?.records || []).flatMap(record => [record.work_status, record.shipment_status, record.latest_tracking_status, ...record.packages.map(p => p.tracking_status)]), ...STATUS_OPTIONS].filter(Boolean))).sort(), [data]);
  const normalizedSearch = search.trim().toLocaleLowerCase();
  useEffect(() => {
    const term = search.trim();
    if (!/^[#A-Za-z0-9_-]{3,80}$/.test(term)) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.customPageShipping.getData(pageId, false, term).then(() => {
        if (!cancelled) {
          // Historical lookup may take longer than a tracking refresh. Re-read
          // the saved facts instead of applying that older lookup snapshot.
          dataRequestVersion.current += 1;
          void load(false, true);
        }
      }).catch(reason => { if (!cancelled) setError(reason?.message || "Historical lookup failed; cached data retained."); });
    }, 700);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [load, pageId, search]);

  const searchIndex = useMemo(() => new Map((data?.records || []).map(record => [record.shipment_id, [record.order_number, record.shipment_id, record.store_name, record.store_id, record.shipment_status, record.work_status, record.payment_status, record.next_action, record.note, ...(record.source_notes || []), record.carrier, record.service, ...(record.attention_reasons || []), ...(record.blockers || []).flatMap(blocker => [blocker.label, blocker.notes, blocker.source_tab]), ...Object.values(record.custom_values || {}), ...(record.items || []).flatMap(item => [item.sku, item.name]), ...(record.packages || []).flatMap(pkg => [pkg.tracking_number, pkg.tracking_status, pkg.carrier_code, pkg.service_code])].join(" ").toLocaleLowerCase()])), [data?.records]);
  const activeDateRange = analyticsWindow > 0 ? shippingDateRange(analyticsWindow) : { startDate: dateFrom, endDate: dateTo };
  const filteredRecords = useMemo(() => (data?.records || []).filter(record => {
    if (normalizedSearch) {
      const orderSearch = normalizedSearch.replace(/^#/, "");
      if (/^\d+$/.test(orderSearch)) {
        const exactOrder = String(record.order_number || "").trim().replace(/^#/, "").toLocaleLowerCase() === orderSearch;
        const exactTracking = !normalizedSearch.startsWith("#") && record.packages.some(pkg => String(pkg.tracking_number || "").trim().toLocaleLowerCase() === normalizedSearch);
        if (!exactOrder && !exactTracking) return false;
      } else if (!searchIndex.get(record.shipment_id)?.includes(normalizedSearch)) return false;
    }
    if (store && (record.store_name || record.store_id) !== store) return false;
    if (carrier && record.carrier !== carrier && !record.packages.some(p => p.carrier_code === carrier)) return false;
    if (status && record.work_status !== status && record.shipment_status !== status && record.latest_tracking_status !== status && !record.packages.some(p => p.tracking_status === status)) return false;
    if (dueFilter && record.due_state !== dueFilter) return false;
    if (!shippingDateMatches(record.created_at, activeDateRange.startDate, activeDateRange.endDate)) return false;
    return true;
  }), [carrier, data?.records, activeDateRange.startDate, activeDateRange.endDate, dueFilter, normalizedSearch, searchIndex, status, store]);

  const shippingSummary = useMemo(() => {
    const counts: Record<string, number> = { all: filteredRecords.length };
    for (const record of filteredRecords) {
      for (const id of new Set(record.queues || [record.queue])) counts[id] = (counts[id] || 0) + 1;
    }
    return { counts };
  }, [filteredRecords]);

  const rows = useMemo(() => filteredRecords.filter(record => queue === "all" || (record.queues || [record.queue]).includes(queue as Queue)), [filteredRecords, queue]);

  const allColumns = useMemo(() => [...FIXED_COLUMNS, ...workspace.shipping_columns.map(column => column.name)], [workspace.shipping_columns]);
  const customizationDefinition = useMemo(() => shippingCustomizationDefinition(pageId, title, allColumns), [allColumns, pageId, title]);
  const dashboardConfig = useMemo(() => mergeDashboardCustomization(customizationDefinition, workspace.dashboard), [customizationDefinition, workspace.dashboard]);
  const tools = { ...dashboardConfig.tools, ...(dashboardConfig.tools_by_tab?.[queue] || {}) };
  const effectiveVisibleColumnsByTab = useMemo(() => {
    const customNames = workspace.shipping_columns.map(column => column.name);
    return Object.fromEntries(SHIPPING_TABS.map(tab => {
      const defaults = [...(DEFAULT_COLUMNS_BY_TAB[tab.id] || DEFAULT_COLUMNS_BY_TAB.all), ...customNames];
      const configured = workspace.dashboard?.visible_columns_by_tab?.[tab.id];
      const legacy = Boolean(configured?.length && LEGACY_FIXED_COLUMNS.every(column => configured.includes(column)) && !configured.some(column => !LEGACY_FIXED_COLUMNS.includes(column) && !customNames.includes(column)));
      const previousDefaults = PREVIOUS_COLUMNS_BY_TAB[tab.id] || [];
      const savedFixedColumns = configured?.filter(column => !customNames.includes(column));
      const previousDefault = savedFixedColumns?.length === previousDefaults.length && savedFixedColumns.every((column, index) => column === previousDefaults[index]);
      return [tab.id, (configured === undefined || legacy || previousDefault ? defaults : configured).filter(column => allColumns.includes(column))];
    }));
  }, [allColumns, workspace.dashboard?.visible_columns_by_tab, workspace.shipping_columns]);
  const visibleColumns = effectiveVisibleColumnsByTab[queue] || [];
  const shownTabs = useMemo(() => {
    const tabs = SHIPPING_TABS.filter(tab => tab.id === "sync" || tab.id === "connection" || !dashboardConfig.hidden_tabs.includes(tab.id));
    if (!dashboardConfig.tab_order?.length) return tabs;
    const orderMap = new Map(dashboardConfig.tab_order.map((key, idx) => [key, idx]));
    const dataTabs = tabs.filter(t => t.id !== "sync" && t.id !== "connection");
    const utilityTabs = tabs.filter(t => t.id === "sync" || t.id === "connection");
    dataTabs.sort((a, b) => {
      const idxA = orderMap.has(a.id) ? orderMap.get(a.id)! : 999;
      const idxB = orderMap.has(b.id) ? orderMap.get(b.id)! : 999;
      return idxA - idxB;
    });
    return [...dataTabs, ...utilityTabs];
  }, [dashboardConfig.hidden_tabs, dashboardConfig.tab_order]);
  const inPanel = useWorkspaceSubtabs(shownTabs.map(tab => ({ key: tab.id, label: dashboardConfig.tab_labels?.[tab.id] || tab.label })), queue, key => { setSelected(null); setQueue(key as QueueView); });
  const operationalView = queue !== "sync" && queue !== "connection";
  const allowedReachOutUsers = workspace.reach_out_user_ids.length ? users.filter(user => workspace.reach_out_user_ids.includes(user.id)) : users;

  const saveWorkspace = useCallback(async (next: ShippingWorkspace) => {
    const current = workspaceRef.current;
    const columns = [...current.shipping_columns, ...next.shipping_columns].filter((column, index, all) => all.findIndex(candidate => candidate.id === column.id) === index);
    const safeNext = {
      ...current,
      ...next,
      shipping_columns: columns,
      column_overrides: next.column_overrides !== undefined ? next.column_overrides : current.column_overrides,
      tabs_by_source: { ...current.tabs_by_source, ...next.tabs_by_source },
      color_rules_by_source: { ...current.color_rules_by_source, ...next.color_rules_by_source },
      modal_fields_by_source: { ...current.modal_fields_by_source, ...next.modal_fields_by_source },
      modal_field_sizes_by_source: { ...current.modal_field_sizes_by_source, ...next.modal_field_sizes_by_source },
    };
    workspaceRef.current = safeNext;
    const result = await api.customPages.saveWorkspace(pageId, safeNext);
    const saved = { ...safeNext, ...(result.config || {}) } as ShippingWorkspace;
    workspaceRef.current = saved;
    setWorkspace(saved);
    window.dispatchEvent(new Event("tdo:custom-pages-changed"));
  }, [pageId]);

  const saveSyncSchedule = async (value: string) => {
    if (!data?.can_edit || syncScheduleSaving || !SYNC_SCHEDULE_OPTIONS.some(option => option.value === value)) return;
    setSyncScheduleSaving(true);
    try {
      await saveWorkspace({ ...workspaceRef.current, shipping_sync_interval_seconds: Number(value) });
    } catch (reason: any) {
      setError(reason?.message || "Sync schedule could not be saved.");
    } finally {
      setSyncScheduleSaving(false);
    }
  };

  const saveVisibleColumns = useCallback((columns: string[]) => {
    const nextDashboard = {
      ...dashboardConfig,
      visible_columns_by_tab: { ...(dashboardConfig.visible_columns_by_tab || {}), [queue]: columns },
      pinned_columns_by_tab: { ...(dashboardConfig.pinned_columns_by_tab || {}), [queue]: (dashboardConfig.pinned_columns_by_tab?.[queue] || []).filter(column => columns.includes(column)) },
    };
    void saveWorkspace({ ...workspaceRef.current, dashboard: nextDashboard }).catch(reason => setError(reason?.message || "Column preferences could not be saved."));
  }, [dashboardConfig, queue, saveWorkspace]);

  const moveVisibleColumn = (from: string, to: string) => {
    if (!from || from === to || !visibleColumns.includes(from) || !visibleColumns.includes(to)) return;
    const next = [...visibleColumns];
    const fromIndex = next.indexOf(from);
    const toIndex = next.indexOf(to);
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    saveVisibleColumns(next);
  };

  const saveColumnWidths = (widths: Record<string, number>) => {
    const current = workspaceRef.current;
    void saveWorkspace({ ...current, shipping_column_widths_by_tab: { ...current.shipping_column_widths_by_tab, [queue]: widths } }).catch(reason => setError(reason?.message || "Column widths could not be saved."));
  };

  const updateColumnOverride = useCallback((column: string, patch: { emoji?: string | null; color?: string | null }) => {
    const currentOverrides = workspaceRef.current.column_overrides || {};
    const current = currentOverrides[column] || {};
    const nextItem = { ...current };
    if ("emoji" in patch) {
      if (patch.emoji) nextItem.emoji = patch.emoji;
      else delete nextItem.emoji;
    }
    if ("color" in patch) {
      if (patch.color) nextItem.color = patch.color;
      else delete nextItem.color;
    }
    const nextOverrides = { ...currentOverrides };
    if (Object.keys(nextItem).length > 0) nextOverrides[column] = nextItem;
    else delete nextOverrides[column];

    try {
      localStorage.setItem(`custom-page:${pageId}:column-overrides`, JSON.stringify(nextOverrides));
    } catch { }

    void saveWorkspace({ ...workspaceRef.current, column_overrides: nextOverrides }).catch(() => { });
  }, [pageId, saveWorkspace]);


  const applyReportingWindow = (days: number) => {
    const range = shippingDateRange(days);
    setAnalyticsWindow(days); setDateFrom(range.startDate); setDateTo(range.endDate);
  };

  const addCustomColumn = useCallback(async (column: Omit<ShippingCustomColumn, "id">) => {
    const normalized = column.name.trim().toLocaleLowerCase();
    if (!normalized || [...FIXED_COLUMNS, ...workspace.shipping_columns.map(item => item.name)].some(name => name.toLocaleLowerCase() === normalized)) throw new Error("Use a unique column name.");
    const nextColumn = { ...column, id: `shipping-column-${Date.now().toString(36)}` };
    const visibleByTab = { ...(workspace.dashboard?.visible_columns_by_tab || {}) };
    SHIPPING_TABS.filter(tab => tab.id !== "sync" && tab.id !== "connection").forEach(tab => {
      const current = visibleByTab[tab.id] || [...(DEFAULT_COLUMNS_BY_TAB[tab.id] || DEFAULT_COLUMNS_BY_TAB.all), ...workspace.shipping_columns.map(item => item.name)];
      visibleByTab[tab.id] = [...current, nextColumn.name];
    });
    await saveWorkspace({ ...workspace, shipping_columns: [...workspace.shipping_columns, nextColumn], dashboard: { ...(workspace.dashboard || {}), visible_columns_by_tab: visibleByTab } });
  }, [saveWorkspace, workspace]);

  const saveCustomValue = useCallback(async (shipmentId: string, column: ShippingCustomColumn, value: string) => {
    await api.customPages.saveRowContent(pageId, { source_key: "shipping", row_id: shipmentId, content_id: column.id, content_kind: "shipping_column", value: { value } });
    const updatedAt = new Date().toISOString();
    setData(current => current ? { ...current, records: current.records.map(record => record.shipment_id === shipmentId ? { ...record, last_synced_updated: updatedAt, custom_values: { ...(record.custom_values || {}), [column.id]: value } } : record) } : current);
    setSelected(current => current?.shipment_id === shipmentId ? { ...current, last_synced_updated: updatedAt, custom_values: { ...(current.custom_values || {}), [column.id]: value } } : current);
  }, [pageId]);

  const patchRecord = (shipmentId: string, patch: Partial<CustomPageShippingRecord>) => {
    setData(current => current ? { ...current, records: current.records.map(record => record.shipment_id === shipmentId ? { ...record, ...patch } : record) } : current);
    setSelected(current => current?.shipment_id === shipmentId ? { ...current, ...patch } : current);
  };

  const saveInlineWork = useCallback(async (record: CustomPageShippingRecord, patch: Partial<Pick<CustomPageShippingRecord, "assignee_id" | "work_status" | "next_action" | "note">>) => {
    const result = await api.customPageShipping.saveWork(pageId, record.work_record_id || record.shipment_id, {
      assignee_id: patch.assignee_id !== undefined ? patch.assignee_id : record.assignee_id,
      work_status: patch.work_status !== undefined ? patch.work_status : record.work_status,
      note: patch.note !== undefined ? patch.note : record.note,
      expected_version: record.work_version || "",
      next_action: patch.next_action !== undefined ? patch.next_action : record.next_action,
    });
    patchRecord(record.shipment_id, { ...result, work_updated_at: result.updated_at, work_version: result.updated_at, last_synced_updated: result.updated_at });
  }, [pageId]);

  const selectedTagRecordKey = selected?.work_record_id || selected?.shipment_id || "";
  const selectedTagRecordName = selected ? `Order ${selected.order_number || selected.shipment_id}` : "Shipping order";
  const loadSelectedTagCatalog = useCallback(() => {
    if (!selectedTagRecordKey) return Promise.reject(new Error("Select a shipping order to load tags."));
    return api.customPages.getTagCatalog(pageId, undefined, selectedTagRecordKey, selectedTagRecordName);
  }, [pageId, selectedTagRecordKey, selectedTagRecordName]);
  const saveSelectedTagCatalog = useCallback((
    categories: Array<{ name: string; tags: string[] }>,
    selectedTags: string[],
    previousCategoryNames: string[],
  ) => {
    if (!selectedTagRecordKey) return Promise.reject(new Error("Select a shipping order to save tags."));
    return api.customPages.saveTagCatalog(pageId, {
      categories,
      previous_category_names: previousCategoryNames,
      record_key: selectedTagRecordKey,
      record_name: selectedTagRecordName,
      selected_tags: selectedTags,
    }).then(result => {
      patchRecord(selectedTagRecordKey, { last_synced_updated: new Date().toISOString() });
      return result;
    });
  }, [pageId, selectedTagRecordKey, selectedTagRecordName]);
  const loadSelectedContent = useCallback(async () => {
    if (!selectedTagRecordKey) return { items: {} };
    try { return await api.customPages.getRowContent(pageId, "shipping", selectedTagRecordKey); }
    catch { return { items: {} }; }
  }, [pageId, selectedTagRecordKey]);
  const saveSelectedContent = useCallback(async (content: { id: string; kind: string }, value: Record<string, any>) => {
    if (!selectedTagRecordKey) return;
    await api.customPages.saveRowContent(pageId, { source_key: "shipping", row_id: selectedTagRecordKey, content_id: content.id, content_kind: content.kind, value });
    patchRecord(selectedTagRecordKey, { last_synced_updated: new Date().toISOString() });
  }, [pageId, selectedTagRecordKey]);

  const shippingInfoCards = useMemo(() => {
    if (!selected) return [];
    return createShippingInfoCards(selected, Boolean(data?.can_edit), saveInlineWork);
  }, [selected, data?.can_edit, saveInlineWork]);

  if (loading && !data) return <ShippingLoadingView title={title} embedded={embedded} />;

  return <div className={`shipping-workspace flex min-h-0 w-full min-w-0 flex-1 flex-col bg-dark-bg ${embedded ? "p-3" : "p-4 lg:p-6"}`}>
    <div className="shipping-workspace-content flex w-full min-w-0 flex-1 flex-col gap-4">
      <Filters
        className="shipping-filters"
        queryTarget={tableFiltersTarget}
        title={dashboardConfig.general.display_name || title}
        description={dashboardConfig.general.description || "Orders, packages and actual carrier movement in one place"}
        identityIcon={<span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-sky-500/20 bg-sky-500/10 text-sky-600 dark:text-sky-400"><Truck size={20} /></span>}
        updatedAt={data?.last_success_at}
        primaryActions={<>
          <CustomDropdown portal ariaLabel="Shipping sync schedule" value={String(syncSeconds)} onChange={value => { void saveSyncSchedule(value); }} disabled={!data?.can_edit || syncScheduleSaving} className="w-56 [&>div:first-child]:h-9" options={SYNC_SCHEDULE_OPTIONS} />
          {operationalView && data?.can_edit && <button type="button" className="btn-secondary" disabled={!visibleShipmentIds.length || Boolean(trackingRequests) || Boolean(data.sync_job?.paused)} onClick={() => void refreshVisibleTracking()}>
            {trackingRequests ? "Refreshing tracking…" : "Refresh tracking"}
          </button>}
        </>}
        period={operationalView ? { value: analyticsWindow, options: REPORTING_WINDOWS, label: "Analytics", onChange: applyReportingWindow } : undefined}
        dateRange={operationalView ? { ...activeDateRange, onChange: (start, end) => { setDateFrom(start); setDateTo(end); setAnalyticsWindow(0); } } : undefined}
        columnsMenu={operationalView && tools.columns && data?.can_edit ? {
          columns: allColumns,
          visibleColumns,
          onToggleColumn: column => saveVisibleColumns(visibleColumns.includes(column) ? visibleColumns.filter(item => item !== column) : [...visibleColumns, column]),
          onShowAll: () => saveVisibleColumns(allColumns),
          onReorder: (source, target) => moveVisibleColumn(source, target),
          columnOverrides: workspace.column_overrides,
          onUpdateOverride: updateColumnOverride,
          onAddColumn: () => setAddColumnOpen(true),
          canAddColumn: true,
        } : undefined}

        onRefresh={() => data?.can_edit ? controlSync(data.syncing ? "stop" : "start") : load(false)}
        refreshing={refreshing || syncControlBusy}
        refreshDisabled={syncControlBusy || data?.sync_job?.status === "stopping" || (refreshing && !data?.syncing) || (Boolean(data?.syncing) && !data?.can_edit)}
        refreshIcon={data?.syncing && data.can_edit && !syncControlBusy && data.sync_job?.status !== "stopping" ? <Square size={13} fill="currentColor" aria-hidden="true" /> : undefined}
        refreshLabel={data?.sync_job?.status === "stopping" ? "Stopping sync..." : syncControlBusy ? "Updating sync..." : data?.syncing ? data.can_edit ? "Stop sync" : "Syncing..." : refreshing ? "Refreshing..." : data?.sync_job?.paused ? "Resume sync" : "Refresh"}
        onCustomize={!embedded && data?.can_edit ? () => setCustomizeOpen(true) : undefined}
        customizing={customizationSaving}
        search={operationalView && tools.search ? { value: search, onChange: setSearch, placeholder: "Search order, SKU or tracking" } : undefined}
        filterControls={operationalView && tools.filter ? <>
          <CustomDropdown portal ariaLabel="Due status" value={dueFilter} onChange={setDueFilter} className="w-48 [&>div:first-child]:h-9" options={[{ value: "", label: "All due states" }, ...["due_today", "overdue", "upcoming", "date_unavailable", "timezone_unavailable"].map(value => ({ value, label: shippingDueLabel(value) }))]} />
          <CustomDropdown portal ariaLabel="Store" value={store} onChange={setStore} className="w-52 [&>div:first-child]:h-9" rows={8} options={[{ value: "", label: "All stores" }, ...stores.map(value => ({ value, label: value }))]} />
          <CustomDropdown portal ariaLabel="Carrier" value={carrier} onChange={setCarrier} className="w-40 [&>div:first-child]:h-9" searchable options={[{ value: "", label: "All carriers" }, ...carriers.map(value => ({ value, label: value }))]} />
          <CustomDropdown portal ariaLabel="Shipping status" value={status} onChange={setStatus} className="w-40 [&>div:first-child]:h-9" options={[{ value: "", label: "All statuses" }, ...statuses.map(value => ({ value, label: value }))]} />
        </> : undefined}
        hasActiveFilters={Boolean(search || store || carrier || status || dueFilter || dateFrom || dateTo)}
        onClearFilters={() => { setSearch(""); setStore(""); setCarrier(""); setStatus(""); setDueFilter(""); setDateFrom(""); setDateTo(""); setAnalyticsWindow(0); }}
      />

      {(error || data?.warning || data?.sync_job?.error) && <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-[11px] text-amber-200"><AlertTriangle size={14} className="mt-0.5 shrink-0" /><span>{error || data?.warning || data?.sync_job?.error}</span></div>}

      {!inPanel && <nav className="shipping-view-tabs" aria-label="Shipping sections">{shownTabs.map(tab => {
        const count = tab.id === "sync" || tab.id === "connection" ? null : shippingSummary.counts[tab.id] || 0;
        const Icon = QUEUES.find(item => item.id === tab.id)?.icon || (tab.id === "sync" ? RefreshCw : tab.id === "connection" ? Settings2 : ClipboardList);
        return <button key={tab.id} type="button" aria-current={queue === tab.id ? "page" : undefined} onClick={() => { setSelected(null); setQueue(tab.id as QueueView); }} className={`shipping-tab shipping-queue-${tab.id} ${queue === tab.id ? "active" : ""}`}><Icon size={15} aria-hidden="true" /><span>{dashboardConfig.tab_labels[tab.id] || tab.label}</span>{count !== null && <span className="shipping-tab-count">{count.toLocaleString()}</span>}</button>;
      })}</nav>}

      {operationalView && <>
        <div className="shipping-kpis" aria-label="Shipping queue summary">{QUEUES.filter(item => shownTabs.some(tab => tab.id === item.id)).map(item => {
          const Icon = item.icon;
          return <button key={item.id} type="button" className={`shipping-kpi shipping-queue-${item.id} ${queue === item.id ? "active" : ""}`} aria-pressed={queue === item.id} onClick={() => { setSelected(null); setQueue(item.id); }}><span className="shipping-kpi-head"><span>{dashboardConfig.tab_labels[item.id] || item.label}</span><i aria-hidden="true"><Icon size={15} /></i></span><strong>{(shippingSummary.counts[item.id] || 0).toLocaleString()}</strong><span className="shipping-kpi-description">{item.description}</span></button>;
        })}</div>
        <div ref={setTableFiltersTarget} />
        <section className="shipping-panel rounded-xl border border-dark-border bg-dark-bg2" aria-label="Shipping orders">
          {tools.table && <ShippingDataTable key={queue} columnWidths={workspace.shipping_column_widths_by_tab?.[queue] || EMPTY_COLUMN_WIDTHS} onColumnWidthsChange={saveColumnWidths} onMoveColumn={moveVisibleColumn} rows={rows} columns={visibleColumns} customColumns={workspace.shipping_columns} users={users} queue={queue} onOpen={(record, visibleRows) => { setNavRows(visibleRows); setSelected(record); }} onSaveCustom={saveCustomValue} onSaveWork={saveInlineWork} columnOverrides={workspace.column_overrides || {}} canEdit={Boolean(data?.can_edit)} onVisibleShipmentsChange={setVisibleShipmentIds} />}
        </section>
      </>}
      {queue === "sync" && <div className="flex-1 overflow-auto"><React.Suspense fallback={shippingPanelFallback}><CustomPageConnections managedSource={{ onRefresh: async () => { await load(true); }, description: "ShipStation shipping data follows the sync schedule selected above. Use Refresh to request the latest orders, labels, packages and carrier movement now." }} mode="sync" pageId={pageId} sourceType="database" columns={allColumns.map(name => ({ name }))} sources={[]} allowedKinds={["api"]} onDataChanged={() => void load(true)} /></React.Suspense></div>}
      {queue === "connection" && data && <div className="flex-1 overflow-auto"><ShippingConnectionDetails data={data} refreshSeconds={syncSeconds} refreshing={refreshing} onRefresh={() => { void load(true); }} /></div>}
    </div>

    {selected && <React.Suspense fallback={shippingPanelFallback}><CustomPageRecordModal
      pageId={pageId}
      sourceKey="shipping"
      templateType="shipping"
      contextLabel={title}
      recordTitle={`Order ${selected.order_number || selected.shipment_id}`}
      rowPosition={navIndex >= 0 ? navIndex + 1 : undefined}
      rowCount={navRows.length || undefined}
      onPreviousRow={navIndex > 0 ? () => setSelected(navRows[navIndex - 1]) : undefined}
      onNextRow={navIndex >= 0 && navIndex < navRows.length - 1 ? () => setSelected(navRows[navIndex + 1]) : undefined}
      row={{ _row_id: selectedTagRecordKey, "Order Number": selected.order_number, "Ship-by Date": selected.ship_by_date, "Shipping Status": selected.shipment_status, Carrier: selected.carrier, Service: selected.service, [LAST_UPDATED_COLUMN]: selected.last_synced_updated, ...Object.fromEntries(workspace.shipping_columns.map(column => [column.name, selected.custom_values?.[column.id] ?? column.default_value ?? ""])) }}
      rows={rows.map(record => ({ _row_id: record.shipment_id, "Order Number": record.order_number }))}
      headers={["Order Number", "Ship-by Date", "Shipping Status", "Carrier", "Service", LAST_UPDATED_COLUMN, ...workspace.shipping_columns.map(column => column.name)]}
      tabs={workspace.tabs_by_source.shipping || []}
      columnColorRules={workspace.color_rules_by_source.shipping || {}}
      canEdit={Boolean(data?.can_edit)}
      canConfigure={Boolean(data?.can_edit)}
      readOnlyHeaders={[LAST_UPDATED_COLUMN]}
      collectionStyle
      onClose={() => setSelected(null)}
      onSaveField={async (header, value) => { const column = workspace.shipping_columns.find(item => item.name === header); if (column) await saveCustomValue(selected.shipment_id, column, value); }}
      onTabsChange={tabs => saveWorkspace({ ...workspaceRef.current, tabs_by_source: { ...workspaceRef.current.tabs_by_source, shipping: tabs } })}
      onAddColumn={(name, type, options) => addCustomColumn({ name, type, options, default_value: "" })}
      onColumnColorRulesChange={rules => saveWorkspace({ ...workspaceRef.current, color_rules_by_source: { ...workspaceRef.current.color_rules_by_source, shipping: rules } })}
      loadContent={loadSelectedContent}
      loadTagCatalog={loadSelectedTagCatalog}
      saveTagCatalog={saveSelectedTagCatalog}
      saveStoredContent={saveSelectedContent}
      reachOutUsers={allowedReachOutUsers}
      workStatusConfig={{
        value: selected.work_status || "Pending",
        options: STATUS_OPTIONS,
        removableOptions: [],
        canEdit: Boolean(data?.can_edit),
        onChange: async value => { await saveInlineWork(selected, { work_status: value }); },
      }}
      infoCards={shippingInfoCards}
      overviewContent={(_openTab, layout) => <ShippingInfoOverview items={shippingInfoCards} layout={layout} />}
    /></React.Suspense>}
    <AddShippingColumnModal open={addColumnOpen} onClose={() => setAddColumnOpen(false)} onCreate={addCustomColumn} />
    {!embedded && customizeOpen && <React.Suspense fallback={shippingPanelFallback}><DashboardCustomizationModal
      open={customizeOpen}
      config={{ ...dashboardConfig, visible_columns_by_tab: { ...dashboardConfig.visible_columns_by_tab, ...effectiveVisibleColumnsByTab } }}
      definition={customizationDefinition}
      saving={customizationSaving}
      availableTabs={SHIPPING_TABS.map(tab => ({ key: tab.id, label: tab.label }))}
      availableColumns={allColumns}
      availableColumnsByTab={Object.fromEntries(SHIPPING_TABS.map(tab => [tab.id, allColumns]))}
      initialVisibleColumns={allColumns}
      defaultFilterColumns={["Store", "Carrier", "Status", "Ship by"]}
      reachOutUsers={users.map(user => ({ ...user, email: user.email || "" }))}
      reachOutUserIds={workspace.reach_out_user_ids}
      templateId="shipping"
      templateOptions={[{ id: "shipping", label: "Shipping", description: "ShipStation shipping operations" }]}
      dataSourceLabel="ShipStation API"
      onClose={() => setCustomizeOpen(false)}
      onSave={async (config, reachOutUserIds) => { setCustomizationSaving(true); try { await saveWorkspace({ ...workspace, dashboard: config, reach_out_user_ids: reachOutUserIds || workspace.reach_out_user_ids }); setCustomizeOpen(false); } finally { setCustomizationSaving(false); } }}
      onReset={async () => { setCustomizationSaving(true); try { await saveWorkspace({ ...workspace, dashboard: customizationDefinition.defaultConfig, reach_out_user_ids: [] }); } finally { setCustomizationSaving(false); } }}
    /></React.Suspense>}
  </div>;
}
