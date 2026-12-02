import { PanelTitle } from "../components/products/PanelTitle";
import { ProductTabIcon } from "../components/products/ProductPopupHeader";
import ColorableTable from "../components/table/ColorableTable";
/*
 * Audit — template E's audit hub on the real audit rows (audit_items).
 *
 * KPI row (clickable), category rail with quick filters, a toolbar (search,
 * status / priority / owner, reset, new check), Sheet / Grouping / Board, and
 * the big pop-up. Status, owner, last check and next check are real fields the
 * team sets: a check nobody has looked at yet is "Not checked", switching it to
 * a result stamps today as its last check (server side), and progress follows
 * the check's subtasks. Edits save one field at a time and reach everyone
 * through the access stream ("tdo:audit-updated").
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  Activity, Calculator, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsLeft, ChevronsRight, CircleAlert, CircleCheck, Clock, Flag, Globe, Hash, LayoutGrid,
  ArrowUpDown, Layers, Link2, ListChecks, ListPlus, MapPin, Megaphone, OctagonAlert, Package, Plus, RotateCcw, Scale, Sheet, ShieldCheck,
  SlidersHorizontal, SquareKanban, Tag, Trash2, TriangleAlert, Truck, User, X,
  AlignLeft,
} from "lucide-react";
import { request } from "../lib/api";
import { matchesTableDateRange, type TableDateRange } from "../lib/tableDateRange";
import { calendarDateFilters, TemplateDateControls } from "../components/custom-pages/Filters";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { ConfirmDialog } from "../components/customer-master/ConfirmDialog";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { errorMessage, useGetBoardConnectionQuery, useApplyOpsMutation, useCreateTaskMutation, usePatchTaskMutation } from "../store/taskManagementApi";
import { RowMenu, type MenuItem } from "../components/task_management/RowMenu";
import { useCardDrag } from "../components/task_management/TaskViews";
import { Avatar, ChoiceMenu, NoticeToast, PersonMenu, SearchBox, StepsProgress, SubtaskChip, TagChips, ViewSwitch, useNotice } from "../components/task_management/ui";
import { AddSubtaskButton, CardSubtasks, NewItemBox, SubtaskAdder, SubtaskLine, checklist, duplicateSubtaskMessage } from "../components/task_template/views/checklist";
import { NO_SIGNALS, SignalsButton, type Signals } from "../components/task_template/views/signals";
import { AuditLookControl } from "../components/AuditLookControl";
import { useAuditSurface } from "../lib/auditDesign";
import { Glance, countdownOf } from "../components/audit_template/customize/Glance";
import "../components/audit_template/auditHeader.css";
import { WorkPopup } from "../components/task_management/popup/WorkPopup";
import { ChecklistTab, InlineRename, TagsTab } from "../components/task_management/popup/parts";
import { BoardAddButton, BoardDeleteButton, BoardEditButton } from "../components/task_management/BoardActionButtons";
import { BoardArrows, useRevealBoardColumn } from "../components/task_management/BoardArrows";
import { AddGroupColumn } from "../components/task_management/BoardChips";
import type { AuditBoardGroup } from "../types/opsHealth";
import { CommitInput, Field, NotesBox, TitleInput } from "../components/task_management/popup/TaskPopup";
import { AddBlockPanel, PanelButtons, TabsPanel, useBlockLayout, useLayoutTabs, type BlockCatalog, type BlockDef } from "../components/task_management/popup/blocks";
import { newClientId, shortDate, timeAgo, type ChecklistItem, type Op } from "../components/task_management/model";
import { AuditConnection } from "../components/audit/AuditConnection";
import { BellMenu, type BellSection } from "../components/task_management/NotificationBell";
import "../components/task_management/template.css";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { DropPanel } from "../components/task_management/DropPanel";

type AuditField = { key: string; label: string; kind: "text" | "long" | "dropdown"; options?: string[] };
type Item = { id: number; data: Record<string, string>; updated_by?: string; updated_at?: string };
type Payload = { audit: { key: string; label: string; fields: AuditField[]; code_prefix?: string; parent_key?: string | null; has_children?: boolean; sheet?: boolean }; items: Item[]; board_groups?: AuditBoardGroup[]; hidden_board_columns?: Record<string, string>; can_edit: boolean; people?: string[] };
type View = "sheet" | "board";
type Status = "error" | "warning" | "passed" | "open";
type HistoryEntry = { id: number; body: string; actor: string | null; created_at: string };
type Quick = { stat: Set<Status>; pri: Set<string> };
type SaveCheck = (item: Item, field: string, value: string) => Promise<boolean>;

function CheckSignals({ item, canEdit, save }: { item: Item; canEdit: boolean; save: SaveCheck }) {
  let signals = NO_SIGNALS;
  try { if (item.data.signals) signals = JSON.parse(item.data.signals) as Signals; } catch { /* legacy data */ }
  return <SignalsButton name={codeOf(item)} value={signals} canEdit={canEdit} onChange={(next) => void save(item, "signals", JSON.stringify(next))} />;
}

const AUDIT_KEY = "merchant_center";
const TEMPLATE_KEY = "merchant_center_template";
const VIEW_KEY = "tdo.audit.view.v2"; // v2: Grouping removed, Board opens first
const PRIORITIES = ["Critical", "High", "Medium", "Low"] as const;
// Template E's audit priority colours (AUDIT_PRI).
const PRIORITY_COLOR: Record<string, string> = { Critical: "#E2445C", High: "#FDAB3D", Medium: "#579BFC", Low: "#A0A3B1" };
const TASK_PRIORITY: Record<string, string> = { Critical: "Urgent", High: "High", Medium: "Medium", Low: "Low" };

// Template E's audit statuses (ASTAT).
const STATUSES = [
  { key: "error", label: "Error", kpi: "Errors", color: "#E5484D", Icon: CircleAlert },
  { key: "warning", label: "Warning", kpi: "Warnings", color: "#F5A524", Icon: TriangleAlert },
  { key: "passed", label: "Passed", kpi: "Passed", color: "#17A34A", Icon: CircleCheck },
  { key: "open", label: "Not checked", kpi: "Not checked", color: "#8A93A3", Icon: Clock },
] as const;
const STATUS_KEYS = STATUSES.map((s) => s.key) as Status[];
const STATUS = Object.fromEntries(STATUSES.map((s) => [s.key, s])) as Record<Status, (typeof STATUSES)[number]>;

// Template E's six audit categories (GROUPS); every subcategory of the sheet belongs to one (AGROUP).
const GROUPS = [
  { key: "acct", label: "Account & Website", color: "#3B82F6", Icon: Globe },
  { key: "feed", label: "Products & Feed", color: "#8B5CF6", Icon: Package },
  { key: "policy", label: "Policy & Returns", color: "#0EA5E9", Icon: Scale },
  { key: "ship", label: "Shipping & Coverage", color: "#F59E0B", Icon: Truck },
  { key: "ads", label: "Ads & Promotions", color: "#10B981", Icon: Megaphone },
  { key: "mon", label: "Monitoring", color: "#64748B", Icon: Activity },
] as const;
type GroupKey = (typeof GROUPS)[number]["key"];
const GROUP = Object.fromEntries(GROUPS.map((g) => [g.key, g])) as Record<GroupKey, (typeof GROUPS)[number]>;
const GROUP_OF: Record<string, GroupKey> = {
  "Account Status": "acct", "Website": "acct", "Business Information": "acct",
  "Product Approval": "feed", "Data Sources": "feed", "Product Count": "feed", "Automatic Products": "feed", "Diagnostics": "feed",
  "Policy": "policy", "Returns": "policy",
  "Shipping": "ship", "Country Coverage": "ship", "Country Approval": "ship", "Destinations": "ship",
  "Google Ads": "ads", "Google Ads Link": "ads", "Promotions": "ads", "Monitoring": "mon",
};
/* The pop-up's block library. Sir (Loom 3): "just Tags and Subtasks for now", so the
   standard tabs are Overview · Subtasks · Tags · Activity; template E's four audit
   tabs are offered under "+ Add block" for whoever wants them as their own tabs. */
type AuditBlock = "overview" | "subtasks" | "tags" | "activity" | "check" | "where" | "count" | "pass";
const AUDIT_BLOCKS: Record<AuditBlock, BlockDef> = {
  overview: { label: "Overview", icon: <ProductTabIcon label="Overview" />, desc: "Status, owner, dates and the check's details", standard: true },
  subtasks: { label: "Subtasks", icon: <ListChecks size={15} />, desc: "Break the check into small steps", standard: true },
  tags: { label: "Tags", icon: <Tag size={15} />, desc: "Labels to group and find checks", standard: true },
  activity: { label: "Activity", icon: <Activity size={15} />, desc: "Every change to this check", standard: true },
  check: { label: "Error details", icon: <OctagonAlert size={15} />, desc: "Error / what to check", standard: false },
  where: { label: "Where to look", icon: <MapPin size={15} />, desc: "Tool path and its steps", standard: false },
  count: { label: "What to count", icon: <Calculator size={15} />, desc: "What it means / what to count", standard: false },
  pass: { label: "Pass criteria", icon: <CircleCheck size={15} />, desc: "When this check passes", standard: false },
};
const AUDIT_CATALOG: BlockCatalog<AuditBlock> = {
  blocks: AUDIT_BLOCKS, standard: ["overview", "subtasks", "tags", "activity"], storageKey: "tdo.audit.popup.layout.v1", noun: "check", audit: {},
};
const DETAIL_FIELD: Partial<Record<AuditBlock, string>> = { check: "check", where: "tool", count: "meaning", pass: "pass_criteria" };

/* The Sheet works like Task Template's: folding groups, compact one-line rows, the team's
   fields (status, priority, owner, progress, next check) up front and the Google Sheet's
   long text after them. Columns can be hidden, moved and resized from the Columns button. */
const SHEET_COLUMNS = ["ID", "Check", "Category", "Status", "Priority", "Owner", "Progress", "Next check", "Subcategory",
  "Where to look", "What to count", "Pass criteria", "Tags", "Updated"];
const SHEET_WIDTHS: Record<string, number> = {
  ID: 116, Check: 340, Category: 170, Status: 150, Priority: 130, Owner: 170, Progress: 130, "Next check": 120, Subcategory: 160,
  "Where to look": 280, "What to count": 300, "Pass criteria": 300, Tags: 150, Updated: 110,
};
type GroupBy = "status" | "category" | "priority" | "owner" | "none";
type SortBy = "manual" | "id" | "priority" | "next" | "updated";
const GROUP_BYS: readonly GroupBy[] = ["status", "category", "priority", "owner", "none"];
const GROUP_BY_LABEL: Record<GroupBy, string> = { status: "Status", category: "Category", priority: "Priority", owner: "Owner", none: "None" };
const SORTS: readonly SortBy[] = ["manual", "id", "priority", "next", "updated"];
const SORT_LABEL: Record<SortBy, string> = { manual: "Sheet order", id: "ID", priority: "Priority", next: "Next check", updated: "Last updated" };
const SHEET_GROUP_KEY = "tdo.audit.sheetGroup.v1";
const SHEET_SORT_KEY = "tdo.audit.sheetSort.v1";
const SHEET_COLLAPSED_KEY = "tdo.audit.sheetCollapsed.v1";

