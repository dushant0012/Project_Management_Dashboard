import { useSearchParams } from "react-router-dom";
import { createPortal } from "react-dom";
import { PanelTitle } from "../products/PanelTitle";
/*
 * The five bot-health pages in the Audit ("Google health") layout. Inventory, Customer Service,
 * Product Listings and Returns Health (HealthDashboard) and Products › Product Sync (ProductSyncTab)
 * all draw this one component, so they look and behave the same and only their data differs.
 * The pieces and classes are AuditPage's (template E, tm-* in template.css): header pills with
 * search, bell, page switch and the main button; KPI tiles that filter; a category rail with
 * quick filters; a Sheet / Board panel; and Health checks where the audit has its
 * Connection page. Read-only: the bots do the work, these pages show where they are behind.
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  AlertTriangle, AlignLeft, Banknote, BellOff, Check, ChevronDown, ChevronRight, ChevronsLeft, Flag as FlagIcon, ChevronsRight, CircleAlert, CircleCheck, Clock3, Copy, ExternalLink, Eye,
  FileSpreadsheet, FileWarning, Plus, Hammer, Hourglass, LayoutGrid, ListTodo, MailX, Package, PackagePlus, PackageSearch, PanelRightOpen,
  Bot, List, RefreshCw, RotateCcw, Sheet, ShieldAlert, ShieldCheck, SlidersHorizontal, SquareKanban, Trash2, TriangleAlert, UserRound, Users, Wrench, X, type LucideIcon,
} from "lucide-react";
import { DropPanel } from "../task_management/DropPanel";
import { useNestedSubtabs, useWorkspaceSubtabs } from "../../lib/workspaceSubtabs";
import "../task_management/template.css";
import "./health.css";
import ColorableTable from "../table/ColorableTable";
import { useMasterColumns } from "../table/useMasterColumns";
import { MasterFilterBarMount, MasterRowFilterMarker } from "../table/MasterTableFilters";
import { CustomCell as MasterColumnCell } from "../panelColumns/PanelColumnControls";
import { PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";
import { OrdersToolbarContext } from "../orders/OrdersToolbar";
import { ChoiceMenu, NoticeToast, SearchBox, SubtaskChip, ViewSwitch, useNotice } from "../task_management/ui";
import { AddSubtaskButton, CardSubtasks, NewItemBox, SubtaskAdder, SubtaskLine, checklist, nameKey, type ChecklistItem } from "../task_template/views/checklist";
import { NO_SIGNALS, SignalsButton, useSignals, type SignalStore, type Signals } from "../task_template/views/signals";
import { Glance, type GlanceProps } from "../audit_template/customize/Glance";
import "../audit_template/auditHeader.css";
import { useAuditSurface } from "../../lib/auditDesign";
import { AUDIT_STATUS_ORDER, AUDIT_STATUS_STYLE } from "./auditHealthModel";

/** An item's signals button (only items with the sheet's own key take signals). */
function ItemSignals({ item, store, subtasks, report }: { item: HubItem; store?: SignalStore; subtasks?: HubSubtasks; report: (error: string | null) => void }) {
  if (item.audit) {
    const { id, signals = NO_SIGNALS } = item.audit;
    return <SignalsButton name={item.title} value={signals} canEdit={Boolean(subtasks?.canEdit && subtasks.onAuditSignals)}
      onChange={next => void subtasks?.onAuditSignals?.(id, next, signals).then(report)} />;
  }
  if (!store?.ready || !item.key) return null;
  const key = item.key;
  return <SignalsButton name={item.title} value={store.get(key)} canEdit={store.canEdit} onChange={next => void store.change(key, next).then(report)} />;
}
import { BellMenu, type BellSection } from "../task_management/NotificationBell";
import { RowMenu, type MenuItem } from "../task_management/RowMenu";
import { BoardAddButton, BoardDeleteButton, BoardEditButton } from "../task_management/BoardActionButtons";
import { BoardArrows, useRevealBoardColumn } from "../task_management/BoardArrows";
import { AddGroupColumn } from "../task_management/BoardChips";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { InlineRename } from "../task_management/popup/parts";
import HealthDetailModal, { type HealthDetailRecord } from "./HealthDetailModal";
import { HEALTH_DETAIL_PAGES } from "../../store/merchandisingApi";
import type { AuditBoardGroup, HealthAuditStatus, HealthDetail, HealthLevel, HealthStatus, HealthTone } from "../../types/opsHealth";

// ---------------------------------------------------------------- the data every page maps into
export interface HubColumn { key: string; title: string; hint: string; ok: string; tone: HealthTone; auditStatus?: HealthAuditStatus; auditGroup?: string; color?: string; addedToBoard?: boolean }
export interface HubItem {
  id: string; level: HealthLevel; column: string; title: string; tag: string | null; age: string; what: string;
  tags: { text: string; tone: HealthTone }[]; detail: HealthDetail;
  /** The sheet's own ID for the item; its subtasks are saved under it (pages without subtasks leave it out). */
  key?: string;
  /** The row's value in every column of the sheet (shown in the Sheet view when the model has sheetHeads) and what the facet dropdowns filter by. */
  cells?: string[]; facets?: Record<string, string>;
  /** When the team renamed the item here: the name the sheet gives it (⋯ › Use the sheet's name). */
  sheetTitle?: string;
  /** When the team set the item's level here: the level the sheet gives it (dropdown › Use the sheet's level). */
  sheetLevel?: HealthLevel;
  /** Message cards: never a name clash (a check may share a message's title; renaming one skips the check). */
  ignoreNameClash?: boolean;
  /** Product Sync: a style's issue opens that product, as its card always did; the details stay in the row menu. */
  openProduct?: () => void;
  /** The row menu's entry for openProduct, when it opens something else (an email, a campaign); default "Open product". */
  openLabel?: string;
  audit?: { id: number; position?: number; status: HealthAuditStatus; labels: Record<HealthAuditStatus, string>; signals?: Signals; priority?: string; category?: string };
}
/** Subtasks on the items, from the page (HealthDashboard): lists by item key; onChange saves one item's
 *  whole list and resolves to null or to why it failed. Pages without subtasks (Product Sync) pass none. */
export interface HubSubtasks {
  lists: Record<string, ChecklistItem[]>; canEdit: boolean; onChange: (key: string, next: ChecklistItem[]) => Promise<string | null>;
  /** Rename an item on the dashboard (the sheet keeps its name); "" goes back to the sheet's. */
  onRename?: (key: string, title: string) => Promise<string | null>;
  /** + on a board column: add an item of the team's own to that column; and delete one ("manual:" keys only). */
  onAdd?: (column: HubColumn, title: string) => Promise<string | null>;
  onAddGroup?: (name: string, color?: string) => Promise<AuditBoardGroup>;
  onRemoveColumn?: (column: HubColumn) => Promise<string | null>;
  onRemove?: (item: HubItem) => Promise<string | null>;
  /** The level dropdown, as Task Management's priority: set it on the dashboard; "" goes back to the sheet's. */
  onLevel?: (key: string, level: HealthLevel | "") => Promise<string | null>;
  onAuditStatus?: (id: number, status: HealthAuditStatus) => Promise<string | null>;
  onAuditSignals?: (id: number, next: Signals, previous: Signals) => Promise<string | null>;
  onAuditPriority?: (id: number, priority: string) => Promise<string | null>;
}
export interface HubCheck { id: string; name: string; status: HealthStatus; value: string; limit: string; area: string; todo: string; detail: HealthDetail }
/** A list beside the health checks: sources not watched, returns by stage, channels, issue types. */
export interface HubSection { title: string; chips: { text: string; tone: HealthTone }[] }
export interface HubModel {
  /** The sheet's column titles: the Sheet view shows these (with each item's cells) instead of the usual columns. */
  sheetHeads?: string[];
  /** The sheet's own dropdown lists by column title: those cells are edited with a dropdown. */
  sheetOptions?: Record<string, string[]>;
  nativeColumnCount?: number;
  overall: HealthLevel; headline: string; summary: string;
  nums: { value: string; label: string; color?: string }[];
  /** Card title for the numbers when they carry colours (drawn as bars); "At a glance" otherwise. */
  glanceTitle?: string;
  bots: { ok: boolean; text: string }[];
  columns: HubColumn[]; items: HubItem[]; checks: HubCheck[];
  sections: HubSection[];
  checksNote: string;
}

type View = "sheet" | "board";
type Page = "items" | "checks";
type Flag = "bad" | "warn";
type Quick = { level: Set<HealthLevel>; flag: Set<Flag> };
type Open = { records: HealthDetailRecord[]; index: number };

const LEVELS: HealthLevel[] = ["RED", "YELLOW", "OK"];
const STATUSES: HealthStatus[] = ["RED", "YELLOW", "OK", "SNOOZED"];
// The audit's status colours (template E ASTAT).
const LEVEL: Record<HealthLevel, { label: string; color: string; Icon: LucideIcon }> = {
  RED: { label: "Urgent", color: "#E5484D", Icon: CircleAlert },
  YELLOW: { label: "Watch", color: "#F5A524", Icon: TriangleAlert },
  OK: { label: "On track", color: "#17A34A", Icon: CircleCheck },
};
const STATUS: Record<HealthStatus, { label: string; color: string; Icon: LucideIcon }> = {
  ...LEVEL, OK: { label: "Clear", color: "#17A34A", Icon: CircleCheck }, SNOOZED: { label: "Snoozed", color: "#8A93A3", Icon: BellOff },
};
// The audit's category colours, by the tone each board column carries.
const TONE: Record<HealthTone, string> = { bad: "#E5484D", warn: "#F59E0B", info: "#3B82F6", good: "#10B981", neutral: "#64748B", muted: "#8A93A3" };
const FLAG: Record<Flag, string> = { bad: "Red", warn: "Amber" };
const COLUMN_ICON: Record<string, LucideIcon> = {
  manager: UserRound, needs_you: UserRound, staff: Users, money: Banknote, system: Wrench, watching: Eye, not_updated: FileWarning,
  no_file: MailX, current: CircleCheck, missing: PackageSearch, quiet: Hourglass, recent: PackagePlus, permanent: Hammer, cleared: CircleCheck,
};
const TONE_ICON: Record<HealthTone, LucideIcon> = { bad: CircleAlert, warn: TriangleAlert, info: Wrench, good: CircleCheck, neutral: Eye, muted: Eye };