const listOf = <T,>(raw: string | undefined): T[] => {
  try { const parsed = JSON.parse(raw || "[]"); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};
const tagsOf = (item: Item) => listOf<string>(item.data.tags);
const subtasksOf = (item: Item) => listOf<ChecklistItem>(item.data.subtasks);
const titleOf = (item: Item) => item.data.check || "Untitled check";
const codeOf = (item: Item) => item.data.code || `#${item.id}`;
const statusOf = (item: Item): Status => (STATUS_KEYS.includes(item.data.status as Status) ? (item.data.status as Status) : "open");
const groupOf = (item: Item): GroupKey => GROUP_OF[item.data.subcategory ?? ""] ?? "mon";
/** Done subtasks over all subtasks; with none, a passed check counts as complete. */
const progressOf = (item: Item) => {
  const subs = subtasksOf(item);
  if (subs.length) return Math.round((subs.filter((s) => s.done).length / subs.length) * 100);
  return statusOf(item) === "passed" ? 100 : 0;
};
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const isLate = (item: Item) => Boolean(item.data.next_check) && item.data.next_check < localToday() && statusOf(item) !== "passed";
/** "Where to look" as steps: the tool path split on its arrows, as template E does. */
const toolSteps = (item: Item) => (item.data.tool || "").split(/→|\/|;/).map((x) => x.trim()).filter(Boolean);
// audit_items stores SQLite UTC ("YYYY-MM-DD HH:MM:SS", no zone).
const utc = (value?: string) => (value ? `${value.replace(" ", "T")}Z` : "");
const emptyQuick = (): Quick => ({ stat: new Set(), pri: new Set() });
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
const tone = (color: string, name = "--c") => ({ [name as string]: color });
const readChoice = <T extends string,>(key: string, allowed: readonly T[], fallback: T): T => {
  try { const v = localStorage.getItem(key) as T | null; return v && allowed.includes(v) ? v : fallback; } catch { return fallback; }
};
const writeChoice = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* not remembered */ } };
const priorityRank = (p?: string) => { const i = (PRIORITIES as readonly string[]).indexOf(p ?? ""); return i < 0 ? 99 : i; };

function sortChecks(rows: Item[], by: SortBy): Item[] {
  if (by === "manual") return rows;
  const compare: Record<Exclude<SortBy, "manual">, (a: Item, b: Item) => number> = {
    id: (a, b) => codeOf(a).localeCompare(codeOf(b), undefined, { numeric: true }),
    priority: (a, b) => priorityRank(a.data.priority) - priorityRank(b.data.priority),
    // Earliest next check first; checks without one go last.
    next: (a, b) => (a.data.next_check || "9999").localeCompare(b.data.next_check || "9999"),
    updated: (a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""),
  };
  return [...rows].sort(compare[by]);
}

type SheetGroup = { key: string; label: string; color: string; rows: Item[] };
/** What a check added at the end of a Sheet section needs so it lands in that section. */
function sectionValues(by: GroupBy, key: string, subcategories: string[]): Record<string, string> {
  if (by === "status") return key === "open" ? {} : { status: key };
  if (by === "priority") return key ? { priority: key } : {};
  if (by === "owner") return key ? { owner: key } : {};
  if (by === "category") { const sub = subcategories.find((s) => GROUP_OF[s] === key); return sub ? { subcategory: sub } : {}; }
  return {};
}
/** The Sheet's sections, in a fixed order; empty sections are left out. */
function groupChecks(rows: Item[], by: GroupBy): SheetGroup[] {
  if (by === "none") return [{ key: "all", label: "All checks", color: "#64748B", rows }];
  const make = (defs: { key: string; label: string; color: string }[], keyOf: (item: Item) => string) =>
    defs.map((d) => ({ ...d, rows: rows.filter((r) => keyOf(r) === d.key) })).filter((g) => g.rows.length);
  if (by === "status") return make(STATUSES.map((s) => ({ key: s.key, label: s.label, color: s.color })), statusOf);
  if (by === "category") return make(GROUPS.map((g) => ({ key: g.key, label: g.label, color: g.color })), groupOf);
  if (by === "priority") {
    return make([...PRIORITIES.map((p) => ({ key: p as string, label: p as string, color: PRIORITY_COLOR[p] })), { key: "", label: "No priority", color: "#A0A3B1" }],
      (r) => (priorityRank(r.data.priority) < 99 ? r.data.priority : ""));
  }
  const owners = [...new Set(rows.map((r) => r.data.owner || ""))].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));
  return make(owners.map((o) => ({ key: o, label: o || "No owner", color: o ? "#7B68EE" : "#A0A3B1" })), (r) => r.data.owner || "");
}

// ---------------------------------------------------------------- small pieces
function PriorityPill({ value, caret = false }: { value: string; caret?: boolean }) {
  if (!value) return <span className={caret ? "tm-dchip empty" : "tm-muted"}>{caret ? "Set priority" : "—"}</span>;
  // No arrow of its own: the dropdown around it (PriorityCell) already shows one.
  return <span className="tm-ppill" style={tone(PRIORITY_COLOR[value] ?? "#A0A3B1")}><Flag size={12} aria-hidden />{value}</span>;
}
/** "A → B → C" paths from the sheet as a small breadcrumb of steps. */
function ToolPath({ text }: { text?: string }) {
  if (!text) return <span className="tm-muted">—</span>;
  const steps = text.split(/\s*(?:→|->)\s*/).filter(Boolean);
  return <span className="tm-tpath" title={text}>{steps.map((step, i) => <span key={i} className="tm-tstep">{step}</span>)}</span>;
}
function StatusPill({ status }: { status: Status }) {
  const s = STATUS[status];
  return <span className="tm-spill" style={tone(s.color)}><s.Icon size={13} aria-hidden />{s.label}</span>;
}
function GroupChip({ group }: { group: GroupKey }) {
  const g = GROUP[group];
  return <span className="tm-gchip" style={tone(g.color)} title={g.label}><g.Icon size={13} aria-hidden />{g.label.split(" ")[0]}</span>;
}
function Progress({ item }: { item: Item }) {
  const value = progressOf(item);
  return <span className="tm-hprogw" title={`${value}% done`}><span className="tm-hprog"><span style={{ width: `${value}%`, ...tone(STATUS[statusOf(item)].color) }} /></span><small>{value}%</small></span>;
}
function PriorityCell({ value, canEdit, onPick }: { value: string; canEdit: boolean; onPick: (value: string) => void }) {
  if (!canEdit) return <PriorityPill value={value} />;
  return <ChoiceMenu caret={false} label="Priority" value={value} options={PRIORITIES as readonly string[]} onPick={onPick} render={(p) => <PriorityPill value={p} caret />} />;
}
function StatusCell({ status, canEdit, onPick }: { status: Status; canEdit: boolean; onPick: (value: Status) => void }) {
  if (!canEdit) return <StatusPill status={status} />;
  return <ChoiceMenu caret={false} label="Status" value={status} options={STATUS_KEYS} onPick={onPick} render={(s) => <StatusPill status={s} />} />;
}
/** Last / next check as a small chip: the date with a calendar icon, red when overdue, "Not set" when empty. */
function DateChip({ value, late = false, label }: { value?: string; late?: boolean; label: string }) {
  if (!value) return <span className="tm-dchip empty" title={`No ${label.toLowerCase()} yet`}>Not set</span>;
  return (
    <span className={`tm-dchip ${late ? "late" : ""}`} title={late ? `${label}: ${value} (overdue)` : `${label}: ${value}`}>
      <CalendarDays size={12} aria-hidden />{shortDate(value)}
    </span>
  );
}
function NextCheck({ item }: { item: Item }) {
  return <DateChip value={item.data.next_check} late={isLate(item)} label="Next check" />;
}

// ---------------------------------------------------------------- page
export default function AuditPage({ auth, title = "Google health", auditKey = AUDIT_KEY }: { auth?: { user?: unknown }; title?: string; auditKey?: string }) {
  useAuditSurface();
  const tab = auditKey;
  const { pathname } = useLocation();
  // Panel keys are "<section>.<table>" (one dot); its own key keeps the hub's columns apart from the old sheet's.
  const panelKey = `audit.${tab}_hub`;
  const [data, setData] = useState<Payload | null>(null);
  // A parent template (Audit Template, Master Template) shares its checks with child pages; the server says which.
  const isTemplate = data ? Boolean(data.audit.has_children) : tab === TEMPLATE_KEY;
  const hasSheet = data?.audit.sheet !== false;
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<GroupKey | "all">("all");
  const [statusF, setStatusF] = useState<Status | "">("");
  const [priorityF, setPriorityF] = useState("");
  const [ownerF, setOwnerF] = useState("");
  const [quick, setQuick] = useState<Quick>(emptyQuick);
  const [checkedRange, setCheckedRange] = useState<TableDateRange>({ start: "", end: "" });
  const [draft, setDraft] = useState<Quick>(emptyQuick);
  const [view, setView] = useState<View>(() => { try { return localStorage.getItem(VIEW_KEY) === "sheet" ? "sheet" : "board"; } catch { return "board"; } });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [groupBy, setGroupBy] = useState<GroupBy>(() => readChoice(SHEET_GROUP_KEY, GROUP_BYS, "status"));
  const [sortBy, setSortBy] = useState<SortBy>(() => readChoice(SHEET_SORT_KEY, SORTS, "manual"));
  const changeGroupBy = (next: GroupBy) => { setGroupBy(next); writeChoice(SHEET_GROUP_KEY, next); };
  const changeSort = (next: SortBy) => { setSortBy(next); writeChoice(SHEET_SORT_KEY, next); };
  const [confirm, setConfirm] = useState<Item[] | null>(null);
  const [confirmColumn, setConfirmColumn] = useState<AuditBoardGroup | null>(null);
  const [deletingColumn, setDeletingColumn] = useState(false);
  const [creating, setCreating] = useState(false);
  const [page, setPage] = useState<"checks" | "connection">("checks");
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { notice, show, dismiss } = useNotice();
  const openId = Number(params.get("check")) || null;

  // "Create fix task" lands on the same board Task Management shows.
  const { data: boardConnection } = useGetBoardConnectionQuery();
  const connectionKey = boardConnection?.connection_key ?? "default_connection";
  const [createTask] = useCreateTaskMutation();
  const [applyOps] = useApplyOpsMutation();
  const [patchTask] = usePatchTaskMutation();

  const load = useCallback(() => request<Payload>(`/audits/${tab}/items`)
    .then((result) => { setData(result); setFailed(false); })
    .catch(() => setFailed(true)), [tab]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    // Someone else saved: refresh rows and custom-column values without a reload.
    const refresh = () => { void load(); window.dispatchEvent(new CustomEvent("tdo:panel-columns-changed", { detail: { panelKey } })); };
    window.addEventListener("tdo:audit-updated", refresh);
    return () => window.removeEventListener("tdo:audit-updated", refresh);
  }, [load, panelKey]);

  const changeView = (next: View) => { setView(next); setSelected(new Set()); try { localStorage.setItem(VIEW_KEY, next); } catch { /* private mode */ } };
  const open = useCallback((id: number | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (id) next.set("check", String(id)); else next.delete("check");
    return next;
  }, { replace: true }), [setParams]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const datedItems = useMemo(() => items.filter(item => matchesTableDateRange(item.data.last_checked || "", checkedRange)), [items, checkedRange]);
  const fields = data?.audit.fields ?? [];
  const codePrefix = data?.audit.code_prefix ?? "MC-";
  const canEdit = Boolean(data?.can_edit);
  const people = useMemo(() => data?.people ?? [], [data]);
  const owners = useMemo(() => [...new Set(items.map((i) => i.data.owner).filter((o): o is string => Boolean(o)))].sort(), [items]);
  const subcategories = useMemo(() => [...new Set(items.map((i) => i.data.subcategory).filter(Boolean))].sort(), [items]);
  const allTags = useMemo(() => [...new Set(items.flatMap(tagsOf))].sort(), [items]);
  const countAll = useCallback((test: (item: Item) => boolean) => datedItems.filter(test).length, [datedItems]);
  const categoryTabs = useMemo(() => [
    { key: "all", label: "All audits", count: datedItems.length },
    ...GROUPS.map((g) => ({ key: g.key, label: g.label, count: countAll((i) => groupOf(i) === g.key) })),
  ], [datedItems.length, countAll]);
  useWorkspaceSubtabs(categoryTabs, group, (key) => setGroup(key as GroupKey | "all"));
  // KPIs and quick-filter counts follow the category picked on the left (BUG-40).
  const inGroup = useMemo(() => (group === "all" ? datedItems : datedItems.filter((i) => groupOf(i) === group)), [datedItems, group]);
  const countBy = useCallback((test: (item: Item) => boolean) => inGroup.filter(test).length, [inGroup]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return inGroup.filter((item) => {
      const status = statusOf(item);
      if (statusF && status !== statusF) return false;
      if (priorityF && item.data.priority !== priorityF) return false;
      if (ownerF && (item.data.owner || "") !== ownerF) return false;
      if (quick.stat.size && !quick.stat.has(status)) return false;
      if (quick.pri.size && !quick.pri.has(item.data.priority)) return false;
      if (!q) return true;
      return [item.data.code, item.data.subcategory, item.data.check, item.data.tool, item.data.meaning, item.data.pass_criteria, item.data.owner, ...tagsOf(item)]
        .some((v) => v?.toLowerCase().includes(q));
    });
  }, [inGroup, query, statusF, priorityF, ownerF, quick]);

  // Optimistic: the row changes at once; a failed save puts it back and says why. One save at a
  // time per check, in order, so ticking several subtasks quickly can't land out of order; only the
  // last queued save's reply is applied, so the row doesn't flicker back between quick clicks.
  const queues = useRef(new Map<number, Promise<boolean>>());
  const save = useCallback((item: Item, field: string, value: string): Promise<boolean> => {
    const clearsGroup = field === "status" && Boolean(item.data.board_group);
    if (!clearsGroup && (item.data[field] ?? "") === value) return Promise.resolve(true);
    if (field === "subtasks") {
      const duplicate = duplicateSubtaskMessage(listOf<ChecklistItem>(value), subtasksOf(item));
      if (duplicate) {
        show(duplicate, "error");
        return Promise.resolve(false);
      }
    }
    setData((prev) => prev && { ...prev, items: prev.items.map((row) => row.id === item.id
      ? { ...row, data: { ...row.data, [field]: value, ...(clearsGroup ? { board_group: "" } : {}) } } : row) });
    const job: Promise<boolean> = (queues.current.get(item.id) ?? Promise.resolve(true)).then(async () => {
      try {
        const previous_value = ["tags", "subtasks", "signals"].includes(field) ? item.data[field] ?? "" : undefined;
        const saved = await request<Item>(`/audits/${tab}/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ field, value, previous_value }) });
        if (queues.current.get(item.id) === job) setData((prev) => prev && { ...prev, items: prev.items.map((row) => row.id === item.id ? saved : row) });
        return true;
      } catch (error) {
        // The old value goes back unless a newer edit has already replaced this one.
        setData((prev) => prev && { ...prev, items: prev.items.map((row) => row.id === item.id && (row.data[field] ?? "") === value
          ? { ...row, data: { ...row.data, [field]: item.data[field] ?? "", ...(clearsGroup && !row.data.board_group ? { board_group: item.data.board_group } : {}) } } : row) });
        show(error instanceof Error ? error.message : "Couldn't save", "error");
        return false;
      }
    });
    queues.current.set(item.id, job);
    return job;
  }, [tab, show]);

  // Subtasks from the Board and the Sheet: the whole list is saved; a deletion can be undone from the toast.
  const itemsNow = useRef(items);
  itemsNow.current = items;
  const saveSubtasks = useCallback((item: Item, next: ChecklistItem[]) => {
    const gone = checklist.removed(subtasksOf(item), next);
    void save(item, "subtasks", JSON.stringify(next));
    if (gone) show("Subtask deleted", "ok", { label: "Undo", run: () => {
      const now = itemsNow.current.find((row) => row.id === item.id);
      if (now) void save(now, "subtasks", JSON.stringify(checklist.restore(subtasksOf(now), gone)));
    } });
  }, [save, show]);

  const createCheck = async (values: Record<string, string>) => {
    try {
      const item = await request<Item>(`/audits/${tab}/items`, { method: "POST", body: JSON.stringify({ data: values }) });
      setData((prev) => prev && { ...prev, items: [item, ...prev.items.filter((row) => row.id !== item.id)] });
      setCreating(false);
      open(item.id);
      show(`${codeOf(item)} added`);
      return true;
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't add the check", "error");
      return false;
    }
  };
  /** + on a Board column or a Sheet section: a new check from just its name, saved at once (next free ID,
   *  the column's / section's status, priority, owner or subcategory). It stays where it was added. */
  const quickAdd = async (check: string, extra: Record<string, string>) => {
    const values = { code: nextCode(items, codePrefix), main_category: items[0]?.data.main_category || "Merchant Center", priority: "High", ...extra, check };
    try {
      const item = await request<Item>(`/audits/${tab}/items`, { method: "POST", body: JSON.stringify({ data: values }) });
      setData((prev) => prev && { ...prev, items: [item, ...prev.items.filter((row) => row.id !== item.id)] });
      show(`${codeOf(item)} added`, "ok", { label: "Open", run: () => open(item.id) });
      return true;
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't add the check", "error");
      return false;
    }
  };
  const addGroup = async (name: string, color?: string) => {
    try {
      const group = await request<AuditBoardGroup>(`/audits/${tab}/board-groups`, { method: "POST", body: JSON.stringify({ name, color }) });
      setData(prev => prev && { ...prev, board_groups: [...(prev.board_groups ?? []).filter(item => item.key !== group.key), group] });
      show(`${group.label} added`);
      return group;
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't add the group", "error");
      return null;
    }
  };
  const remove = async (list: Item[]) => {
    let done = 0;
    for (const item of list) {
      try {
        await request(`/audits/${tab}/items/${item.id}`, { method: "DELETE" });
        done += 1;
        setData((prev) => prev && { ...prev, items: prev.items.filter((row) => row.id !== item.id) });
        if (openId === item.id) open(null);
      } catch (error) { show(error instanceof Error ? error.message : `Couldn't delete ${codeOf(item)}`, "error"); }
    }
    setSelected(new Set());
    if (done) show(done === 1 ? `${codeOf(list[0])} moved to the Recycle Bin` : `${done} checks moved to the Recycle Bin`);
  };
  const removeColumn = async (column: AuditBoardGroup) => {
    if (deletingColumn) return;
    setDeletingColumn(true);
    try {
      await request(`/audits/${tab}/board-columns/${encodeURIComponent(column.key)}`, { method: "DELETE" });
      await load();
      setConfirmColumn(null);
      show(isTemplate && STATUS_KEYS.includes(column.key as Status) ? `Checks in ${column.label} deleted` : `${column.label} deleted`);
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't delete the column", "error");
    } finally {
      setDeletingColumn(false);
    }
  };
  const bulk = async (list: Item[], field: string, value: string, what: string) => {
    let done = 0;
    for (const item of list) if (await save(item, field, value)) done += 1;
    if (done) show(`${what} set on ${done} ${done === 1 ? "check" : "checks"}`);
  };

  /** Template E's "Create fix task": a Task Management task with the check's steps as subtasks. */
  const fixTask = async (item: Item) => {
    const code = codeOf(item);
    const steps = toolSteps(item);
    if (item.data.pass_criteria) steps.push(`Confirm: ${item.data.pass_criteria}`);
    try {
      const { id } = await createTask({
        connectionKey, label: `Fix ${code}: ${titleOf(item)}`.slice(0, 300), board_list: "TODO",
        priority: TASK_PRIORITY[item.data.priority] ?? "Medium", assigned_user: item.data.owner || undefined,
      }).unwrap();
      const ops: Op[] = [
        ...steps.map((text): Op => ({ target: "steps", op: "add", path: [], value: { id: newClientId("s"), text: text.slice(0, 500) } })),
        { target: "tags", op: "add", value: "Audit" },
        ...(item.data.code ? [{ target: "tags", op: "add", value: item.data.code.slice(0, 40) } as Op] : []),
      ];
      await applyOps({ connectionKey, id, ops }).unwrap();
      const note = [
        item.data.meaning && `What to count: ${item.data.meaning}`,
        item.data.pass_criteria && `Pass when: ${item.data.pass_criteria}`,
        `From audit check ${code}: ${window.location.origin}${pathname}?check=${item.id}`,
      ].filter(Boolean).join("\n\n");
      await patchTask({ connectionKey, id, patch: { note: note.slice(0, 20000) } }).unwrap();
      show(`Fix task created with ${steps.length} ${steps.length === 1 ? "subtask" : "subtasks"}`, "ok",
        { label: "Open task", run: () => navigate(`/task-management?task=${id}`) });
    } catch (error) {
      show(errorMessage(error), "error");
    }
  };

  const copy = (text: string, what: string) => void navigator.clipboard?.writeText(text).then(() => show(`${what} copied`), () => show(`Couldn't copy the ${what.toLowerCase()}`, "error"));
  const menuFor = (item: Item): MenuItem[] => [
    { label: "Open", icon: <ShieldCheck size={14} />, onSelect: () => open(item.id) },
    ...(canEdit ? [{ label: "Create fix task", icon: <ListPlus size={14} />, onSelect: () => void fixTask(item) }] : []),
    { label: "Copy ID", icon: <Hash size={14} />, onSelect: () => copy(item.data.code || String(item.id), "ID") },
    { label: "Copy link", icon: <Link2 size={14} />, onSelect: () => copy(`${window.location.origin}${pathname}?check=${item.id}`, "Link") },
    ...(canEdit ? [{ separator: true } as const, { label: "Delete", icon: <Trash2 size={14} />, danger: true, onSelect: () => setConfirm([item]) }] : []),
  ];
  const toggleDraftStatus = (value: Status) => setDraft((prev) => {
    const stat = new Set(prev.stat); if (stat.has(value)) stat.delete(value); else stat.add(value); return { ...prev, stat };
  });
  const toggleDraftPriority = (value: string) => setDraft((prev) => {
    const pri = new Set(prev.pri); if (pri.has(value)) pri.delete(value); else pri.add(value); return { ...prev, pri };
  });
  const draftChanged = [...draft.stat].join() !== [...quick.stat].join() || [...draft.pri].join() !== [...quick.pri].join();
  const anyFilter = group !== "all" || statusF || priorityF || ownerF || query || quick.stat.size || quick.pri.size || checkedRange.start || checkedRange.end;
  const changeCheckedRange = (start: string, end: string) => { setCheckedRange({ start, end }); setSelected(new Set()); };
  const checkedDates = calendarDateFilters(checkedRange.start, checkedRange.end, changeCheckedRange, {
    allowAll: true, presetsInCalendar: true, ariaLabel: "Filter by last checked date",
  });
  const reset = () => { setGroup("all"); setStatusF(""); setPriorityF(""); setOwnerF(""); setQuery(""); setQuick(emptyQuick()); setDraft(emptyQuick()); changeCheckedRange("", ""); };

  const chosen = rows.filter((r) => selected.has(r.id));
  const current = openId ? items.find((item) => item.id === openId) ?? null : null;
  const total = inGroup.length;
  const pct = (x: number) => (total ? Math.round((x / total) * 100) : 0);
  const errorsByGroup = GROUPS.map((g) => ({ g, v: countAll((i) => groupOf(i) === g.key && statusOf(i) === "error") })).sort((a, b) => b.v - a.v);
  const maxErrors = Math.max(1, ...errorsByGroup.map((x) => x.v));
  const viewProps = { rows, canEdit, people, save, saveSubtasks, menuFor, open, quickAdd, subcategories };
  // The bell: checks past their next-check date, and errors nobody owns yet.
  const bellSections: BellSection[] = [
    { title: "Overdue checks", items: items.filter(isLate).map((i) => ({ id: i.id, label: titleOf(i), note: `${codeOf(i)} · next check was ${shortDate(i.data.next_check)}` })) },
    { title: "Errors with no owner", items: items.filter((i) => statusOf(i) === "error" && !i.data.owner).map((i) => ({ id: i.id, label: titleOf(i), note: `${codeOf(i)} · ${i.data.subcategory || "Audit"}` })) },
  ];

  return (
    <PageLoadingBoundary scope="page" skeletonKey="task_management" name="Audit" loading={!data && !failed} error={failed}>
      <PC.Provider panelKey={panelKey} user={auth?.user} baseVisibility resizable defaultWidths={SHEET_WIDTHS}>
        <div className="tm-e tm-page oh-head">
          <div className="tm-top">
            <div className="tm-phead">
              <div>
                <PanelTitle className="tm-h1 max-lg:hidden">{title}</PanelTitle>
                <p className="tm-lead tm-lead-pills">
                  <span className="tm-lpill place"><ShieldCheck size={12} aria-hidden />{data?.audit.label ?? "Merchant Center"}</span>
                  {/* The search sits where the "Shared with child audits" and "Update status as you go" pills were. */}
                  {page === "checks" && <span className="tm-hsearch au-head-search"><SearchBox value={query} onChange={setQuery} placeholder="Search audit checks, keywords, tools…" /></span>}
                </p>
              </div>
              <div className="tm-row">
                {page === "checks" && <TemplateDateControls {...checkedDates} />}
                <BellMenu seenKey={tab === AUDIT_KEY ? "tdo.audit.bellSeen.v1" : `tdo.audit.${tab}.bellSeen.v1`} sections={bellSections} onOpen={(id) => { setPage("checks"); open(id); }} />
                {/* A template without a Google Sheet (Master Template) has nothing to connect. */}
                {hasSheet && <ViewSwitch label="Audit page" value={page} onChange={setPage} options={[
                  { key: "checks", label: "Checks", icon: <ListChecks size={15} /> },
                  { key: "connection", label: "Connection", icon: <Link2 size={15} /> },
                ]} />}
                {isTemplate && <AuditLookControl canEdit={canEdit} />}
                {canEdit && page === "checks" && <button type="button" className="tm-btn tm-cta" onClick={() => setCreating(true)}><Plus size={16} aria-hidden />{hasSheet ? "New audit check" : "New item"}</button>}
              </div>
            </div>
          </div>

          <div className={`tm-scroll ${page === "checks" ? "tm-hubfix" : ""}`}>
            {page === "connection" && data && hasSheet ? <AuditConnection auditKey={data.audit.parent_key ?? tab} label={data.audit.label} canEdit={canEdit && !data.audit.parent_key} onSynced={() => void load()} /> : (
            <div className="tm-hub">
              {/* KPI row — click a status to show only those checks */}
              <div className="tm-hkpis">
                <button type="button" className="tm-hk total" style={tone("#64748B")} onClick={() => setStatusF("")} title="Show every status">
                  <span className="tm-hkl">Total audit checks</span><div className="tm-hkv"><b>{total}</b></div>
                </button>
                {STATUSES.map((s) => {
                  const n = countBy((i) => statusOf(i) === s.key);
                  return (
                    <button key={s.key} type="button" aria-pressed={statusF === s.key} className={`tm-hk ${statusF === s.key ? "on" : ""}`} style={tone(s.color)}
                      onClick={() => setStatusF(statusF === s.key ? "" : s.key)} title={`Show ${s.label.toLowerCase()} checks`}>
                      <span className="tm-hkl">{s.kpi}</span>
                      <div className="tm-hkv"><b>{n}</b><small>{s.key === "passed" ? "↑ " : ""}{pct(n)}%</small></div>
                      <span className="tm-hki"><s.Icon size={16} aria-hidden /></span>
                    </button>
                  );
                })}
                <div className="tm-hk wide" style={tone("#E5484D")}>
                  <span className="tm-hkl">Errors by category</span>
                  <div className="tm-ebars">
                    {errorsByGroup.map(({ g, v }) => (
                      <button key={g.key} type="button" title={`${g.label}: ${v} ${v === 1 ? "error" : "errors"}`} onClick={() => { setGroup(g.key); setStatusF("error"); }}>
                        <em>{g.label}</em><span style={{ ...tone(g.color), ["--w" as string]: `${v ? Math.max(8, (v / maxErrors) * 100) : 0}%` }} /><small>{v}</small>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="au-grid">
                <section className="tm-hmain">
                  <div className="tm-htools au-tools">
                    <ViewSwitch label="View" value={view} onChange={changeView} options={[
                      { key: "sheet", label: "Sheet", icon: <Sheet size={15} /> },
                      { key: "board", label: "Board", icon: <SquareKanban size={15} /> },
                    ]} />
                    <DropPanel label="Quick filters" icon={<SlidersHorizontal size={14} aria-hidden />} badge={quick.stat.size + quick.pri.size}
                      onOpenChange={(o) => { if (o) setDraft({ stat: new Set(quick.stat), pri: new Set(quick.pri) }); }}>
                      {(close) => (
                        <section className="tm-qf" aria-label="Quick filters">
                          <div className="tm-qfh"><b>Quick filters</b>
                            {(quick.stat.size > 0 || quick.pri.size > 0 || draftChanged) && (
                              <button type="button" className="tm-ibtn sm" aria-label="Clear quick filters" title="Clear quick filters" onClick={() => { setQuick(emptyQuick()); setDraft(emptyQuick()); }}><X size={14} /></button>
                            )}
                          </div>
                          <div className="tm-qfc">
                            <div>
                              <span className="tm-qft">Status</span>
                              {STATUSES.map((s) => (
                                <label key={s.key}><input type="checkbox" checked={draft.stat.has(s.key)} onChange={() => toggleDraftStatus(s.key)} />{s.label}<em>{countBy((i) => statusOf(i) === s.key)}</em></label>
                              ))}
                            </div>
                            <div>
                              <span className="tm-qft">Priority</span>
                              {PRIORITIES.map((p) => (
                                <label key={p}><input type="checkbox" checked={draft.pri.has(p)} onChange={() => toggleDraftPriority(p)} />{p}<em>{countBy((i) => i.data.priority === p)}</em></label>
                              ))}
                            </div>
                          </div>
                          <button type="button" className="tm-btn sm tm-qfa" disabled={!draftChanged}
                            onClick={() => { setQuick({ stat: new Set(draft.stat), pri: new Set(draft.pri) }); show("Filters applied"); close(); }}>Apply filters</button>
                        </section>
                      )}
                    </DropPanel>
                    <ChoiceMenu label="Status" value={statusF} options={["", ...STATUS_KEYS] as (Status | "")[]} onPick={setStatusF}
                      render={(k) => <span className="tm-srcopt">{k ? STATUS[k].label : "All status"}</span>} />
                    <ChoiceMenu label="Priority" value={priorityF} options={["", ...PRIORITIES]} onPick={setPriorityF}
                      render={(p) => <span className="tm-srcopt">{p || "All priority"}</span>} />
                    <ChoiceMenu label="Owner" value={ownerF} options={["", ...owners]} onPick={setOwnerF}
                      render={(o) => <span className="tm-srcopt">{o || (owners.length ? "All owners" : "No owners yet")}</span>} />
                    {view === "sheet" && <>
                      <ChoiceMenu label="Group by" value={groupBy} options={GROUP_BYS} onPick={changeGroupBy}
                        render={(g) => <span className="tm-srcopt"><Layers size={14} aria-hidden />Group: {GROUP_BY_LABEL[g]}</span>} />
                      <ChoiceMenu label="Sort" value={sortBy} options={SORTS} onPick={changeSort}
                        render={(s) => <span className="tm-srcopt"><ArrowUpDown size={14} aria-hidden />Sort: {SORT_LABEL[s]}</span>} />
                    </>}
                    <button type="button" className="tm-btn ghost sm tm-hreset" disabled={!anyFilter} onClick={reset}><RotateCcw size={14} aria-hidden />Reset</button>
                    <span className="flex-1" />
                    {view === "sheet" && <PC.Toolbar />}
                  </div>

                  {view === "sheet" && chosen.length > 0 && (
                    <div className="tm-bulk" role="toolbar" aria-label="Selected checks">
                      <b>{chosen.length} selected</b>
                      {canEdit && <>
                        <ChoiceMenu label="Set status" value={"" as Status | ""} options={STATUS_KEYS} onPick={(k) => void bulk(chosen, "status", k, "Status")}
                          render={(k) => (k ? <StatusPill status={k} /> : <span className="tm-srcopt">Set status</span>)} />
                        <ChoiceMenu label="Set priority" value="" options={PRIORITIES as readonly string[]} onPick={(p) => void bulk(chosen, "priority", p, "Priority")}
                          render={(p) => (p ? <PriorityPill value={p} /> : <span className="tm-srcopt">Set priority</span>)} />
                        <span className="tm-bulkowner"><User size={14} aria-hidden />
                          <PersonMenu value={null} people={people} onPick={(name) => void bulk(chosen, "owner", name, "Owner")} /></span>
                        <button type="button" className="tm-btn ghost sm" onClick={() => setConfirm(chosen)}><Trash2 size={14} aria-hidden />Delete</button>
                      </>}
                      <button type="button" className="tm-btn ghost sm" onClick={() => setSelected(new Set())}>Clear selection</button>
                    </div>
                  )}

                  {!rows.length && (view === "sheet" || anyFilter) && <div className="tm-empty">No audit checks match these filters. {anyFilter && <button type="button" className="tm-link" onClick={reset}>Reset filters</button>}</div>}
                  {view === "board" ? <div className="tm-hbody"><AuditBoard {...viewProps} groups={data?.board_groups ?? []}
                    allItems={items} hiddenColumns={Object.keys(data?.hidden_board_columns ?? {})} showEmptyStatuses={isTemplate}
                    onAddGroup={canEdit ? addGroup : undefined} onDeleteColumn={canEdit ? setConfirmColumn : undefined} /></div>
                    : rows.length > 0 && <AuditSheet {...viewProps} openId={openId} selected={selected} onSelect={setSelected} groupBy={groupBy} sortBy={sortBy} />}

                  <div className="tm-hfoot">
                    <span>{rows.length} of {total} checks</span>
                  </div>
                </section>
              </div>
            </div>
            )}
          </div>

          {current && data && (
            <AuditPopup key={current.id} item={current} label={data.audit.label} fields={fields} canEdit={canEdit} rows={rows} people={people}
              auditKey={tab} allTags={allTags} save={save} onOpen={open} menu={menuFor(current)}
              signalSlot={<CheckSignals item={current} canEdit={canEdit} save={save} />} />
          )}
          {openId && data && !current && <MissingCheck onClose={() => open(null)} />}
          {creating && data && (
            <NewCheck items={items} codePrefix={codePrefix} fields={fields} subcategories={subcategories} defaultGroup={group} onCancel={() => setCreating(false)} onCreate={createCheck} />
          )}
          {confirm && (
            <ConfirmDialog open title={confirm.length === 1 ? "Delete this check?" : `Delete ${confirm.length} checks?`} size="md" confirmVariant="solid"
              confirmLabel="Delete" cancelLabel={confirm.length === 1 ? "Keep it" : "Keep them"}
              detail={<><strong className="font-mono">{confirm.slice(0, 6).map(codeOf).join(", ")}{confirm.length > 6 ? "…" : ""}</strong> will move to the Recycle Bin.{isTemplate && " Inherited checks will also disappear from child audits."} An admin can restore {confirm.length === 1 ? "it" : "them"} from Settings › Recycle Bin.</>}
              onCancel={() => setConfirm(null)} onConfirm={() => { const list = confirm; setConfirm(null); void remove(list); }} />
          )}
          {confirmColumn && <ConfirmDialog open title={isTemplate && STATUS_KEYS.includes(confirmColumn.key as Status)
            ? `Delete checks in ${confirmColumn.label}?` : `Delete ${confirmColumn.label} column?`} confirmLabel="Delete" cancelLabel="Cancel"
            size="md" confirmVariant="solid" busy={deletingColumn}
            detail={isTemplate ? "The checks in this column will move to the Recycle Bin. Their inherited copies will also disappear from child dashboards."
              : "This removes the column and moves its checks to the Recycle Bin on this dashboard."}
            onCancel={() => setConfirmColumn(null)} onConfirm={() => void removeColumn(confirmColumn)} />}
          <NoticeToast notice={notice} onDismiss={dismiss} />
        </div>
      </PC.Provider>
    </PageLoadingBoundary>
  );
}

type ViewProps = {
  rows: Item[]; canEdit: boolean; people: string[];
  save: (item: Item, field: string, value: string) => Promise<boolean>;
  saveSubtasks: (item: Item, next: ChecklistItem[]) => void;
  menuFor: (item: Item) => MenuItem[]; open: (id: number) => void;
  quickAdd: (check: string, extra: Record<string, string>) => Promise<boolean>; subcategories: string[];
};


// ---------------------------------------------------------------- Sheet
/** Task Template's sheet for audit checks: folding sections (by status, category, priority or owner),
 *  one compact line per check, the ID and Check columns pinned while it scrolls sideways.
 *  Tick rows for bulk changes; hide / move / resize columns from the Columns button. */
function AuditSheet({ rows, canEdit, people, save, saveSubtasks, menuFor, open, quickAdd, subcategories, openId, selected, onSelect, groupBy, sortBy }: ViewProps & {
  openId: number | null; selected: Set<number>; onSelect: (next: Set<number>) => void; groupBy: GroupBy; sortBy: SortBy;
}) {
  const all = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const some = rows.some((r) => selected.has(r.id));
  const head = useRef<HTMLInputElement>(null);
  useEffect(() => { if (head.current) head.current.indeterminate = some && !all; }, [some, all]);
  const toggle = (id: number) => { const next = new Set(selected); if (next.has(id)) next.delete(id); else next.add(id); onSelect(next); };
  const groups = useMemo(() => groupChecks(sortChecks(rows, sortBy), groupBy), [rows, sortBy, groupBy]);
  // Folded sections are each person's own view, remembered per grouping ("status:passed").
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(readList(SHEET_COLLAPSED_KEY)));
  const toggleGroup = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    writeList(SHEET_COLLAPSED_KEY, [...next]);
    return next;
  });
  // The ID and Check columns stay put when the sheet scrolls sideways; Check sits right after ID,
  // whose width the person can drag, so measure it (as Task Template does).
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sheet.current;
    if (!el) return;
    let first: HTMLTableCellElement | null = null;
    const set = () => {
      const current = el.querySelector<HTMLTableCellElement>("thead th");
      if (first !== current) {
        if (first) watch.unobserve(first);
        first = current;
        if (first) watch.observe(first);
      }
      if (first?.offsetWidth) el.style.setProperty("--c1w", `${first.offsetWidth}px`);
    };
    const watch = new ResizeObserver(set);
    watch.observe(el);
    set();
    return () => watch.disconnect();
  });
  const span = SHEET_COLUMNS.length + 1;
  return (
    <div className="tm-sheet tm-mainsheet au-sheet" ref={sheet}>
      <ColorableTable id="AuditPage-1"><table>
        <thead>
          <tr>
            <PC.Headers>{SHEET_COLUMNS.map((label) => label === "ID"
              ? <th key={label} scope="col"><span className="inline-flex items-center gap-2">
                  <input ref={head} type="checkbox" checked={all} aria-label="Select all checks" onClick={stop}
                    onChange={() => onSelect(all ? new Set() : new Set(rows.map((r) => r.id)))} />ID</span></th>
              : <th key={label} scope="col">{label}</th>)}</PC.Headers>
            <th className="tm-sheetact"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => {
            const key = `${groupBy}:${group.key}`;
            const closed = groupBy !== "none" && collapsed.has(key);
            return [
              groupBy !== "none" && (
                <tr key={`g:${key}`} className="tm-sgroup" style={{ ["--g" as string]: group.color }}>
                  <PC.Span><td colSpan={span}>
                    <button type="button" className="inline-flex cursor-pointer items-center gap-2" aria-expanded={!closed} onClick={() => toggleGroup(key)}>
                      {closed ? <ChevronRight size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}
                      <span className="tm-head-font" style={{ color: group.color }}>{group.label}</span>
                      <span className="tm-n">{group.rows.length}</span>
                    </button>
                  </td></PC.Span>
                </tr>
              ),
              ...(closed ? [] : group.rows.map((item) => (
                <AuditSheetRow key={item.id} item={item} canEdit={canEdit} people={people} save={save} saveSubtasks={saveSubtasks} menuFor={menuFor} open={open}
                  quickAdd={quickAdd} subcategories={subcategories}
                  picked={selected.has(item.id) || openId === item.id} checked={selected.has(item.id)} onCheck={toggle} span={span} />
              ))),
              // "+ Add check" at the end of each section, as in Task Management: the new check joins this section.
              !closed && canEdit && (
                <tr key={`add:${key}`} className="tm-subrow tm-steprow">
                  <PC.Span><td colSpan={span}>
                    {/* Pinned under the (sticky) Check column so it doesn't drift away when the sheet scrolls sideways. */}
                    <div style={{ position: "sticky", left: "var(--c1w, 0px)", marginLeft: "var(--c1w, 0px)", width: "min(420px, 60vw)" }}>
                      <NewItemBox autoFocus={false} placeholder="New check name, then Enter" label={`New check in ${group.label}`}
                        onAdd={(check) => quickAdd(check, sectionValues(groupBy, group.key, subcategories))} />
                    </div>
                  </td></PC.Span>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table></ColorableTable>
    </div>
  );
}

/** A check's row, then (opened from the subtask chip) its subtasks as rows under it, as in Task Template's sheet. */
function AuditSheetRow({ item, canEdit, people, save, saveSubtasks, menuFor, open, picked, checked, onCheck, span }: Omit<ViewProps, "rows"> & {
  item: Item; picked: boolean; checked: boolean; onCheck: (id: number) => void; span: number;
}) {
  const g = GROUP[groupOf(item)];
  const text = (value?: string) => (value ? <span className="line-clamp-2" title={value}>{value}</span> : <span className="tm-muted">—</span>);
  const subs = subtasksOf(item);
  const [showSubs, setShowSubs] = useState(false);
  const setSubs = (next: ChecklistItem[]) => saveSubtasks(item, next);
  return (
    <>
    <tr className={`tm-row-click ${picked ? "tm-picked" : ""} ${statusOf(item) === "passed" ? "is-done" : ""}`} style={tone(g.color, "--g")} data-g="" data-late={needsAttention(item) ? "" : undefined} onClick={() => open(item.id)}>
      <PC.Cells rowId={item.id}>
        <td><span className="inline-flex items-center gap-2">
          <input type="checkbox" checked={checked} aria-label={`Select ${codeOf(item)}`} onClick={stop} onChange={() => onCheck(item.id)} />
          <span className="tm-mono">{codeOf(item)}</span>
        </span></td>
        <td className="tw"><span className="flex min-w-0 items-center justify-center gap-1.5 text-center">
          <b className="line-clamp-2 min-w-0" title={titleOf(item)}>{titleOf(item)}</b>
          <SubtaskChip count={subs.length} open={showSubs} onToggle={() => setShowSubs((v) => !v)} name={codeOf(item)} canAdd={canEdit} />
          <span className="shrink-0" onClick={stop}><CheckSignals item={item} canEdit={canEdit} save={save} /></span>
          <Glance row due={countdownOf(item.data.next_check, statusOf(item) === "passed")} light={item.data.priority ? { text: item.data.priority, color: PRIORITY_COLOR[item.data.priority] ?? "#A0A3B1" } : null} />
        </span></td>
        <td><span className="tm-gchip" style={tone(g.color)} title={item.data.main_category || g.label}><g.Icon size={13} aria-hidden />{g.label}</span></td>
        <td onClick={stop}><StatusCell status={statusOf(item)} canEdit={canEdit} onPick={(s) => void save(item, "status", s)} /></td>
        <td onClick={stop}><PriorityCell value={item.data.priority ?? ""} canEdit={canEdit} onPick={(p) => void save(item, "priority", p)} /></td>
        <td onClick={stop}><PersonMenu compact value={item.data.owner || null} people={people} disabled={!canEdit} onPick={(name) => void save(item, "owner", name)} /></td>
        <td><Progress item={item} /></td>
        <td><NextCheck item={item} /></td>
        <td>{item.data.subcategory || <span className="tm-muted">—</span>}</td>
        <td className="note">{text(item.data.tool)}</td>
        <td className="note">{text(item.data.meaning)}</td>
        <td className="note">{text(item.data.pass_criteria)}</td>
        <td><TagChips tags={tagsOf(item)} /></td>
        <td className="tm-muted">{item.updated_at ? shortDate(item.updated_at) : "—"}</td>
      </PC.Cells>
      <td className="tm-sheetact" onClick={stop}><RowMenu items={menuFor(item)} label={`Actions for ${codeOf(item)}`} /></td>
    </tr>
    {showSubs && subs.map((sub) => (
      <tr key={sub.id} className="tm-subrow tm-steprow">
        <PC.Cells rowId={`${item.id}:${sub.id}`}>
          {SHEET_COLUMNS.map((label) => label === "Check"
            ? <td key={label} className="tw"><SubtaskLine list={subs} sub={sub} canEdit={canEdit} onChange={setSubs} /></td>
            : <td key={label} />)}
        </PC.Cells>
        <td className="tm-sheetact" />
      </tr>
    ))}
    {showSubs && canEdit && (
      <tr className="tm-subrow tm-steprow">
        <PC.Span><td colSpan={span} style={{ paddingLeft: "var(--c1w, 0px)" }}>
          <SubtaskAdder list={subs} canEdit={canEdit} onChange={setSubs} autoFocus={!subs.length}
            onDismiss={() => { if (!subs.length) setShowSubs(false); }} />
        </td></PC.Span>
      </tr>
    )}
    </>
  );
}

// ---------------------------------------------------------------- Board
/** Customize › Late checks "Stand out": a check in Error, or past its next check (the audit's own "needs attention"). */
const needsAttention = (item: Item) => statusOf(item) === "error" || isLate(item);
/** Template E's audit board: one column per status; drag a card to switch it. */
// Board column order and collapsed columns are each person's own view (like Task Management's status board).
const AUDIT_COL_ORDER_KEY = "tdo.audit.boardOrder.v1";
const AUDIT_COL_COLLAPSED_KEY = "tdo.audit.boardCollapsed.v1";
const readList = (key: string): string[] => { try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
const writeList = (key: string, value: string[]) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not remembered */ } };

function AuditBoard({ rows, canEdit, save, saveSubtasks, menuFor, open, quickAdd, groups, onAddGroup, allItems, hiddenColumns, showEmptyStatuses, onDeleteColumn }: ViewProps & {
  groups: AuditBoardGroup[]; onAddGroup?: (name: string, color?: string) => Promise<AuditBoardGroup | null>;
  allItems: Item[]; hiddenColumns: string[]; showEmptyStatuses: boolean; onDeleteColumn?: (column: AuditBoardGroup) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [addingIn, setAddingIn] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const groupKeys = new Set(groups.map(group => group.key));
  const columnOf = (item: Item) => groupKeys.has(item.data.board_group) ? item.data.board_group : statusOf(item);
  const { dragging, start } = useCardDrag({
    enabled: canEdit, onOver: setOver,
    onDrop: (key, id) => {
      const item = rows.find(row => row.id === id);
      if (item && columnOf(item) !== key) void save(item, groupKeys.has(key) ? "board_group" : "status", key);
    },
  });
  const [order, setOrder] = useState<string[]>(() => readList(AUDIT_COL_ORDER_KEY));
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(readList(AUDIT_COL_COLLAPSED_KEY)));
  const [moving, setMoving] = useState<string | null>(null);
  const [colOver, setColOver] = useState<string | null>(null);
  const rank = (key: string) => { const i = order.indexOf(key); return i < 0 ? 99 : i; };
  const occupiedColumns = new Set(allItems.map(columnOf));
  const visibleStatuses = STATUSES.filter(status => showEmptyStatuses || occupiedColumns.has(status.key));
  const visibleGroups = groups.filter(group => occupiedColumns.has(group.key) || !hiddenColumns.includes(group.key));
  const columns = [...visibleStatuses, ...visibleGroups].sort((x, y) => rank(x.key) - rank(y.key));
  const revealColumn = useRevealBoardColumn(strip, columns);
  const moveColumn = (from: string, to: string) => {
    const keys = columns.map((c) => c.key as string);
    const a = keys.indexOf(from), b = keys.indexOf(to);
    if (a < 0 || b < 0 || a === b) return;
    keys.splice(b, 0, keys.splice(a, 1)[0]);
    setOrder(keys);
    writeList(AUDIT_COL_ORDER_KEY, keys);
  };
  const toggleCollapsed = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    writeList(AUDIT_COL_COLLAPSED_KEY, [...next]);
    return next;
  });
  return (
    <div className="tm-kwrap au-kboard">
    <BoardArrows strip={strip} />
    <div className="tm-kan tm-audit-board" ref={strip}>
      {columns.map((s) => {
        const list = rows.filter(row => columnOf(row) === s.key);
        if (collapsed.has(s.key)) {
          return (
            <button key={s.key} type="button" className="tm-kcol tm-kcol-min" style={tone(s.color)} onClick={() => { toggleCollapsed(s.key); revealColumn(s.key); }}
              data-col={canEdit ? s.key : undefined} title={`Expand ${s.label}`} aria-label={`Expand ${s.label} column (${list.length} checks)`}>
              <ChevronsRight size={14} aria-hidden />
              <span className="tm-kmin-label"><span className="tm-glabel" style={tone(s.color)}>{s.label}</span></span>
              <span className="tm-n">{list.length}</span>
            </button>
          );
        }
        return (
          <div key={s.key} data-board-column={s.key} data-col={canEdit ? s.key : undefined}
            className={`tm-kcol ${over === s.key ? "over" : ""} ${moving === s.key ? "moving" : ""} ${colOver === s.key && moving !== s.key ? "colover" : ""}`} style={tone(s.color)}
            onDragOver={moving ? (e) => { e.preventDefault(); setColOver(s.key); } : undefined}
            onDrop={moving ? (e) => { e.preventDefault(); moveColumn(moving, s.key); setMoving(null); setColOver(null); } : undefined}>
            <div className="tm-kh tm-kh-drag" draggable title="Drag to move this column"
              onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.key); setMoving(s.key); }}
              onDragEnd={() => { setMoving(null); setColOver(null); }}>
              <span className="tm-glabel" style={tone(s.color)}>{s.label}</span><span className="tm-n">{list.length}</span>
              <span className="flex-1" />
              <span className="tm-kh-acts">
                {canEdit && <BoardAddButton label={`New check in ${s.label}`} onClick={() => setAddingIn(s.key)} />}
                <button type="button" className="tm-ibtn sm" aria-label={`Collapse ${s.label} column`} title="Collapse column" onClick={() => toggleCollapsed(s.key)}><ChevronsLeft size={14} /></button>
                {onDeleteColumn && <BoardDeleteButton label={showEmptyStatuses && !groupKeys.has(s.key) ? `Delete checks in ${s.label}` : `Delete ${s.label} column`} onClick={() => onDeleteColumn(s)} />}
              </span>
            </div>
            <div className="tm-kbody">
              {addingIn === s.key && (
                <div className="tm-kcard au-addcard">
                  <NewItemBox placeholder="New check name, then Enter" label="New check name" onClose={() => setAddingIn(null)}
                    onAdd={(check) => quickAdd(check, groupKeys.has(s.key) ? { board_group: s.key } : s.key === "open" ? {} : { status: s.key })} />
                </div>
              )}
              {list.map((item) => (
                <AuditCard key={item.id} item={item} color={s.color} canEdit={canEdit} dragging={dragging === item.id} onPointerDown={(e) => start(e, item.id)}
                  menuFor={menuFor} open={open} save={save} saveSubtasks={saveSubtasks} />
              ))}
              {!list.length && <p className="tm-muted px-1 py-4 text-center text-[12px]">{canEdit ? "Drop a check here" : "No checks"}</p>}
            </div>
          </div>
        );
      })}
    {onAddGroup && <AddGroupColumn onAdd={async (name, color) => {
      const group = await onAddGroup(name, color);
      if (!group) return false;
      revealColumn(group.key);
      return true;
    }} />}
    </div>
    </div>
  );
}