const iconOf = (column: HubColumn) => COLUMN_ICON[column.key] ?? TONE_ICON[column.tone];
const tone = (color: string, name = "--c") => ({ [name]: color }) as CSSProperties;
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
const emptyQuick = (): Quick => ({ level: new Set(), flag: new Set() });
const sameSet = <T,>(a: Set<T>, b: Set<T>) => a.size === b.size && [...a].every(value => b.has(value));
const hasTone = (item: HubItem, flag: Flag) => item.tags.some(tag => tag.tone === flag);
const plural = (word: string) => (word.endsWith("s") ? word : `${word}s`).toLowerCase();
const rank = (status: HealthStatus) => STATUSES.indexOf(status);
const onEnter = (run: () => void) => (event: { key: string; target: EventTarget; currentTarget: EventTarget; preventDefault: () => void }) => {
  if (event.target !== event.currentTarget) return; // a control inside the row or card (menu, subtasks) keeps its own keys
  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); run(); }
};

function useNow(everyMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

function updatedText(at: string | Date, now: number) {
  const minutes = Math.max(0, Math.round((now - new Date(at).getTime()) / 60_000));
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`;
}

// ---------------------------------------------------------------- small pieces
function LevelPill({ level }: { level: HealthLevel }) {
  const s = LEVEL[level];
  return <span className="tm-spill" style={tone(s.color)}><s.Icon size={13} aria-hidden />{s.label}</span>;
}
/** The level as a dropdown, as Task Management's priority, for people who can edit; otherwise the plain pill.
 *  After a change it also offers the sheet's own level back. */
function LevelPicker({ item, onPick, onAuditStatus }: { item: HubItem; onPick?: (item: HubItem, level: HealthLevel | "") => void;
  onAuditStatus?: (id: number, status: HealthAuditStatus) => void }) {
  if (item.audit) {
    const { id, status, labels } = item.audit;
    const pill = (value: HealthAuditStatus) => <span className="tm-spill" style={tone(AUDIT_STATUS_STYLE[value].color)}>{labels[value]}</span>;
    return onAuditStatus ? (
      <span className="inline-flex" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
        <ChoiceMenu caret={false} label={`Status of ${item.title}`} value={status} options={AUDIT_STATUS_ORDER}
          onPick={value => { if (value !== status) onAuditStatus(id, value); }} render={pill} />
      </span>
    ) : pill(status);
  }
  if (!onPick || !item.key) return <LevelPill level={item.level} />;
  const options: (HealthLevel | "")[] = item.sheetLevel ? [...LEVELS, ""] : [...LEVELS];
  return (
    <span className="inline-flex" title={item.sheetLevel ? `Set on the dashboard. The sheet says ${LEVEL[item.sheetLevel].label}.` : undefined}
      onClick={stop} onPointerDown={stop} onKeyDown={stop}>
      <ChoiceMenu caret={false} label={`Level of ${item.title}`} value={item.level} options={options} onPick={level => onPick(item, level)}
        render={level => (level ? <LevelPill level={level} /> : <span className="tm-srcopt"><RotateCcw size={13} aria-hidden />Use the sheet's level ({LEVEL[item.sheetLevel ?? "OK"].label})</span>)} />
    </span>
  );
}
const PRIORITIES = ["Critical", "High", "Medium", "Low"];
const PRIORITY_COLOR: Record<string, string> = { Critical: "#E2445C", High: "#FDAB3D", Medium: "#579BFC", Low: "#A0A3B1" };
/** An audit check's priority, changed from its card as on the Audit Template board. */
function PriorityPicker({ item, subtasks, report }: { item: HubItem; subtasks?: HubSubtasks; report: (error: string | null) => void }) {
  if (!item.audit?.priority && !(subtasks?.canEdit && subtasks.onAuditPriority)) return null;
  const { id, priority = "" } = item.audit!;
  const pill = (value: string) => value
    ? <span className="tm-ppill" style={tone(PRIORITY_COLOR[value] ?? "#A0A3B1")}><FlagIcon size={12} aria-hidden />{value}</span>
    : <span className="tm-dchip empty">Set priority</span>;
  if (!subtasks?.canEdit || !subtasks.onAuditPriority) return pill(priority);
  return (
    <span className="inline-flex" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
      <ChoiceMenu caret={false} label={`Priority of ${item.title}`} value={priority} options={PRIORITIES} render={pill}
        onPick={value => { if (value !== priority) void subtasks.onAuditPriority!(id, value).then(report); }} />
    </span>
  );
}
function StatusPill({ status }: { status: HealthStatus }) {
  const s = STATUS[status];
  return <span className="tm-spill" style={tone(s.color)}><s.Icon size={13} aria-hidden />{s.label}</span>;
}
function ColumnChip({ column }: { column?: HubColumn }) {
  if (!column) return <span className="tm-muted">—</span>;
  const Icon = iconOf(column);
  return <span className="tm-gchip" style={tone(column.color ?? TONE[column.tone])} title={column.hint}><Icon size={13} aria-hidden />{column.title}</span>;
}
function AgeChip({ item }: { item: HubItem }) {
  return <span className={`tm-dchip ${item.level === "RED" ? "late" : ""}`} title={`Age: ${item.age}`}><Clock3 size={12} aria-hidden />{item.age || "—"}</span>;
}
function TagChips({ tags }: { tags: HubItem["tags"] }) {
  if (!tags.length) return <span className="tm-muted">—</span>;
  return (
    <span className="oh-tags">
      {tags.map((item, index) => <span key={`${index}:${item.text}`} className="oh-tag" data-tone={item.tone} title={item.text}>
        {item.tone === "good" && <Check size={11} aria-hidden />}{item.text}
      </span>)}
    </span>
  );
}
function Muted({ children }: { children?: ReactNode }) {
  return <span className="tm-muted">{children ?? "—"}</span>;
}
/** A Sheet cell edited in place: click, type, Enter (or leave the box) to save it to the sheet; Escape cancels. A column with a dropdown in the sheet gets that dropdown. */
function EditableCell({ label, value, options, onSave }: { label: string; value: string; options?: string[]; onSave: (value: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [shown, setShown] = useState(value);
  const [draft, setDraft] = useState(value);
  useEffect(() => setShown(value), [value]);
  const commit = (next: string) => { setEditing(false); if (next !== shown) { setShown(next); onSave(next); } };
  if (editing) {
    return options?.length
      ? <select autoFocus aria-label={label} value={shown} className="oh-editbox" onChange={event => commit(event.target.value)} onBlur={() => setEditing(false)} onKeyDown={event => { if (event.key === "Escape") setEditing(false); }}>
        <option value="">—</option>{[...new Set([shown, ...options].filter(Boolean))].map(option => <option key={option} value={option}>{option}</option>)}
      </select>
      : <input autoFocus aria-label={label} value={draft} className="oh-editbox" onChange={event => setDraft(event.target.value)} onBlur={() => commit(draft)}
        onKeyDown={event => { if (event.key === "Enter") commit(draft); else if (event.key === "Escape") setEditing(false); }} />;
  }
  return <button type="button" className="oh-editcell" title="Click to edit" aria-label={`Edit ${label}`} onClick={() => { setDraft(shown); setEditing(true); }}>
    {shown ? <span className="tm-clamp">{shown}</span> : <span className="tm-muted">—</span>}
  </button>;
}
/** A blank line at the bottom of a sheet-backed Sheet view: type into any cells, then Enter (or move away) and the row is added to the sheet. */
function NewSheetRow({ heads, extra, prefill = {}, onSubmit }: { heads: string[]; extra: number; prefill?: Record<string, string>; onSubmit: (values: Record<string, string>) => Promise<boolean> }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const typed = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()));
    if (busy || !Object.keys(typed).length) return;
    setBusy(true);
    try { if (await onSubmit({ ...prefill, ...typed })) setValues({}); } finally { setBusy(false); }
  };
  return (
    <tr className="oh-newrow" onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) void send(); }}>
      <td className="c"><span className="tm-muted">{busy ? "Adding…" : "+ New"}</span></td>
      {heads.map(head => <td key={head} className="tm-hlong">
        <input className="oh-newcell" aria-label={`New row: ${head}`} placeholder={prefill[head] ?? ""} disabled={busy} value={values[head] ?? ""} onChange={event => setValues(previous => ({ ...previous, [head]: event.target.value }))}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void send(); } }} />
      </td>)}
      <td colSpan={extra} />
    </tr>
  );
}
function BotsCard({ bots }: { bots: HubModel["bots"] }) {
  if (!bots.length) return null;
  return (
    <section className="tm-qf oh-bots" aria-label="Bots">
      <div className="tm-qfh"><b>Bots</b></div>
      <ul>
        {bots.map(bot => <li key={bot.text} style={tone(bot.ok ? LEVEL.OK.color : LEVEL.RED.color)}>
          <span className="oh-sdot" aria-hidden /><span className="sr-only">{bot.ok ? "On time:" : "Late:"}</span>{bot.text}
        </li>)}
      </ul>
    </section>
  );
}

// Hubs under a workspace header that fill the rest of the screen: the page never scrolls, only the board / table inside it.
const FIT_KINDS = new Set(["pick-desk", "vendor-tracker", "incoming-batch", "missing-items", "listing-queue", "vendor-coverage", "product-listing", "verified-sources", "ads-campaigns", "ads-adsets", "ads-ads", "ads-live-conversions", "ads-order-tracking", "shipstation-exceptions", "seo-issues", "seo-pages", "seo-sitemaps", "seo-enhancements", "google-listing-health"]);

// ---------------------------------------------------------------- page
export default function HealthHub({ kind, title, model, sheet, fetchedAt, tagLabel, refreshing, onRefresh, warning, embedded = false, checksExtra, headerActions, subtasks, controlsInBand = false, hideTitle = false, hideRefresh = false, hideSearch = false, filtersSlot, externalSearch, toolbarExtra, hideBuiltinFilters = false, hideKpis = false, facets = [], nestedUnder, categoriesInPanel = true, onEditCell, onAddRow, bare = false, signals, sameBoard, viewKey }: {
  /** The page above already shows the title / a Refresh button (Ads Department): this hub draws neither. */
  hideTitle?: boolean; hideRefresh?: boolean;
  /** The page already has its own search box / filter dropdowns: the hub draws no search, and shows them under its summary tiles. */
  hideSearch?: boolean; filtersSlot?: ReactNode;
  /** The page owns the search text (its filters apply to the items it passes): the hub's search box edits it. */
  externalSearch?: { value: string; onChange: (value: string) => void; placeholder: string };
  /** Page filters drawn in the board toolbar after Quick filters; hideBuiltinFilters drops the hub's own Level / Audit status / tag / Bots menus. */
  toolbarExtra?: ReactNode; hideBuiltinFilters?: boolean;
  /** The page shows its own summary (charts…): no KPI tiles row. */
  hideKpis?: boolean;
  /** Dropdowns built from the items' own `facets` (Store, Type, Owner…): the options are whatever the data holds, so they grow as rows are added. */
  facets?: string[];
  /** The page's own sub-tab (workspace panel) these categories hang under: the panel shows the page's tabs and, beneath the open one, this hub's categories. */
  nestedUnder?: string;
  /** false: the categories stay in the toolbar's Category menu instead of the workspace panel (the page lists its own tabs there). */
  categoriesInPanel?: boolean;
  /** The Sheet view's cells are editable and saved to the sheet: resolves to null or to why it failed. */
  onEditCell?: (item: HubItem, header: string, value: string) => Promise<string | null>;
  /** Adds a row to the sheet (the toolbar's Add row button). */
  onAddRow?: (values?: Record<string, string>) => Promise<string | null>;
  /** Inside a workspace: the search / switches / Refresh sit in the workspace's own header row beside its title, and this page draws no title of its own. */
  controlsInBand?: boolean;
  /** Extra buttons beside Refresh (Inventory Health: Access control). */
  headerActions?: ReactNode;
  /** Saved item actions and subtasks shared by Board cards and Sheet rows. */
  subtasks?: HubSubtasks;
  /** Keys the table colours, the bell's "seen" list and the view per page. */
  kind: string;
  title: string;
  model: HubModel;
  /** The sheet the page reads; left out where the page has none to show (Pick Desk). */
  sheet?: { name: string; url?: string | null };
  fetchedAt: string | Date | null;
  /** What a card's tag is on this page: Store, Channel, Vendor. */
  tagLabel: string;
  refreshing: boolean;
  onRefresh: () => void;
  warning?: string | null;
  /** Inside a page that already pads and scrolls its tabs (Returns, Products): the hub flows with it. */
  embedded?: boolean;
  /** More under the health checks table (Product Sync: Recent sweeps). */
  checksExtra?: ReactNode;
  /** Just the board inside a page's own card: no page header, no KPI row, no source or Bots filters, the footer says only "N of M items", and the hub flows with its parent (no oh-fill / in-ws). */
  bare?: boolean;
  /** A signal store from the page, used instead of the hub's own (which then fetches nothing). */
  signals?: SignalStore;
  /** Cards from several boards in one column (Email, All sources): a same-named card only clashes when this says both are on one board. */
  sameBoard?: (a: HubItem, b: HubItem) => boolean;
  /** When set, the Sheet/Board choice is remembered in localStorage["tdo.ops-health.<viewKey>.view.v1"]. */
  viewKey?: string;
}) {
  const [params, setParams] = useSearchParams();
  useAuditSurface();
  const rootRef = useRef<HTMLDivElement>(null);
  const fit = embedded && FIT_KINDS.has(kind);
  const [fillOffset, setFillOffset] = useState<number | null>(null);
  // The hub's height is the screen less what sits above it (the workspace header), measured, so nothing scrolls but the board.
  useLayoutEffect(() => {
    if (!fit) return;
    const measure = () => {
      const top = rootRef.current?.getBoundingClientRect().top;
      if (top !== undefined) setFillOffset(previous => (previous !== null && Math.abs(previous - (Math.round(top) + 4)) < 2 ? previous : Math.round(top) + 4));
    };
    measure();
    window.addEventListener("resize", measure);
    const timer = window.setTimeout(measure, 250);
    return () => { window.removeEventListener("resize", measure); window.clearTimeout(timer); };
  });
  const [pageState, setPage] = useState<Page>("items");
  const page: Page = bare ? "items" : pageState;
  // Every health page opens on its board (owner's call, 18 Nov 2026); Sheet is a click away.
  const viewStorageKey = viewKey ? `tdo.ops-health.${viewKey}.view.v1` : null;
  const [view, setViewState] = useState<View>(() => {
    if (!viewStorageKey) return "board";
    try { return localStorage.getItem(viewStorageKey) === "sheet" ? "sheet" : "board"; } catch { return "board"; }
  });
  const setView = (next: View) => {
    setViewState(next);
    if (!viewStorageKey) return;
    try { localStorage.setItem(viewStorageKey, next); } catch { /* storage unavailable: the choice just isn't remembered */ }
  };
  const [queryState, setQueryState] = useState("");
  const query = externalSearch ? externalSearch.value : queryState;
  const setQuery: (value: string) => void = externalSearch ? externalSearch.onChange : setQueryState;
  const [column, setColumn] = useState("all");
  const [levelF, setLevelF] = useState<HealthLevel | "">("");
  const [auditStatusF, setAuditStatusF] = useState<HealthAuditStatus | "">("");
  const [tagF, setTagF] = useState("");
  const [facetF, setFacetF] = useState<Record<string, string>>({});
  const [quick, setQuick] = useState<Quick>(emptyQuick);
  const [draft, setDraft] = useState<Quick>(emptyQuick);
  const [statusF, setStatusF] = useState<HealthStatus | "all">("all");
  const [areaF, setAreaF] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  const detailKind = HEALTH_DETAIL_PAGES.find(page => page === kind);
  const { notice, show, dismiss } = useNotice();
  const now = useNow(30_000);
  // In a workspace the page draws the one compact title bar (OrdersPage hides its band from lg up); below lg the band
  // is back with the menu button, so the title is not shown twice.
  const toolbar = useContext(OrdersToolbarContext);
  const inWorkspace = Boolean(toolbar);
  const bandTarget = controlsInBand ? toolbar?.target ?? null : null;
  const bandMeta = bandTarget ? toolbar?.metaTarget ?? null : null; // the pills sit beside the workspace's own tab chip
  const needle = query.trim().toLowerCase();

  const columnOf = useMemo(() => new Map(model.columns.map(item => [item.key, item])), [model.columns]);
  const auditColumns = useMemo(() => {
    const options = new Map(model.columns.flatMap(column => column.auditStatus ? [[column.auditStatus, column.title] as const] : []));
    // Statuses on cards without a status column (e.g. checks folded into a store column) are still filterable.
    for (const item of model.items) if (item.audit && !options.has(item.audit.status)) options.set(item.audit.status, item.audit.labels[item.audit.status] ?? item.audit.status);
    return options;
  }, [model.columns, model.items]);
  const counts = useMemo(() => new Map(model.columns.map(item => [item.key, model.items.filter(card => card.column === item.key).length])), [model.columns, model.items]);
  const tags = useMemo(() => [...new Set(model.items.map(item => item.tag).filter((tag): tag is string => Boolean(tag)))].sort(), [model.items]);
  const flags = (["bad", "warn"] as Flag[]).filter(flag => model.items.some(item => hasTone(item, flag)));
  // KPI tiles and quick-filter counts follow the category picked on the left, as on the audit.
  const inColumn = useMemo(() => (column === "all" ? model.items : model.items.filter(item => item.column === column)), [model.items, column]);
  const countIn = (test: (item: HubItem) => boolean) => inColumn.filter(test).length;
  const rows = useMemo(() => model.items.filter(item => {
    if (column !== "all" && item.column !== column) return false;
    if (auditStatusF && item.audit?.status !== auditStatusF) return false;
    if (levelF && (item.audit?.status === "open" || item.level !== levelF)) return false;
    if (tagF && item.tag !== tagF) return false;
    if (facets.some(name => facetF[name] && item.facets?.[name] !== facetF[name])) return false;
    if (quick.level.size && (item.audit?.status === "open" || !quick.level.has(item.level))) return false;
    if (quick.flag.size && ![...quick.flag].some(flag => hasTone(item, flag))) return false;
    if (!needle) return true;
    return [item.title, item.tag, item.what, item.age, columnOf.get(item.column)?.title, ...item.tags.map(tag => tag.text)]
      .some(value => value?.toLowerCase().includes(needle));
  }), [model.items, column, auditStatusF, levelF, tagF, facetF, facets, quick, needle, columnOf]);

  // Urgent first, then watch, clear and snoozed; the sheet's own order inside each.
  const checks = useMemo(() => [...model.checks].sort((a, b) => rank(a.status) - rank(b.status)), [model.checks]);
  const areas = useMemo(() => [...new Set(checks.map(check => check.area))], [checks]);
  const checkRows = useMemo(() => checks.filter(check => (statusF === "all" || check.status === statusF) && (!areaF || check.area === areaF)
    && (!needle || [check.name, check.todo, check.value, check.area].some(value => value.toLowerCase().includes(needle)))), [checks, statusF, areaF, needle]);
  const flagged = checks.filter(check => check.status === "RED" || check.status === "YELLOW").length;
  const clear = checks.length - flagged;
  const flagColor = checks.some(check => check.status === "RED") ? LEVEL.RED.color : flagged ? LEVEL.YELLOW.color : LEVEL.OK.color;
  const total = inColumn.length;
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  const hasTags = tags.length > 0;

  const showItem = (index: number) => setOpen({ records: rows.map(item => ({
    detail: item.detail, context: columnOf.get(item.column)?.title ?? title, itemKey: item.key, audit: Boolean(item.audit),
  })), index });
  const activate = (item: HubItem) => (item.openProduct ? item.openProduct() : showItem(rows.indexOf(item)));
  const showCheck = (list: HubCheck[], index: number) => setOpen({ records: list.map(check => ({
    detail: check.detail, context: `Health check · ${check.area}`, itemKey: `check:${check.id}`,
  })), index });
  const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => show("Copied"), () => show("Couldn't copy", "error"));
  const menuFor = (item: HubItem): MenuItem[] => {
    const menu: MenuItem[] = [{ label: "Open details", icon: <PanelRightOpen size={14} />, onSelect: () => showItem(rows.indexOf(item)) }];
    if (item.openProduct) menu.push({ label: item.openLabel ?? "Open product", icon: <Package size={14} />, onSelect: item.openProduct });
    const link = item.detail.link;
    if (link) menu.push({ label: link.label, icon: <ExternalLink size={14} />, onSelect: () => void window.open(link.url, "_blank", "noopener,noreferrer") });
    menu.push({ label: "Copy name", icon: <Copy size={14} />, onSelect: () => copy(item.title) });
    if (item.sheetTitle && renameItem) {
      menu.push({ label: `Use the sheet's name (${item.sheetTitle.length > 30 ? `${item.sheetTitle.slice(0, 30)}…` : item.sheetTitle})`, icon: <RotateCcw size={14} />, onSelect: () => renameItem(item, "") });
    }
    if (subtasks?.canEdit && subtasks.onRemove && (item.audit || item.key)) {
      menu.push({ separator: true }, { label: "Delete", icon: <Trash2 size={14} />, danger: true, onSelect: () => setRemoving(item) });
    }
    return menu;
  };
  const [removing, setRemoving] = useState<HubItem | null>(null);
  const checkNameAvailable = (columnKey: string, title: string, except?: HubItem) => {
    const name = nameKey(title);
    if (!name || !model.items.some(item => item.column === columnKey && item.id !== except?.id && !item.ignoreNameClash && nameKey(item.title) === name && (!except || !sameBoard || sameBoard(item, except)))) return true;
    show(`A check named "${title}" already exists in this column.`, "error");
    return false;
  };
  const addItem = !model.sheetHeads && subtasks?.onAdd && subtasks.canEdit
    ? async (column: HubColumn, title: string) => {
      if (!checkNameAvailable(column.key, title)) return false;
      const error = await subtasks.onAdd!(column, title);
      if (error) show(error, "error");
      return !error;
    }
    : undefined;
  // Subtasks: the page saves them; a failed save says why, and a deletion can be undone.
  const listsNow = useRef(subtasks?.lists);
  listsNow.current = subtasks?.lists;
  const changeSubtasks = (item: HubItem, next: ChecklistItem[]) => {
    const key = item.key;
    if (!subtasks || !key) return;
    const report = (error: string | null) => { if (error) show(error, "error"); };
    const gone = checklist.removed(subtasks.lists[key] ?? [], next);
    void subtasks.onChange(key, next).then(report);
    if (gone) show("Subtask deleted", "ok", { label: "Undo", run: () => void subtasks.onChange(key, checklist.restore(listsNow.current?.[key] ?? [], gone)).then(report) });
  };
  const toggleLevel = (level: HealthLevel) => setDraft(prev => { const next = new Set(prev.level); if (next.has(level)) next.delete(level); else next.add(level); return { ...prev, level: next }; });
  const toggleFlag = (flag: Flag) => setDraft(prev => { const next = new Set(prev.flag); if (next.has(flag)) next.delete(flag); else next.add(flag); return { ...prev, flag: next }; });
  const draftChanged = !sameSet(draft.level, quick.level) || !sameSet(draft.flag, quick.flag);
  const quickOn = quick.level.size > 0 || quick.flag.size > 0;
  const anyFilter = column !== "all" || Boolean(auditStatusF || levelF || tagF || query) || quickOn || Object.values(facetF).some(Boolean);
  const editCell = onEditCell ? (item: HubItem, header: string, value: string) => { void onEditCell(item, header, value).then(error => show(error ?? "Saved to the sheet", error ? "error" : "ok")); } : undefined;
  const submitRow = onAddRow ? async (values: Record<string, string>) => {
    const error = await onAddRow(values);
    show(error ?? "Row added to the sheet", error ? "error" : "ok");
    return !error;
  } : undefined;
  const [addingRow, setAddingRow] = useState(false);
  const addRow = onAddRow ? async () => {
    setAddingRow(true);
    try { const error = await onAddRow(); show(error ?? "Row added to the sheet", error ? "error" : "ok"); } finally { setAddingRow(false); }
  } : undefined;
  const facetMenus = facets.map(name => {
    const options = [...new Set(model.items.map(item => item.facets?.[name]).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b));
    if (options.length < 2) return null;
    return <ChoiceMenu key={name} label={name} value={facetF[name] ?? ""} options={["", ...options]} onPick={value => setFacetF(previous => ({ ...previous, [name]: value }))}
      render={value => <span className="tm-srcopt">{value || `All ${plural(name)}`}</span>} />;
  });
  const showAllColumns = useCallback(() => {
    if (embedded && params.has("category")) {
      const next = new URLSearchParams(params);
      next.delete("category");
      setParams(next, { replace: true });
    }
    setColumn("all");
  }, [embedded, params, setParams]);
  useEffect(() => {
    if (column !== "all" && !columnOf.has(column)) showAllColumns();
  }, [column, columnOf, showAllColumns]);
  const reset = () => { showAllColumns(); setLevelF(""); setAuditStatusF(""); setTagF(""); setFacetF({}); setQuery(""); setQuick(emptyQuick()); setDraft(emptyQuick()); };
  const createGroup = subtasks?.canEdit ? subtasks.onAddGroup : undefined;
  const removeColumn = subtasks?.canEdit ? subtasks.onRemoveColumn : undefined;
  const [confirmColumn, setConfirmColumn] = useState<HubColumn | null>(null);
  const [deletingColumn, setDeletingColumn] = useState(false);
  const deleteColumn = async (target: HubColumn) => {
    if (deletingColumn || !removeColumn) return;
    setDeletingColumn(true);
    try {
      const error = await removeColumn(target);
      if (error) { show(error, "error"); return; }
      setConfirmColumn(null);
      show(`${target.title} deleted`);
    } finally {
      setDeletingColumn(false);
    }
  };
  const addGroup = createGroup ? async (name: string, color?: string) => {
    const normalized = name.trim().replace(/\s+/g, " ").toLowerCase();
    if (model.columns.some(column => column.title.trim().replace(/\s+/g, " ").toLowerCase() === normalized)) {
      show("A group already has that name", "error");
      return null;
    }
    try {
      const group = await createGroup(name, color);
      showAllColumns();
      show(`${group.label} added`);
      return group;
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't add the group", "error");
      return null;
    }
  } : undefined;
  const checksFiltered = statusF !== "all" || Boolean(areaF || query);
  const resetChecks = () => { setStatusF("all"); setAreaF(""); setQuery(""); };
  const pickLevel = (level: HealthLevel) => { setPage("items"); setLevelF(page === "items" && levelF === level ? "" : level); };
  // The bell: health checks over their limit right now.
  const bell: BellSection[] = (["RED", "YELLOW"] as const).map(status => ({
    title: status === "RED" ? "Urgent checks" : "Checks to watch",
    items: checks.flatMap((check, index) => (check.status === status ? [{ id: index, label: check.name, note: `Now ${check.value} · flags at ${check.limit}` }] : [])),
  }));
  const renameItem = subtasks?.onRename && subtasks.canEdit
    ? (item: HubItem, title: string) => {
      if (!item.key || (!item.ignoreNameClash && !checkNameAvailable(item.column, title || item.sheetTitle || item.title, item))) return;
      void subtasks.onRename?.(item.key, title).then(error => show(error ?? "Renamed", error ? "error" : "ok"));
    }
    : undefined;
  const levelItem = subtasks?.onLevel && subtasks.canEdit
    ? (item: HubItem, level: HealthLevel | "") => {
      if (!item.key || level === item.level) return;
      void subtasks.onLevel?.(item.key, level).then(error => show(error ?? (level ? `Level set to ${LEVEL[level].label}` : "Back to the sheet's level"), error ? "error" : "ok"));
    }
    : undefined;
  const ownSignals = useSignals(signals ? null : kind === "product-sync" ? "product_sync" : `ops_health:${kind.replace(/-/g, "_")}`);
  const signalStore = signals ?? ownSignals;
  const reportSignal = (error: string | null) => { if (error) show(error, "error"); };
  const changeAuditStatus = subtasks?.canEdit && subtasks.onAuditStatus
    ? (id: number, status: HealthAuditStatus) => {
      const item = model.items.find(card => card.audit?.id === id);
      const destination = model.columns.find(column => column.auditStatus === status);
      if (item && destination && !checkNameAvailable(destination.key, item.title, item)) return;
      void subtasks.onAuditStatus?.(id, status).then(reportSignal);
    }
    : undefined;
  const viewProps = {
    signals: signalStore, onSignalError: reportSignal, onAuditStatus: changeAuditStatus,
    rows, columnOf, counts, hasTags, tagLabel, kind, activate, menuFor, subtasks, onSubtasks: changeSubtasks, onRename: renameItem, onLevel: levelItem,
    // The Sheet's "+ New item" adds to the category picked on the left, or the first column.
    onAdd: addItem, addTo: column === "all" ? model.columns[0] : columnOf.get(column), sheetHeads: model.sheetHeads, sheetOptions: model.sheetOptions, onEditCell: editCell, onNewRow: submitRow,
  };
  const categories = useMemo(() => [
    { key: "all", label: "All items", hint: "Every item on the board", color: "rgb(var(--text2))", Icon: LayoutGrid as LucideIcon, count: model.items.length },
    ...model.columns.map(item => ({ key: item.key, label: item.title, hint: item.hint, color: item.color ?? TONE[item.tone], Icon: iconOf(item), count: counts.get(item.key) ?? 0 })),
  ], [model.columns, model.items.length, counts]);
  // Embedded hubs use a category menu unless the product sidebar accepts nested categories.
  const inPanel = useWorkspaceSubtabs(categories.map(({ key, label, count }) => ({ key, label, count })), page === "items" ? column : undefined,
    key => { setPage("items"); setColumn(key); }, !embedded && !nestedUnder && categoriesInPanel);
  const inNestedPanel = useNestedSubtabs(nestedUnder ?? (embedded ? ({ images: "imageHealth", "product-sync": "productSync", returns: "returns_health" } as Record<string, string>)[kind] ?? null : null), categories, page === "items" ? column : undefined,
    key => { setPage("items"); setColumn(key); });
  const lateBots = model.bots.filter(bot => !bot.ok).length;
  const openRecord = open?.records[open.index];
  const currentAuditItem = openRecord?.audit && model.items.find(item => item.key === openRecord.itemKey);
  const openRecords = open && currentAuditItem
    ? open.records.map((record, index) => index === open.index ? { ...record, detail: currentAuditItem.detail } : record)
    : open?.records;
  useEffect(() => {
    if (openRecord?.audit && !currentAuditItem) setOpen(null);
  }, [openRecord, currentAuditItem]);

  return (
    <div ref={rootRef} data-health-kind={kind} data-fit={fit ? "1" : undefined} style={fit && fillOffset !== null ? { "--oh-fill-offset": `${fillOffset}px` } as CSSProperties : undefined} className={`tm-e tm-page oh-hub oh-head ${embedded ? "embedded" : ""} ${embedded && !bare && inWorkspace ? "in-ws" : ""} ${embedded && !bare ? "oh-fill" : ""} ${bare ? "oh-bare" : ""}`}>
      {!bare && <div className={`tm-top ${bandTarget && bandMeta ? "oh-top-empty" : ""}`}>
        <div className="tm-phead">
          <div>
            {!bandTarget && !hideTitle && <PanelTitle className={`tm-h1 ${inWorkspace ? "max-lg:hidden" : ""}`}>{title}</PanelTitle>}
            {bandMeta ? createPortal(<span className="tm-e oh-bandmeta">            <>
              {sheet && (sheet.url
                ? <a className="tm-lpill place oh-lplace" href={sheet.url} target="_blank" rel="noopener noreferrer" title="Open the sheet">
                  <FileSpreadsheet size={12} aria-hidden />{sheet.name}<ExternalLink size={11} aria-hidden /></a>
                : <span className="tm-lpill place"><FileSpreadsheet size={12} aria-hidden />{sheet.name}</span>)}
              {model.headline && <span className="tm-lpill" title={model.summary}>
                <span className="oh-sdot" style={tone(LEVEL[model.overall].color)} aria-hidden />{model.headline}
              </span>}
              {fetchedAt && <span className="tm-lpill" title={`Read from the sheet ${new Date(fetchedAt).toLocaleString()}`}>
                <Clock3 size={12} aria-hidden />Updated {updatedText(fetchedAt, now)}
              </span>}
            </></span>, bandMeta) :             <p className="tm-lead tm-lead-pills">
              {sheet && (sheet.url
                ? <a className="tm-lpill place oh-lplace" href={sheet.url} target="_blank" rel="noopener noreferrer" title="Open the sheet">
                  <FileSpreadsheet size={12} aria-hidden />{sheet.name}<ExternalLink size={11} aria-hidden /></a>
                : <span className="tm-lpill place"><FileSpreadsheet size={12} aria-hidden />{sheet.name}</span>)}
              {model.headline && <span className="tm-lpill" title={model.summary}>
                <span className="oh-sdot" style={tone(LEVEL[model.overall].color)} aria-hidden />{model.headline}
              </span>}
              {fetchedAt && <span className="tm-lpill" title={`Read from the sheet ${new Date(fetchedAt).toLocaleString()}`}>
                <Clock3 size={12} aria-hidden />Updated {updatedText(fetchedAt, now)}
              </span>}
            </p>}
          </div>
          {bandTarget ? createPortal(<div className="tm-e tm-row oh-bandrow">
            {!hideSearch && <span className="tm-hsearch"><SearchBox value={query} onChange={setQuery} placeholder={externalSearch ? externalSearch.placeholder : page === "items" ? `Search items, ${plural(tagLabel)}, notes…` : "Search health checks…"} /></span>}
            <BellMenu seenKey={`tdo.ops-health.${kind}.bellSeen.v1`} sections={bell} onOpen={index => showCheck(checks, index)} />
            {!fit && model.checks.length > 0 && <ViewSwitch label={`${title} page`} value={page} onChange={setPage} options={[
              { key: "items", label: "Items", icon: <ListTodo size={15} /> },
              { key: "checks", label: "Health checks", icon: <ShieldCheck size={15} /> },
            ]} />}
            {headerActions}
            {!hideRefresh && <button type="button" className="tm-btn tm-cta" disabled={refreshing} aria-busy={refreshing} title="Read the sheet again now" onClick={onRefresh}>
              <RefreshCw size={16} className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden />{refreshing ? "Refreshing…" : "Refresh"}
            </button>}
          </div>, bandTarget) : <div className="tm-row">
            {!hideSearch && <span className="tm-hsearch"><SearchBox value={query} onChange={setQuery} placeholder={externalSearch ? externalSearch.placeholder : page === "items" ? `Search items, ${plural(tagLabel)}, notes…` : "Search health checks…"} /></span>}
            <BellMenu seenKey={`tdo.ops-health.${kind}.bellSeen.v1`} sections={bell} onOpen={index => showCheck(checks, index)} />
            {!fit && model.checks.length > 0 && <ViewSwitch label={`${title} page`} value={page} onChange={setPage} options={[
              { key: "items", label: "Items", icon: <ListTodo size={15} /> },
              { key: "checks", label: "Health checks", icon: <ShieldCheck size={15} /> },
            ]} />}
            {headerActions}
            {!hideRefresh && <button type="button" className="tm-btn tm-cta" disabled={refreshing} aria-busy={refreshing} title="Read the sheet again now" onClick={onRefresh}>
              <RefreshCw size={16} className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden />{refreshing ? "Refreshing…" : "Refresh"}
            </button>}
          </div>}
        </div>
      </div>}

      <div className="tm-scroll tm-hubfix">
        {warning && <div role="status" className="oh-warning"><AlertTriangle size={14} aria-hidden /><span>{warning}</span></div>}
        <div className="tm-hub">
          {/* KPI row: a level shows only those items; Checks flagged opens the health checks */}
          {!hideKpis && !bare && (
          <div className="tm-hkpis">
            <button type="button" className="tm-hk total" style={tone("#64748B")} title="Show every level" onClick={() => { setPage("items"); setLevelF(""); }}>
              <span className="tm-hkl">Total items</span><div className="tm-hkv"><b>{total}</b></div>
            </button>
            {LEVELS.map(level => {
              const s = LEVEL[level];
              const n = countIn(item => item.level === level && item.audit?.status !== "open");
              const on = page === "items" && levelF === level;
              return (
                <button key={level} type="button" aria-pressed={on} className={`tm-hk ${on ? "on" : ""}`} style={tone(s.color)}
                  title={`Show ${s.label.toLowerCase()} items`} onClick={() => pickLevel(level)}>
                  <span className="tm-hkl">{s.label}</span>
                  <div className="tm-hkv"><b>{n}</b><small>{pct(n)}%</small></div>
                  <span className="tm-hki"><s.Icon size={16} aria-hidden /></span>
                </button>
              );
            })}
            <button type="button" aria-pressed={page === "checks"} className={`tm-hk oh-kflag ${page === "checks" ? "on" : ""}`} style={tone(flagColor)}
              title={page === "checks" ? "Back to the items" : "Health checks over their limit: show the health checks"} onClick={() => setPage(page === "checks" ? "items" : "checks")}>
              <span className="tm-hkl">Flagged</span>
              <div className="tm-hkv"><b>{flagged}</b><small>of {checks.length}</small></div>
              <span className="tm-hki">{flagged ? <ShieldAlert size={16} aria-hidden /> : <ShieldCheck size={16} aria-hidden />}</span>
            </button>
            {model.nums.some(num => num.color) ? (
              // Pick Desk: the same card as the audit's "Errors by category": a tinted tile with a bar per section.
              <div className="tm-hk wide" style={tone(LEVEL[model.overall].color)}>
                <span className="tm-hkl">{model.glanceTitle ?? "At a glance"}</span>
                <div className="tm-ebars oh-ebars">
                  {(() => {
                    const max = Math.max(1, ...model.nums.map(num => Number(num.value) || 0));
                    return model.nums.map(num => (
                      <div key={num.label} title={`${num.label}: ${num.value}`}>
                        <em>{num.label}</em>
                        <span style={{ ...tone(num.color ?? "#64748B"), ["--w" as string]: `${Number(num.value) ? Math.max(8, (Number(num.value) / max) * 100) : 0}%` }} />
                        <small>{num.value}</small>
                      </div>
                    ));
                  })()}
                </div>
              </div>
            ) : (
            <div className="tm-hk wide oh-glance" style={tone("#64748B")}>
              <span className="tm-hkl">At a glance</span>
              <dl className="oh-nums">
                {model.nums.map(num => <div key={num.label} title={`${num.label}: ${num.value}`}><dt>{num.label}</dt><dd>{num.value}</dd></div>)}
              </dl>
            </div>
            )}
          </div>
          )}
          {filtersSlot}
          <div className="au-grid">
            <section className="tm-hmain">
              {page === "items" ? <>
                <div className="tm-htools">
                  <ViewSwitch label="View" value={view} onChange={setView} options={[
                    { key: "sheet", label: "Sheet", icon: <Sheet size={15} /> },
                    { key: "board", label: "Board", icon: <SquareKanban size={15} /> },
                  ]} />
                  {!inPanel && !inNestedPanel && <ChoiceMenu label="Category" value={column} options={categories.map(item => item.key)} onPick={setColumn}
                    render={key => {
                      const item = categories.find(entry => entry.key === key) ?? categories[0];
                      return <span className="tm-srcopt au-catopt" style={tone(item.color)} title={item.hint}><item.Icon size={14} aria-hidden />{item.label}<em>{item.count}</em></span>;
                    }} />}
                  <DropPanel label="Quick filters" icon={<SlidersHorizontal size={14} aria-hidden />} badge={quick.level.size + quick.flag.size}
                    onOpenChange={next => { if (next) setDraft({ level: new Set(quick.level), flag: new Set(quick.flag) }); }}>
                    {close => (
                      <section className="tm-qf" aria-label="Quick filters">
                        <div className="tm-qfh"><b>Quick filters</b>
                          {(quickOn || draftChanged) && <button type="button" className="tm-ibtn sm" aria-label="Clear quick filters" title="Clear quick filters"
                            onClick={() => { setQuick(emptyQuick()); setDraft(emptyQuick()); }}><X size={14} /></button>}
                        </div>
                        <div className={`tm-qfc ${flags.length ? "" : "tm-qfc1"}`}>
                          <div>
                            <span className="tm-qft">Level</span>
                            {LEVELS.map(level => <label key={level}><input type="checkbox" checked={draft.level.has(level)} onChange={() => toggleLevel(level)} />{LEVEL[level].label}<em>{countIn(item => item.level === level && item.audit?.status !== "open")}</em></label>)}
                          </div>
                          {flags.length > 0 && <div>
                            <span className="tm-qft">Flags</span>
                            {flags.map(flag => <label key={flag}><input type="checkbox" checked={draft.flag.has(flag)} onChange={() => toggleFlag(flag)} />{FLAG[flag]}<em>{countIn(item => hasTone(item, flag))}</em></label>)}
                          </div>}
                        </div>
                        <button type="button" className="tm-btn sm tm-qfa" disabled={!draftChanged}
                          onClick={() => { setQuick({ level: new Set(draft.level), flag: new Set(draft.flag) }); close(); }}>Apply filters</button>
                      </section>
                    )}
                  </DropPanel>
                  {toolbarExtra}
                  {facetMenus}
                  {!hideBuiltinFilters && <>
                  <ChoiceMenu label="Level" value={levelF} options={["", ...LEVELS] as (HealthLevel | "")[]} onPick={setLevelF}
                    render={level => <span className="tm-srcopt">{level ? LEVEL[level].label : "All levels"}</span>} />
                  {auditColumns.size > 0 && <ChoiceMenu label="Audit status" value={auditStatusF} options={["", ...AUDIT_STATUS_ORDER.filter(status => auditColumns.has(status))] as (HealthAuditStatus | "")[]} onPick={setAuditStatusF}
                    render={status => <span className="tm-srcopt">{status ? auditColumns.get(status) : "All audit statuses"}</span>} />}
                  {!bare && tags.length > 1 && <ChoiceMenu label={tagLabel} value={tagF} options={["", ...tags]} onPick={setTagF}
                    render={tag => <span className="tm-srcopt">{tag || `All ${plural(tagLabel)}`}</span>} />}
                  {!bare && model.bots.length > 0 && <DropPanel label="Bots" icon={<Bot size={14} aria-hidden />} badge={lateBots ? `${lateBots} late` : 0}>
                    {() => <BotsCard bots={model.bots} />}
                  </DropPanel>}
                  </>}
                  {addRow && <button type="button" className="tm-btn ghost sm" disabled={addingRow} aria-busy={addingRow} onClick={() => void addRow()} title="Add a new row to the sheet"><Plus size={14} aria-hidden />{addingRow ? "Adding…" : "Add row"}</button>}
                  <button type="button" className="tm-btn ghost sm tm-hreset" disabled={!anyFilter} onClick={reset}><RotateCcw size={14} aria-hidden />Reset</button>
                </div>
                {/* Board and Sheet always keep their lists, even with nothing in them: an empty column says so itself. */}
                {view === "sheet"
                  ? <ItemsSheet {...viewProps} empty={!inColumn.length
                    ? <div className="oh-allclear"><CircleCheck size={22} aria-hidden /><b>{column === "all" ? "Nothing on the board right now" : columnOf.get(column)?.ok}</b>
                      <span>{column === "all" ? model.summary : columnOf.get(column)?.hint}</span></div>
                    : <div className="tm-empty">No items match these filters. {anyFilter && <button type="button" className="tm-link" onClick={reset}>Reset filters</button>}</div>} />
                  : <div className="tm-hbody oh-boardbody"><ItemsBoard {...viewProps} onAddGroup={addGroup} onDeleteColumn={removeColumn ? setConfirmColumn : undefined}
                    nativeColumnCount={column === "all" ? model.nativeColumnCount : undefined}
                    columns={column === "all" ? model.columns : model.columns.filter(item => item.key === column)} /></div>}
                <div className="tm-hfoot">
                  <span>{rows.length} of {total} items</span>
                  {!bare && <button type="button" className="tm-link" onClick={() => setPage("checks")}>{clear} of {checks.length} health checks are clear</button>}
                </div>
              </> : <>
                <div className="tm-htools">
                  <ChoiceMenu label="Status" value={statusF} options={["all", ...STATUSES] as (HealthStatus | "all")[]} onPick={setStatusF}
                    render={key => {
                      const s = key === "all" ? null : STATUS[key];
                      const Icon = s ? s.Icon : LayoutGrid;
                      const n = s ? checks.filter(check => check.status === key).length : checks.length;
                      return <span className="tm-srcopt au-catopt" style={tone(s ? s.color : "rgb(var(--text2))")}><Icon size={14} aria-hidden />{s ? s.label : "All checks"}<em>{n}</em></span>;
                    }} />
                  {(model.bots.length > 0 || model.sections.length > 0) && <DropPanel label={model.sections.length ? "Bots & lists" : "Bots"} icon={<List size={14} aria-hidden />} badge={lateBots ? `${lateBots} late` : 0}>
                    {() => <div className="oh-droplist">
                      <BotsCard bots={model.bots} />
                      {model.sections.map(section => (
                        <section key={section.title} className="tm-qf oh-sect" aria-label={section.title}>
                          <div className="tm-qfh"><b>{section.title}</b></div>
                          <div className="oh-chips">
                            {section.chips.length ? section.chips.map((chip, index) => <span key={`${index}:${chip.text}`} className="oh-chip">
                              <span className="oh-dot" style={tone(TONE[chip.tone])} aria-hidden />{chip.text}
                            </span>) : <Muted>None</Muted>}
                          </div>
                        </section>
                      ))}
                    </div>}
                  </DropPanel>}
                  {areas.length > 1 && <ChoiceMenu label="Area" value={areaF} options={["", ...areas]} onPick={setAreaF}
                    render={area => <span className="tm-srcopt">{area || "All areas"}</span>} />}
                  <button type="button" className="tm-btn ghost sm tm-hreset" disabled={!checksFiltered} onClick={resetChecks}><RotateCcw size={14} aria-hidden />Reset</button>
                </div>
                <div className="tm-htable oh-checksbody">
                  {checkRows.length ? <ColorableTable id={`OpsHealth-${kind}-checks`}><table className="oh-checks">
                    <thead><tr>
                      {["Status", "Health check", "Now", "Flags at", "Area", "What to do"].map(label => <th key={label} scope="col" className={label === "Health check" || label === "What to do" ? "" : "c"}>
                        <span className={PRODUCT_TABLE_HEADER_PILL}>{label}</span></th>)}
                      <th scope="col" className="c"><span className={PRODUCT_TABLE_HEADER_PILL}>Action</span></th>
                    </tr></thead>
                    <tbody>
                      {checkRows.map((check, index) => (
                        <tr key={check.id} className="tm-row-click" tabIndex={0} onClick={() => showCheck(checkRows, index)} onKeyDown={onEnter(() => showCheck(checkRows, index))}>
                          <td className="c"><StatusPill status={check.status} /></td>
                          <td className="tm-hlong strong" title={check.name}><span className="tm-clamp">{check.name}</span></td>
                          <td className="c"><span className="oh-value" style={tone(STATUS[check.status].color)}>{check.value}</span></td>
                          <td className="c"><Muted>{check.limit}</Muted></td>
                          <td className="c"><span className="tm-dchip">{check.area}</span></td>
                          <td className="tm-hlong" title={check.todo}>{check.todo ? <span className="tm-hbox"><span className="tm-clamp">{check.todo}</span></span> : <Muted />}</td>
                          <td className="w-10" onClick={stop} onKeyDown={stop}><RowMenu label={`Actions for ${check.name}`} items={[
                            { label: "Open details", icon: <PanelRightOpen size={14} />, onSelect: () => showCheck(checkRows, index) },
                            { label: "Copy name", icon: <Copy size={14} />, onSelect: () => copy(check.name) },
                          ]} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table></ColorableTable>
                    : <div className="tm-empty">No health checks match. {checksFiltered && <button type="button" className="tm-link" onClick={resetChecks}>Reset filters</button>}</div>}
                  {checksExtra}
                </div>
                <div className="tm-hfoot">
                  <span>{checkRows.length} of {checks.length} checks · {clear} clear</span>
                  {model.checksNote && <span className="oh-footnote">{model.checksNote}</span>}
                </div>
              </>}
            </section>
          </div>
        </div>
      </div>

      {open && openRecords && (!openRecord?.audit || currentAuditItem) && <HealthDetailModal key={kind} taskBox={kind === "product-listing"} records={openRecords} index={open.index} kind={detailKind} subtasks={subtasks}
        onIndex={index => setOpen(current => current && { ...current, index })} onClose={() => setOpen(null)} />}
      {removing && <ConfirmDialog open title="Delete this item?" size="md" confirmVariant="solid" confirmLabel="Delete" cancelLabel="Keep it"
        detail={removing.audit
          ? <><strong>{removing.title}</strong> will move to the Recycle Bin for this dashboard.</>
          : removing.key?.startsWith("manual:")
            ? <><strong>{removing.title}</strong> and its subtasks{detailKind ? ", file links and tags" : ""} will be deleted from this dashboard.</>
            : <><strong>{removing.title}</strong> will be removed from this dashboard. The source sheet keeps its data.</>}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          setRemoving(null);
          void subtasks?.onRemove?.(removing).then(error => show(error ?? "Item deleted", error ? "error" : "ok"));
        }} />}
      {confirmColumn && <ConfirmDialog open title={`Delete ${confirmColumn.title} column?`} confirmLabel="Delete" cancelLabel="Cancel"
        size="md" confirmVariant="solid" busy={deletingColumn}
        detail="The column and its cards will be removed from this dashboard. Audit checks will move to the Recycle Bin."
        onCancel={() => setConfirmColumn(null)} onConfirm={() => void deleteColumn(confirmColumn)} />}
      <NoticeToast notice={notice} onDismiss={dismiss} />
    </div>
  );
}

type ViewProps = {
  rows: HubItem[]; columnOf: Map<string, HubColumn>; counts: Map<string, number>; hasTags: boolean; tagLabel: string; kind: string;
  activate: (item: HubItem) => void; menuFor: (item: HubItem) => MenuItem[];
  subtasks?: HubSubtasks; onSubtasks: (item: HubItem, next: ChecklistItem[]) => void;
  /** ✎: rename an item on the dashboard; absent for viewers and pages without saved names. */
  onRename?: (item: HubItem, title: string) => void;
  /** + : a new item in a column (resolves to whether it was added); addTo = the Sheet's target column. */
  onAdd?: (column: HubColumn, title: string) => Promise<boolean>; addTo?: HubColumn;
  /** The level dropdown; absent for viewers. */
  onLevel?: (item: HubItem, level: HealthLevel | "") => void;
  onAuditStatus?: (id: number, status: HealthAuditStatus) => void;
  signals?: SignalStore; onSignalError: (error: string | null) => void;
  /** The sheet's columns (see HubModel.sheetHeads). */
  sheetHeads?: string[]; sheetOptions?: Record<string, string[]>;
  onEditCell?: (item: HubItem, header: string, value: string) => void;
  /** Blank rows at the bottom of a sheet-backed Sheet view: what is typed in one becomes a new row of the sheet. */
  onNewRow?: (values: Record<string, string>) => Promise<boolean>;
};