/** One board card. ⊕ (on hover) adds a subtask and "▸ N subtasks" opens them, as on Task Management's cards. */
function AuditCard({ item, color, canEdit, dragging, onPointerDown, menuFor, open, save, saveSubtasks }: Pick<ViewProps, "canEdit" | "menuFor" | "open" | "save" | "saveSubtasks"> & {
  item: Item; color: string; dragging: boolean; onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
}) {
  const subs = subtasksOf(item);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  return (
    <article className={`tm-kcard tm-card-action-host relative ${dragging ? "drag" : ""} ${statusOf(item) === "passed" ? "is-done" : ""}`} data-late={needsAttention(item) ? "" : undefined} onPointerDown={onPointerDown}
      onClick={() => open(item.id)} role="button" tabIndex={0} aria-label={`Open ${codeOf(item)}`}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) open(item.id); }}>
      {/* As on Task Management's cards: the name on top, where the hover bar (⊕ add subtask · ✎ rename · ⋯)
          sits over it; the chips that change things go below, so the bar never covers one. */}
      <div className="tm-kc2-acts" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
        {canEdit && <AddSubtaskButton className="tm-kact" name={codeOf(item)} count={subs.length} onClick={() => setAdding(true)} />}
        {canEdit && <BoardEditButton label={`Rename ${codeOf(item)}`} title="Rename" onClick={() => setRenaming(true)} />}
        <RowMenu items={menuFor(item)} label={`Actions for ${codeOf(item)}`} alwaysVisible align="end" followAnchor />
      </div>
      {renaming
        ? <span className="flex" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
            <InlineRename value={titleOf(item)} max={500} placeholder="Check name" onCancel={() => setRenaming(false)}
              onSave={(text) => { setRenaming(false); void save(item, "check", text); }} />
          </span>
        : <div className="tm-ktitle">{titleOf(item)}<Glance due={countdownOf(item.data.next_check, statusOf(item) === "passed")}
            light={item.data.priority ? { text: item.data.priority, color: PRIORITY_COLOR[item.data.priority] ?? "#A0A3B1" } : null}
            next={subs.find((x) => !x.done)?.text ?? null} steps={{ done: subs.filter((x) => x.done).length, total: subs.length }} /></div>}
      <div className="flex min-w-0 items-center gap-1.5">
        <GroupChip group={groupOf(item)} />
        {/* Priority changes from the card itself, as on Task Management's cards (and in the Sheet). */}
        <span className="inline-flex" data-field="priority" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
          <PriorityCell value={item.data.priority ?? ""} canEdit={canEdit} onPick={(p) => void save(item, "priority", p)} />
        </span>
      </div>
      <div className="tm-kmeta">
        <span className="contents" data-field="people">{item.data.owner ? <span title={item.data.owner}><Avatar name={item.data.owner} /></span> : <span className="tm-emptyav" title="No owner yet" aria-label="No owner yet" />}</span>
        {item.data.next_check && <span className={`tm-kd ${isLate(item) ? "tm-late" : ""}`} data-field="due" title={isLate(item) ? "Overdue" : "Next check"}><CalendarDays size={13} aria-hidden />{shortDate(item.data.next_check)}</span>}
        <span className="tm-hprog" title={`${progressOf(item)}% done${subs.length ? ` · ${subs.filter((x) => x.done).length}/${subs.length} subtasks` : ""}`}>
          <span style={{ width: `${progressOf(item)}%`, ...tone(color) }} /></span>
        <CheckSignals item={item} canEdit={canEdit} save={save} />
      </div>
      <div className="tm-kcchips">
        <span className="tm-kchip muted" data-field="marks" title={`ID ${codeOf(item)}`}>{codeOf(item)}</span>
        {item.data.meaning && <span className="tm-kchip icon" data-field="marks" title="Has a description"><AlignLeft size={13} aria-label="Has a description" /></span>}
        {tagsOf(item).length > 0 && <span className="contents" data-field="tags"><TagChips tags={tagsOf(item)} max={3} /></span>}
      </div>
      <CardSubtasks list={subs} canEdit={canEdit} onChange={(next) => saveSubtasks(item, next)} adding={adding} onAdding={setAdding} />
    </article>
  );
}

// ---------------------------------------------------------------- pop-up
function AuditPopup({ item, label, fields, canEdit, rows, people, auditKey, allTags, save, onOpen, menu, signalSlot }: {
  item: Item; label: string; fields: AuditField[]; canEdit: boolean; rows: Item[]; people: string[]; allTags: string[];
  save: (item: Item, field: string, value: string) => Promise<boolean>; onOpen: (id: number | null) => void;
  menu: MenuItem[]; auditKey: string;
  /** The check's signals, shown by its name (as on the board). */
  signalSlot?: ReactNode;
}) {
  const layout = useBlockLayout(AUDIT_CATALOG);
  const { tabs: tabItems, inOverview } = useLayoutTabs(layout.layout);
  const [tab, setTab] = useState<AuditBlock>("overview");
  const [panel, setPanel] = useState<"tabs" | "add" | null>(null);
  const subtasks = subtasksOf(item);
  const tags = tagsOf(item);
  const steps = toolSteps(item);
  const status = statusOf(item);
  const index = rows.findIndex((row) => row.id === item.id);
  const history = useHistory(auditKey, item.id, item.updated_at);
  const setSubtasks = (next: ChecklistItem[]) => void save(item, "subtasks", JSON.stringify(next));
  const setTags = (next: string[]) => void save(item, "tags", JSON.stringify(next));
  const stepsAsSubtasks = () => setSubtasks([...subtasks, ...steps.map((text) => ({ id: newClientId("s"), text: text.slice(0, 500), done: false }))]);
  const textFields = fields.filter((f) => f.kind === "text");
  const labelOf = (key: string) => fields.find((f) => f.key === key)?.label ?? key;
  // A detail block someone added (as a tab or inside Overview) shows its field there; otherwise Overview shows it.
  const added = (id: AuditBlock) => layout.layout.some((it) => it.id === id && !it.hidden);
  const edited = item.updated_by && item.updated_by !== "seed" && item.updated_by !== "sheet import";
  const activeTab = tabItems.some((t) => t.id === tab) ? tab : "overview";

  const whereSteps = steps.length > 0 && (
    <div className="tm-awsteps">
      <div className="tm-sh"><b>Steps</b><span className="tm-muted text-[12.5px]">Follow these in order</span>
        {canEdit && !subtasks.length && <button type="button" className="tm-btn ghost sm ml-auto" onClick={() => { stepsAsSubtasks(); setTab("subtasks"); }}><ListPlus size={14} aria-hidden />Add as subtasks</button>}
      </div>
      <ol className="tm-nsteps">{steps.map((x, j) => <li key={`${j}-${x}`}><span>{j + 1}</span><p>{x}</p></li>)}</ol>
    </div>
  );
  const fieldBox = (key: string) => (
    <NotesBox key={key} title={labelOf(key)} label={labelOf(key)} value={item.data[key] ?? ""} disabled={!canEdit}
      placeholder={`Add ${labelOf(key).toLowerCase()}. Saves on its own.`} onSave={(v) => save(item, key, v)} />
  );

  const content = (id: AuditBlock): ReactNode => {
    switch (id) {
      case "overview":
        return (
          <div className="flex flex-col gap-5">
            <div className="tm-ntip"><b>How to use this check</b>
              <p>Follow the steps under <i>Where to look</i>, count what is listed under <i>What to count</i>, then switch the status.</p></div>
            <div className="tm-atiles">
              <div className="tm-atile" style={tone("#64748B", "--t")}><span>ID</span><b className="font-mono">{codeOf(item)}</b></div>
              <div className="tm-atile" style={tone(GROUP[groupOf(item)].color, "--t")}><span>Category</span><b>{item.data.subcategory || "—"}</b>
                <small>{GROUP[groupOf(item)].label}{item.data.main_category ? ` · ${item.data.main_category}` : ""}</small></div>
              <div className="tm-atile" style={tone(PRIORITY_COLOR[item.data.priority] ?? "#A0A3B1", "--t")}><span>Priority</span>
                <PriorityCell value={item.data.priority ?? ""} canEdit={canEdit} onPick={(p) => void save(item, "priority", p)} /></div>
              <div className="tm-atile" style={tone(STATUS[status].color, "--t")}><span>Status</span>
                <StatusCell status={status} canEdit={canEdit} onPick={(s) => void save(item, "status", s)} />
                <small><User size={12} aria-hidden />{item.data.owner || "No owner yet"}</small></div>
            </div>
            <div className="tm-fgrid2">
              <div className="tm-fcol">
                {textFields.map((f) => (
                  <Field key={f.key} icon={f.key === "code" ? <Hash size={15} /> : <Layers size={15} />} label={f.label}>
                    {f.key === "code"  // the ID is fixed once a check exists
                      ? <span className="tm-idchip" title="IDs can't be changed">{item.data.code || "—"}</span>
                      : <CommitInput label={f.label} value={item.data[f.key] ?? ""} disabled={!canEdit} placeholder="—" max={200} onSave={(v) => void save(item, f.key, v)} />}
                  </Field>
                ))}
                <Field icon={<ShieldCheck size={15} />} label="Last change">
                  <span className="tm-muted">{edited ? `${item.updated_by} · ${timeAgo(utc(item.updated_at))}` : "Original audit"}</span>
                </Field>
              </div>
              <div className="tm-fcol">
                <Field icon={<User size={15} />} label="Owner">
                  <PersonMenu value={item.data.owner || null} people={people} disabled={!canEdit} onPick={(name) => void save(item, "owner", name)} />
                </Field>
                <Field icon={<CalendarDays size={15} />} label="Last checked">
                  <input type="date" value={item.data.last_checked ?? ""} max={localToday()} disabled={!canEdit} aria-label="Last checked"
                    onChange={(e) => void save(item, "last_checked", e.target.value)} />
                </Field>
                <Field icon={<CalendarDays size={15} />} label="Next check">
                  <input type="date" value={item.data.next_check ?? ""} min={[localToday(), item.data.last_checked ?? ""].sort().pop()} max="2100-12-31" disabled={!canEdit} aria-label="Next check"
                    onChange={(e) => void save(item, "next_check", e.target.value)} />
                  {isLate(item) && <span className="tm-late text-[12px]">Overdue</span>}
                </Field>
                <Field icon={<ListChecks size={15} />} label="Progress"><Progress item={item} /></Field>
              </div>
            </div>
            <div className="tm-ov-anotes flex flex-col gap-5">
              {!added("where") && (whereSteps || item.data.tool) && <div className="flex flex-col gap-3">{whereSteps}{fieldBox("tool")}</div>}
              {!added("count") && fieldBox("meaning")}
              {!added("pass") && fieldBox("pass_criteria")}
            </div>
            {inOverview.map((it) => (
              <section key={it.id} className="tm-tsec">
                <div className="tm-tsech">{AUDIT_BLOCKS[it.id].icon}<b className="font-medium">{AUDIT_BLOCKS[it.id].label}</b></div>
                {content(it.id)}
              </section>
            ))}
          </div>
        );
      case "subtasks":
        return (
          <div className="flex flex-col gap-3">
            {canEdit && !subtasks.length && steps.length > 0 && (
              <div className="tm-ntip flex flex-wrap items-center gap-3"><span className="flex-1 text-[12.5px]">This check has {steps.length} steps under <i>Where to look</i>.</span>
                <button type="button" className="tm-btn ghost sm" onClick={stepsAsSubtasks}><ListPlus size={14} aria-hidden />Use them as subtasks</button></div>
            )}
            <ChecklistTab title="Subtasks" hint="Break this check into small steps" placeholder="Add a subtask, then Enter" items={subtasks} canEdit={canEdit}
              onToggle={(s) => setSubtasks(subtasks.map((x) => x.id === s.id ? { ...x, done: !x.done } : x))}
              onAdd={(text, id) => setSubtasks([...subtasks, { id: id || newClientId("s"), text, done: false }])}
              onRename={(s, text) => setSubtasks(subtasks.map((x) => x.id === s.id ? { ...x, text } : x))}
              onMove={(s, to) => { const rest = subtasks.filter((x) => x.id !== s.id); rest.splice(Math.max(0, to), 0, s); setSubtasks(rest); }}
              onDelete={(s) => setSubtasks(subtasks.filter((x) => x.id !== s.id))} />
          </div>
        );
      case "tags":
        return (
          <TagsTab max={60} tags={tags} suggestions={allTags} canEdit={canEdit}
            onAdd={(t) => { if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) setTags([...tags, t]); }}
            onRemove={(t) => setTags(tags.filter((x) => x !== t))} />
        );
      case "activity":
        if (history === null) return <div className="tm-empty" aria-busy="true">Loading activity…</div>;
        if (!history.length) return <div className="tm-empty">No changes yet. Every change to this check shows up here.</div>;
        return (
          <ol className="tm-timeline">
            {history.map((entry) => (
              <li key={entry.id}>
                <span className="tm-tdot" aria-hidden /><Avatar name={entry.actor || "Someone"} />
                <span className="tm-tbody"><span><b className="font-medium">{entry.actor || "Someone"}</b> {entry.body}</span></span>
                <small className="tm-muted whitespace-nowrap">{timeAgo(utc(entry.created_at))}</small>
              </li>
            ))}
          </ol>
        );
      case "where":
        return <div className="flex flex-col gap-3">{whereSteps}{fieldBox("tool")}</div>;
      default:
        return fieldBox(DETAIL_FIELD[id] ?? "check");
    }
  };

  // Same header as Task Template's pop-up: previous / next arrows, then "■ Category › ID".
  const group = GROUP[groupOf(item)];
  const nav = rows.length > 1 && index >= 0 ? (
    <span className="flex shrink-0 items-center" role="group" aria-label="Move between checks">
      <button type="button" className="tm-ibtn sm" disabled={index === 0} onClick={() => onOpen(rows[index - 1].id)} aria-label="Previous check" title="Previous check"><ChevronUp size={16} /></button>
      <button type="button" className="tm-ibtn sm" disabled={index === rows.length - 1} onClick={() => onOpen(rows[index + 1].id)} aria-label="Next check" title="Next check"><ChevronDown size={16} /></button>
    </span>
  ) : null;
  return (
    <WorkPopup ariaLabel={`Audit check ${codeOf(item)}`} onClose={() => onOpen(null)} leading={nav} review={{ kind: "audit_check", label: "Audit check" }}
      crumbs={<>
        <span className="inline-flex items-center gap-1.5" title={label}><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: group.color }} aria-hidden />{item.data.subcategory || group.label}</span>
        <span aria-hidden>›</span>
        <span className="tm-mono">{codeOf(item)}</span>
        {signalSlot}
      </>}
      kind={<span className="tm-pillbtn"><ShieldCheck size={13} />Audit check</span>}
      title={<TitleInput key={item.id} value={titleOf(item)} disabled={!canEdit} max={1000} onSave={(text) => save(item, "check", text)} />}
      actions={<>
        <PanelButtons open={panel} setOpen={setPanel} />
        {/* "Create fix task", Copy ID / link and Delete live in the ⋯ menu, as in Task Template. */}
        <RowMenu items={menu.filter((m) => !("label" in m) || m.label !== "Open")} label="Check actions" alwaysVisible />
        {panel === "tabs" && <TabsPanel api={layout} onClose={() => setPanel(null)} />}
        {panel === "add" && <AddBlockPanel api={layout} onAdded={(id) => setTab(id)} onClose={() => setPanel(null)} />}
      </>}
      tabs={tabItems.map((it) => ({
        key: it.id, label: AUDIT_BLOCKS[it.id].label, icon: AUDIT_BLOCKS[it.id].icon,
        count: it.id === "subtasks" ? (subtasks.length ? `${subtasks.filter((s) => s.done).length}/${subtasks.length}` : undefined) : it.id === "tags" ? tags.length || undefined : undefined,
      }))}
      tabsEnd={<button type="button" data-panel-trigger className="tm-padd" aria-label="Add a block" title="Add a block" onClick={() => setPanel(panel === "add" ? null : "add")}><Plus size={15} /></button>}
      activeTab={activeTab} onTab={(key) => setTab(key as AuditBlock)}>
      {content(activeTab)}
    </WorkPopup>
  );
}