/** An item's subtasks, or null where the page keeps none. */
const subtasksOf = (item: HubItem, subtasks?: HubSubtasks) => (subtasks && item.key ? subtasks.lists[item.key] ?? [] : null);

// ---------------------------------------------------------------- Sheet
function ItemsSheet(props: ViewProps & { empty: ReactNode }) {
  return props.sheetHeads?.length ? <SheetGrid {...props} /> : <ItemsTable {...props} />;
}

/** A sheet-backed page's Sheet view, drawn like the Audit Template's: the sheet's own columns, a folding section per board column
 *  (ending in a blank row to type into: it becomes a row of that section), cells edited in place and a ⋯ menu per row. */
function SheetGrid({ rows, empty, ...props }: ViewProps & { empty: ReactNode }) {
  const { sheetHeads = [], columnOf, menuFor, activate, onEditCell, sheetOptions, onNewRow, kind } = props;
  const groups = [...columnOf.values()];
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const span = sheetHeads.length + 2;
  const toggle = (key: string) => setClosed(previous => { const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  // A page grouped by the sheet's Status column starts a row typed in a section in that section.
  const startsWith = (group: HubColumn): Record<string, string> => {
    const header = group.hint.includes(": ") ? group.hint.split(": ")[0] : "";
    return header === "Status" && sheetHeads.includes(header) ? { [header]: group.title } : {};
  };
  return (
    <div className="tm-sheet tm-mainsheet au-sheet">
      <ColorableTable id={`OpsHealth-${kind}-sheet`}><table>
        <thead><tr>
          <th scope="col">Item</th>
          {sheetHeads.map(head => <th key={head} scope="col">{head}</th>)}
          <th className="tm-sheetact"><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>
          {!groups.length && <tr><td colSpan={span}>{empty}</td></tr>}
          {groups.map(group => {
            const items = rows.filter(row => row.column === group.key);
            const folded = closed.has(group.key);
            const color = group.color ?? TONE[group.tone];
            return [
              <tr key={`g:${group.key}`} className="tm-sgroup" style={tone(color, "--g")}>
                <td colSpan={span}>
                  <button type="button" className="inline-flex cursor-pointer items-center gap-2" aria-expanded={!folded} onClick={() => toggle(group.key)}>
                    {folded ? <ChevronRight size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}
                    <span className="tm-head-font" style={{ color }}>{group.title}</span>
                    <span className="tm-n">{items.length}</span>
                  </button>
                </td>
              </tr>,
              ...(folded ? [] : items.map(item => (
                <tr key={item.id} className={`tm-row-click${item.level === "OK" ? " is-done" : ""}`} data-late={item.level === "RED" ? "" : undefined} tabIndex={0} onClick={() => activate(item)} onKeyDown={onEnter(() => activate(item))}>
                  <td className="tw"><b className="line-clamp-2" title={item.title}>{item.title}</b><Glance row {...glanceOf(item, subtasksOf(item, props.subtasks))} /></td>
                  {sheetHeads.map((head, index) => {
                    const cell = item.cells?.[index] ?? "";
                    return <td key={head} className="note" onClick={onEditCell ? stop : undefined} onKeyDown={onEditCell ? stop : undefined}>
                      {onEditCell
                        ? <EditableCell label={`${head} of ${item.title}`} value={cell} options={sheetOptions?.[head]} onSave={next => onEditCell(item, head, next)} />
                        : cell ? <span className="line-clamp-2" title={cell}>{cell}</span> : <span className="tm-muted">—</span>}
                    </td>;
                  })}
                  <td className="tm-sheetact" onClick={stop} onKeyDown={stop}><RowMenu items={menuFor(item)} label={`Actions for ${item.title}`} /></td>
                </tr>
              ))),
              !folded && onNewRow && <NewSheetRow key={`add:${group.key}`} heads={sheetHeads} extra={1} prefill={startsWith(group)} onSubmit={onNewRow} />,
            ];
          })}
        </tbody>
      </table></ColorableTable>
    </div>
  );
}

function ItemsTable({ rows, empty, ...props }: ViewProps & { empty: ReactNode }) {
  const { hasTags, tagLabel, kind } = props;
  const heads = props.sheetHeads?.length ? ["Item", ...props.sheetHeads] : ["Item", "Category", "Level", "Signals", ...(hasTags ? [tagLabel] : []), "What's happening", "Details", "Age"];
  // Columns, filters and pills added on Master Template (only on pages linked to the Master).
  const master = useMasterColumns(`OpsHealth-${kind}-items`);
  const span = heads.length + 1 + master.columns.length;
  return (
    <div className="tm-htable">
      <MasterFilterBarMount bar={master.filter.bar} />
      <ColorableTable id={`OpsHealth-${kind}-items`}><table className="oh-items-table">
        <thead><tr>
          {heads.map(label => <th key={label} scope="col" className={label === "What's happening" || label === "Details" ? "" : "c"}><span className={PRODUCT_TABLE_HEADER_PILL}>{label}</span></th>)}
          <th scope="col" className="c"><span className={PRODUCT_TABLE_HEADER_PILL}>Action</span></th>
          {master.columns.map(column => <th key={`master:${column.id}`} scope="col" data-master-col={column.id} title="Added on Master Template" className="c" style={{ minWidth: 170 }}><span className={PRODUCT_TABLE_HEADER_PILL}>{column.label}</span></th>)}
        </tr></thead>
        <tbody>
          {!rows.length && !props.onNewRow && <tr><td colSpan={span} className="oh-sheetempty">{empty}</td></tr>}
          {rows.map(item => <ItemRow key={item.id} item={item} span={span} master={master} {...props} />)}
          {props.onNewRow && props.sheetHeads?.length && Array.from({ length: rows.length ? 1 : 3 }, (_, index) => <NewSheetRow key={`new${index}`} heads={props.sheetHeads!} extra={1 + master.columns.length} onSubmit={props.onNewRow!} />)}
          {props.onAdd && props.addTo && (
            <tr className="tm-subrow tm-steprow"><td colSpan={span} className="oh-subcell">
              <NewItemBox autoFocus={false} placeholder={`New item in ${props.addTo.title}, then Enter`} label={`New item in ${props.addTo.title}`}
                onAdd={title => props.onAdd!(props.addTo!, title)} />
            </td></tr>
          )}
        </tbody>
      </table></ColorableTable>
    </div>
  );
}

/** A Sheet row; the subtask chip after the item's name opens its subtasks as rows under it. */
function ItemRow({ item, span, master, sheetHeads, sheetOptions, onEditCell, columnOf, hasTags, activate, menuFor, subtasks, onSubtasks, onRename, onLevel, onAuditStatus, signals, onSignalError, kind }: Omit<ViewProps, "rows"> & { item: HubItem; span: number; master: ReturnType<typeof useMasterColumns> }) {
  const masterRowId = String(item.id);
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const canRename = Boolean(onRename && item.key);
  const list = subtasksOf(item, subtasks);
  const canEdit = Boolean(subtasks?.canEdit);
  const change = (next: ChecklistItem[]) => onSubtasks(item, next);
  return (
    <>
      <tr className={`tm-row-click${item.level === "OK" ? " is-done" : ""}`} style={(() => { const group = columnOf.get(item.column); return group ? tone(group.color ?? TONE[group.tone], "--g") : undefined; })()} data-g="" data-late={item.level === "RED" ? "" : undefined} tabIndex={0} onClick={() => activate(item)} onKeyDown={onEnter(() => activate(item))}>
        <td className="c oh-item" title={item.title}>{renaming
          ? <span className="flex" onClick={stop} onKeyDown={stop}><InlineRename value={item.title} max={500} placeholder="Item name" onCancel={() => setRenaming(false)}
              onSave={text => { setRenaming(false); onRename?.(item, text); }} /></span>
          // One line: the name (it may wrap on its own), then the subtask chip and ✎ beside it, never under it.
          : <span className="oh-itemline"><span className="oh-itemname">{item.title}</span>
            <span className="oh-itemactions inline-flex items-center">
              {list && <SubtaskChip count={list.length} open={open} onToggle={() => setOpen(v => !v)} name={item.title} canAdd={canEdit} />}
              {canRename && <span onKeyDown={stop}><BoardEditButton className="tm-rowmenu" label={`Rename ${item.title}`} title="Rename" onClick={() => setRenaming(true)} /></span>}
            </span></span>}<Glance row {...glanceOf(item, list)} /></td>
        {sheetHeads?.length ? item.cells?.map((cell, index) => <td key={index} className="tm-hlong" title={cell} onClick={onEditCell ? stop : undefined} onKeyDown={onEditCell ? stop : undefined}>
          {onEditCell
            ? <EditableCell label={`${sheetHeads[index]} of ${item.title}`} value={cell} options={sheetOptions?.[sheetHeads[index]]} onSave={next => onEditCell(item, sheetHeads[index], next)} />
            : cell ? <span className="tm-hbox"><span className="tm-clamp">{cell}</span></span> : <Muted />}
        </td>) : <>
        <td className="c"><ColumnChip column={columnOf.get(item.column)} /></td>
        <td className="c" onClick={stop} onKeyDown={stop}><LevelPicker item={item} onPick={onLevel} onAuditStatus={onAuditStatus} /></td>
        <td className="c" onClick={stop} onKeyDown={stop}><ItemSignals item={item} store={signals} subtasks={subtasks} report={onSignalError} /></td>
        {hasTags && <td className="c">{item.tag || <Muted />}</td>}
        <td className="tm-hlong" title={item.what}>{item.what ? <span className="tm-hbox"><span className="tm-clamp">{item.what}</span></span> : <Muted />}</td>
        <td className="tm-hlong"><TagChips tags={item.tags} /></td>
        <td className="c"><AgeChip item={item} /></td>
        </>}
        <td className="w-10" onClick={stop} onKeyDown={stop}><RowMenu items={menuFor(item)} label={`Actions for ${item.title}`} alwaysVisible={kind === "product-sync"} width={kind === "product-sync" ? 200 : undefined} /></td>
        {master.columns.map(column => <td key={`master:${column.id}`} data-master-col={column.id} className="c" style={{ minWidth: 170 }} onClick={stop} onKeyDown={stop}>
          <MasterColumnCell column={column} rowId={masterRowId} value={master.values[masterRowId]?.[column.id] || ""} canEdit={master.canEdit} onSave={master.setValue} onOptions={master.setOptions} />
        </td>)}
        {master.filter.bar ? <MasterRowFilterMarker hide={master.filter.active && !master.filter.matches(masterRowId)} /> : null}
      </tr>
      {open && list?.map(sub => (
        <tr key={sub.id} className="tm-subrow tm-steprow"><td colSpan={span} className="oh-subcell"><SubtaskLine list={list} sub={sub} canEdit={canEdit} onChange={change} /></td></tr>
      ))}
      {open && list && canEdit && (
        <tr className="tm-subrow tm-steprow"><td colSpan={span} className="oh-subcell"><SubtaskAdder list={list} canEdit={canEdit} onChange={change} autoFocus={!list.length}
          onDismiss={() => { if (!list.length) setOpen(false); }} /></td></tr>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Board
/** The page's own board: one column per board column, cards as on the audit board. */
function ItemsBoard({ kind, sheetHeads, rows, columns, counts, activate, menuFor, subtasks, onSubtasks, onRename, onAdd, onAddGroup, onDeleteColumn, nativeColumnCount, onLevel, onAuditStatus, signals, onSignalError }: ViewProps & {
  columns: HubColumn[]; onAddGroup?: (name: string, color?: string) => Promise<AuditBoardGroup | null>;
  onDeleteColumn?: (column: HubColumn) => void; nativeColumnCount?: number;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const revealColumn = useRevealBoardColumn(strip, columns);
  const [addingIn, setAddingIn] = useState<string | null>(null); // the column whose + is open
  // « collapses a column to a slim bar (each person's own view, kept per dashboard, as on the audit board).
  const collapseKey = `tdo.ops-health.${kind}.boardCollapsed.v1`;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try { const raw = JSON.parse(localStorage.getItem(collapseKey) || "[]"); return new Set(Array.isArray(raw) ? raw as string[] : []); } catch { return new Set(); }
  });
  const toggleCollapsed = (key: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    try { localStorage.setItem(collapseKey, JSON.stringify([...next])); } catch { /* not remembered */ }
    return next;
  });
  const originalCount = nativeColumnCount ?? columns.filter(column => !column.addedToBoard).length;
  const useOriginalWidths = nativeColumnCount !== undefined || columns.some(column => column.addedToBoard) || Boolean(onAddGroup);
  const singleColumnWidth = originalCount === 1 || (nativeColumnCount === undefined && columns.length === 1);
  return (<>
    <BoardArrows strip={strip} />
    <div ref={strip} className={`tm-kan tm-audit-board${useOriginalWidths ? " oh-board-with-audit" : ""}${singleColumnWidth ? " oh-board-from-one" : ""}`}
      style={useOriginalWidths ? { "--oh-board-base-columns": originalCount || AUDIT_STATUS_ORDER.length } as CSSProperties : undefined}>
      {columns.map(column => {
        const list = rows.filter(item => item.column === column.key);
        const color = column.color ?? TONE[column.tone];
        if (collapsed.has(column.key)) {
          return (
            <button key={column.key} type="button" className="tm-kcol tm-kcol-min" style={tone(color)} data-board-column={column.auditGroup ?? column.key}
              title={`Expand ${column.title}`} aria-label={`Expand ${column.title} column (${list.length} items)`} onClick={() => { toggleCollapsed(column.key); revealColumn(column.key); }}>
              <ChevronsRight size={14} aria-hidden />
              <span className="tm-kmin-label"><span className="tm-glabel" style={tone(color)}>{column.title}</span></span>
              <span className="tm-n">{list.length}</span>
            </button>
          );
        }
        return (
          <section key={column.key} data-board-column={column.auditGroup ?? column.key} className="tm-kcol" style={tone(color)} aria-label={column.title}>
            <div className="tm-kh">
              <span className="tm-glabel" style={tone(color)}>{column.title}</span><span className="tm-n">{list.length}</span>
              <span className="tm-kh-acts ml-auto">
                {onAdd && <BoardAddButton label={`New item in ${column.title}`} onClick={() => setAddingIn(column.key)} />}
                <button type="button" className="tm-ibtn sm" aria-label={`Collapse ${column.title} column`} title="Collapse column" onClick={() => toggleCollapsed(column.key)}><ChevronsLeft size={14} /></button>
                {onDeleteColumn && column.addedToBoard && <BoardDeleteButton label={`Delete ${column.title} column`} onClick={() => onDeleteColumn(column)} />}
              </span>
            </div>
            <p className="oh-hint">{column.hint}</p>
            <div className="tm-kbody">
              {onAdd && addingIn === column.key && (
                <div className="tm-kcard">
                  <NewItemBox placeholder="New item name, then Enter" label={`New item in ${column.title}`} onClose={() => setAddingIn(null)}
                    onAdd={title => onAdd(column, title)} />
                </div>
              )}
              {list.map(item => <ItemCard key={item.id} item={item} sheetHeads={sheetHeads} activate={activate} menuFor={menuFor} subtasks={subtasks} onSubtasks={onSubtasks} onRename={onRename} onLevel={onLevel}
                signals={signals} onSignalError={onSignalError} onAuditStatus={onAuditStatus} />)}
              {!list.length && (counts.get(column.key)
                ? <p className="oh-kempty none">No matches</p>
                : <p className="oh-kempty"><CircleCheck size={14} aria-hidden />{column.ok}</p>)}
            </div>
          </section>
        );
      })}
      {onAddGroup && <AddGroupColumn onAdd={async (name, color) => {
        const group = await onAddGroup(name, color);
        if (!group) return false;
        revealColumn(group.key);
        return true;
      }} />}
    </div>
  </>);
}

/** Work at a glance for a health item (Audit Template › Customize): its age as the countdown, its level as the light, its first open subtask and subtask progress. */
function glanceOf(item: HubItem, list: ChecklistItem[] | null): GlanceProps {
  return {
    due: item.age ? { text: item.age, tone: item.level === "RED" ? "late" : "soon" } : null,
    light: { text: LEVEL[item.level].label, color: LEVEL[item.level].color },
    next: list?.find(step => !step.done)?.text ?? null,
    steps: list ? { done: list.filter(step => step.done).length, total: list.length } : null,
  };
}

/** A Board card. Where the page keeps subtasks, ⊕ (on hover) adds one and "▸ N subtasks" opens them, as on Task Management's cards. */
function ItemCard({ item, sheetHeads, activate, menuFor, subtasks, onSubtasks, onRename, onLevel, onAuditStatus, signals, onSignalError }: Pick<ViewProps, "sheetHeads" | "activate" | "menuFor" | "subtasks" | "onSubtasks" | "onRename" | "onLevel" | "onAuditStatus" | "signals" | "onSignalError"> & { item: HubItem }) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const list = subtasksOf(item, subtasks);
  const canEdit = Boolean(subtasks?.canEdit);
  const canRename = Boolean(onRename && item.key);
  return (
    <article className={`tm-kcard oh-kcard tm-card-action-host relative${item.level === "OK" ? " is-done" : ""}`} data-late={item.level === "RED" ? "" : undefined} role="button" tabIndex={0} aria-label={`Open ${item.title}`}
      onClick={() => activate(item)} onKeyDown={onEnter(() => activate(item))}>
      {/* As on Task Management's cards: the name on top, where the hover bar (⊕ add subtask · ✎ rename on the
          dashboard · ⋯) sits over it; the level dropdown goes below, so the bar never covers it. */}
      <div className="tm-kc2-acts" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
        {list && canEdit && <AddSubtaskButton className="tm-kact" name={item.title} count={list.length} onClick={() => setAdding(true)} />}
        {canRename && <BoardEditButton label={`Rename ${item.title}`} title="Rename" onClick={() => setRenaming(true)} />}
        <RowMenu items={menuFor(item)} label={`Actions for ${item.title}`} alwaysVisible align="end" followAnchor />
      </div>
      {renaming
        ? <span className="flex" onClick={stop} onKeyDown={stop}><InlineRename value={item.title} max={500} placeholder="Item name" onCancel={() => setRenaming(false)}
            onSave={text => { setRenaming(false); onRename?.(item, text); }} /></span>
        : <div className="tm-ktitle oh-ktitle">{item.title}<Glance {...glanceOf(item, list)} /></div>}
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="contents" data-field="priority"><LevelPicker item={item} onPick={onLevel} onAuditStatus={onAuditStatus} /></span>
        {item.audit && <PriorityPicker item={item} subtasks={subtasks} report={onSignalError} />}
        {item.tag && <span className="oh-ktag" title={item.tag}>{item.tag}</span>}
      </div>
      {sheetHeads?.length && item.cells?.some(Boolean)
        // A page that mirrors a sheet: the card shows the sheet's own column titles with this row's values.
        ? <dl className="oh-sheetkv">{sheetHeads.map((head, index) => [head, item.cells?.[index] ?? ""] as const).filter(([, value]) => value).slice(0, 6)
            .map(([head, value]) => <div key={head}><dt title={head}>{head}</dt><dd title={value}>{value}</dd></div>)}</dl>
        : item.what && <div className="oh-what">{item.what}</div>}
      {item.what && <span className="tm-kchip icon self-start" data-field="marks" title="Has a description"><AlignLeft size={13} aria-label="Has a description" /></span>}
      {(item.age || item.audit) && <div className="tm-kmeta">
        {item.age && <span className={`tm-kd ${item.level === "RED" ? "oh-late" : ""}`} data-field="due"><Clock3 size={13} aria-hidden />{item.age}</span>}
        <ItemSignals item={item} store={signals} subtasks={subtasks} report={onSignalError} />
      </div>}
      {item.tags.length > 0 && <span className="contents" data-field="tags"><TagChips tags={item.tags} /></span>}
      {list && <CardSubtasks list={list} canEdit={canEdit} onChange={next => onSubtasks(item, next)} adding={adding} onAdding={setAdding} />}
    </article>
  );
}