/** A check's change history; reloads whenever the check is saved. */
function useHistory(auditKey: string, itemId: number, stamp?: string) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  useEffect(() => {
    let alive = true;
    request<{ entries: HistoryEntry[] }>(`/audits/${auditKey}/items/${itemId}/activity`)
      .then((result) => { if (alive) setEntries(result.entries); })
      .catch(() => { if (alive) setEntries([]); });
    return () => { alive = false; };
  }, [auditKey, itemId, stamp]);
  return entries;
}

// ---------------------------------------------------------------- new check
/** Template E's "New audit check" form: the sheet's own fields, ID suggested. */
function NewCheck({ items, codePrefix, fields, subcategories, defaultGroup, onCancel, onCreate }: {
  items: Item[]; codePrefix: string; fields: AuditField[]; subcategories: string[]; defaultGroup: GroupKey | "all";
  onCancel: () => void; onCreate: (values: Record<string, string>) => Promise<boolean>;
}) {
  const suggested = useMemo(() => nextCode(items, codePrefix), [items, codePrefix]);
  const firstSub = defaultGroup === "all" ? "" : subcategories.find((s) => GROUP_OF[s] === defaultGroup) ?? "";
  const [values, setValues] = useState<Record<string, string>>(() => ({
    code: suggested, main_category: items[0]?.data.main_category || "Merchant Center", subcategory: firstSub, priority: "High",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: string, value: string) => { setError(""); setValues((prev) => ({ ...prev, [key]: value })); };
  const longFields = fields.filter((f) => f.kind === "long");
  const submit = async () => {
    if (!(values.check || "").trim()) { setError("Describe what to check first."); return; }
    if (items.some((i) => i.data.code && i.data.code === values.code.trim())) { setError(`${values.code} is already used. Pick another ID.`); return; }
    setBusy(true);
    const ok = await onCreate(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)));
    setBusy(false);
    if (!ok) setError("Couldn't add the check. Try again.");
  };
  return (
    <WorkPopup ariaLabel="New audit check" onClose={onCancel}
      crumbs={<><span>Audit</span><ChevronRight size={13} aria-hidden /><span>New check</span></>}
      kind={<span className="tm-pillbtn"><Plus size={13} />New</span>} title={<h2 className="tm-ttl">New audit check</h2>}
      tabs={[]} activeTab="" onTab={() => undefined}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }} autoComplete="off">
        <div className="tm-atiles">
          <div className="tm-atile" style={tone("#64748B", "--t")} title="Given automatically, can't be changed"><span>ID</span>
            <b aria-label="ID">{values.code}</b></div>
          <label className="tm-atile" style={tone("#579BFC", "--t")}><span>Main category</span>
            <input value={values.main_category ?? ""} maxLength={120} onChange={(e) => set("main_category", e.target.value)} aria-label="Main category" /></label>
          <div className="tm-atile" style={tone(values.subcategory ? GROUP[GROUP_OF[values.subcategory] ?? "mon"].color : "#00C875", "--t")}><span>Subcategory</span>
            <ChoiceMenu label="Subcategory" value={values.subcategory ?? ""} options={["", ...subcategories]} onPick={(s) => set("subcategory", s)}
              render={(s) => <span className="tm-srcopt">{s || "Choose…"}</span>} /></div>
          <div className="tm-atile" style={tone(PRIORITY_COLOR[values.priority] ?? "#A0A3B1", "--t")}><span>Priority</span>
            <ChoiceMenu label="Priority" value={values.priority ?? "High"} options={PRIORITIES as readonly string[]} onPick={(p) => set("priority", p)} render={(p) => <PriorityPill value={p} />} /></div>
        </div>
        <div className="tm-afform">
          {longFields.map((f, i) => (
            <label key={f.key} className="tm-ftile" style={tone(["#6161FF", "#00A9FF", "#A25DDC", "#00C875"][i % 4], "--t")}>
              <span className="tm-fl"><span>{f.label}{f.key === "check" ? " *" : ""}</span><small className="tm-muted">{(values[f.key] || "").length.toLocaleString()} / 20,000</small></span>
              <textarea rows={4} maxLength={20000} value={values[f.key] ?? ""} placeholder={`Add ${f.label.toLowerCase()}…`} onChange={(e) => set(f.key, e.target.value)} />
            </label>
          ))}
        </div>
        {error && <p className="tm-limit" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="tm-btn ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="tm-btn" disabled={busy}><Plus size={15} aria-hidden />{busy ? "Adding…" : "Create check"}</button>
        </div>
      </form>
    </WorkPopup>
  );
}

/** Next free ID in the sheet's own pattern (MC-052 → MC-053). */
function nextCode(items: Item[], prefix: string): string {
  const numbers = items.map((item) => item.data.code ?? "")
    .filter((code) => code.startsWith(prefix))
    .map((code) => code.slice(prefix.length))
    .filter((code) => /^\d+$/.test(code));
  const max = Math.max(0, ...numbers.map(Number));
  return `${prefix}${String(max + 1).padStart(numbers[0]?.length ?? 3, "0")}`;
}

function MissingCheck({ onClose }: { onClose: () => void }) {
  return (
    <WorkPopup ariaLabel="Check not found" onClose={onClose} crumbs={<span>Audit</span>} kind={null} title={<h2 className="tm-ttl">Check not found</h2>}
      tabs={[]} activeTab="" onTab={() => undefined}>
      <div className="tm-empty">This check was deleted or the link is wrong. <button type="button" className="tm-link" onClick={onClose}>Back to Audit</button></div>
    </WorkPopup>
  );
}
