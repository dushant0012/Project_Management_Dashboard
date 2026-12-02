import { PopupHeader } from "../components/ui/PopupHeader";
import { PanelTitle } from "../components/products/PanelTitle";
import { ProductTabIcon } from "../components/products/ProductPopupHeader";
import { ColumnVisibilityMenu } from "../components/table/ColumnVisibilityMenu";
import { ColumnTrash, DeletedColumns } from "../components/ColumnTrash";
import { ProductTableView as ColorableTable } from "../components/table/ProductTableView";
import { FiltersColumnsDropdown, RefreshButton, TableControlsWorkspace } from "../components/custom-pages/Filters";
import { FilterDropdown } from "../components/custom-pages/Filters";
import { CustomDropdown } from "../components/ui/CustomDropdown";
import { useTeamSearch } from "../components/teamAutomationFilters";
import { OrdersToolbar as TeamToolbar, OrdersPageTitle as TeamPageTitle } from "../components/orders/OrdersToolbar";
import { TableLoadingBoundary } from "../components/ui/TableLoadingBoundary";
import { SkTable, SkBlock } from "../components/ui/SkeletonPrimitives";
import PageSkeleton from "../components/ui/PageSkeleton";
import { OosWorkspaceSkeleton, MarketplaceWorkspaceSkeleton, WorkspaceConnectionsSkeleton } from "../components/loading/SopWorkspaceSkeletons";
import SopLibrarySkeleton from "../components/loading/SopLibrarySkeleton";
import { useState, useEffect, useMemo, useCallback, useRef, Fragment, lazy, Suspense, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { RefreshCw, ChevronDown, ChevronRight, ChevronLeft, X, Search, Check, CheckCircle2, Circle, ListChecks, User, Users, Eye, Clock, Repeat, Shield, Table2, PauseCircle, Plus, Trash2, UserCheck, Paperclip, Link2, Image as ImageIcon, Inbox, Sparkles, Video, AlertTriangle, Pencil, Settings, Maximize2, Minimize2, LayoutGrid, StickyNote, Layers } from "lucide-react";
import { TaskDescriptionPopover } from "../components/sop/TaskDescriptionPopover";
import { ColumnPill, HEADER_TONE, PILL_LIFT, type HeaderTone } from "../components/ColumnPill";
import { WOPriorityPicker, PRIORITY_OPTIONS, priorityOptionBy } from "../components/workorders/WOSelectors";
import ReAssignModal from "../components/workorders/ReAssignModal";
import WorkOrderPanel from "../components/workorders/WorkOrderPanel";
import { isRetailPhoneCallsTask } from "../components/sop/retailPhoneCallsTask";
import { LazyPane } from "../lib/lazyPane";
import PanelHost from "../components/panel/PanelHost";
import { buildPanelFilter, sopRowsToPanelItems } from "../components/panel/boardFilter";
import ComponentLibraryDrawer from "../components/panel/ComponentLibraryDrawer";
import { usePanelLayout } from "../components/panel/usePanelLayout";
import { uid, type WidgetDef, type WidgetInstance } from "../components/panel/types";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { PageLoadError } from "../components/ui/PageLoader";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { AddComponentModal } from "../components/panel/AddComponentModal";
import { REGISTRY, REGISTRY_BY_ID } from "../components/panel/registry";
import type { PanelData, WidgetSettings } from "../components/panel/types";
import CreateTaskModal from "../components/task_tracker/modals/CreateTaskModal";
import CustomTaskRegister from "../components/sop/CustomTaskRegister";
import { DepartmentTaskRows, filterDepartmentTasks, taskFrequency, useDepartmentTasks, type DepartmentTaskColumn } from "../components/sop/DepartmentTaskRows";
import SopInfoDetails from "../components/sop/SopInfoDetails";
import { SopDetailTags, SopSheetSubtasks, SopWorkOrderSubtasks } from "../components/sop/SopDetailSections";
import { BLOCKS, TabsPanel, useBlockLayout, useLayoutTabs, type BlockCatalog } from "../components/task_management/popup/blocks";
import type { SopTaskInformation } from "../types/sopTaskInfo";
import type { CustomTask, TaskWorkflow } from "../types/customTasks";
import type { FilterMeta } from "../store/taskTrackerApi";
import { useGetTaskMetaQuery } from "../store/taskTrackerHooks";
import { PreviewLightbox } from "../components/ui/PreviewLightbox";
import { googleDriveEmbedUrl, mediaPreviewUrl, googleDriveFileId } from "../components/designer/pipelineShared";
import { assetPreviewInfoFromUrl } from "../components/workorders/assetPreview";
import { AddableCombo } from "../components/customer-master/AddableCombo";
import { DatedNoteEditor } from "../components/customer-master/DatedNoteEditor";
import ReturnsActivityBreakdown from "../components/returns/ReturnsActivityBreakdown";
import { isOutOfStockTask } from "../components/sop/RetailTrackingStatus";
import { canEditOperationsWorkspace, canViewOperationsWorkspace, isOperationsSection, readOperationsLink, type OperationsUser } from "../lib/operationsWorkspaceAccess";
import NamedReferenceLinkInput, { isReferenceUrl, normalizeReferenceLinks, type ReferenceLink } from "../components/sop/NamedReferenceLinkInput";

const TdoSopPage = lazy(() => import("./TdoSopPage").then(module => ({ default: module.TdoSopPage })));
const RetailPhoneCallsReport = lazy(() => import("../components/sop/RetailPhoneCallsReport"));
const OutOfStockWorkspace = lazy(() => import("../components/sop/OutOfStockWorkspace"));
const ReturnsWorkspace = lazy(() => import("../components/sop/ReturnsWorkspace"));
const FreshdeskInbox = lazy(() => import("../components/sop/FreshdeskInbox"));
const OosWorkspace = lazy(() => import("../components/sop/OosWorkspace"));
const SopMainLibrary = lazy(() => import("../components/sop/main/SopMainLibrary"));
const MarketplaceWorkspace = lazy(() => import("../components/sop/MarketplaceWorkspace"));
const OosConnections = lazy(() => import("../components/sop/OosWorkspace").then(module => ({ default: module.OosConnections })));
const MarketplaceConnections = lazy(() => import("../components/sop/MarketplaceWorkspace").then(module => ({ default: module.MarketplaceConnections })));

// Left-accent per status for the work cards.
const STATUS_LEFT: Record<SopStatus, string> = {
  open: "border-l-dark-border/50",
  in_progress: "border-l-dark-border/50",
  on_hold: "border-l-dark-border/50",
  done: "border-l-dark-border/50",
};

/** Small round avatar chip (initial) — mirrors the product board's AssigneePicker look. */
function Avatar({ name, size = 18 }: { name: string; size?: number }) {
  const initial = (name || "—").trim().charAt(0).toUpperCase();
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-indigo-500/25 font-bold text-indigo-200"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }}
    >
      {initial}
    </span>
  );
}

// Work board columns — exact match to WorkOrderKanban.
const WORK_COLUMNS = [
  { id: "open" as const, label: "To Do", accent: "slate", color: "text-slate-300", headerBg: "bg-gradient-to-b from-slate-500/[0.10] to-transparent", border: "border-slate-500/25", dotBg: "bg-slate-400" },
  { id: "in_progress" as const, label: "In Progress", accent: "sky", color: "text-sky-300", headerBg: "bg-gradient-to-b from-sky-500/[0.10] to-transparent", border: "border-sky-500/25", dotBg: "bg-sky-400" },
  { id: "on_hold" as const, label: "On Hold", accent: "amber", color: "text-amber-300", headerBg: "bg-gradient-to-b from-amber-500/[0.10] to-transparent", border: "border-amber-500/25", dotBg: "bg-amber-400" },
  { id: "done" as const, label: "Done", accent: "emerald", color: "text-emerald-300", headerBg: "bg-gradient-to-b from-emerald-500/[0.10] to-transparent", border: "border-emerald-500/25", dotBg: "bg-emerald-400" },
];
import { api, type SopSheetResponse, type SopTask, type SopSubtask, type SopStatus } from "../lib/api";
import { useUserPreferenceState } from "../hooks/useUserPreferenceState";
import { RESIZE_HANDLES, useResizableDialog } from "../components/customer-master/useResizableDialog";
import { isWidgetDrag, useAttachedWidgets, type AttachedPosition } from "../components/panel/AttachedWidgets";
import { usePushedFields, type Surface } from "../components/designer/details/pushedFields";
import SopPushFilter from "../components/sop/overview/SopPushFilter";
import { SOP_FIELD_BY_ID, SOP_TAB_ORDER } from "../components/sop/overview/registry";
import { useToolTabs } from "../components/panel/useToolTabs";
import SectionToolGap from "../components/panel/SectionToolGap";
import ToolDropArea from "../components/panel/ToolDropArea";
import { useDragAutoScroll } from "../components/panel/useDragAutoScroll";
import SopPushSurface, { SOP_LAYOUT_PRESETS, computeSopLayout, type SopLayoutMode } from "../components/sop/overview/SopPushSurface";
import { findTaskChoice, useTrackerTaskCatalog } from "../components/sop/trackerTasks";
import FirstOverviewTaskPicker from "../components/sop/overview/FirstOverviewTaskPicker";
import { useLocation } from "react-router-dom";
import { SopCellPreview } from "../components/sop/SopCellPreview";
import "../components/sop/sopTableDensity.css";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import type { SopFieldCtx, SopFieldTab } from "../components/sop/overview/types";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";


const STATUSES: SopStatus[] = ["open", "in_progress", "on_hold", "done"];
/* "Daily Count" leads the list: it is the one the owner asked for first and
   the one the team will reach for most. It behaves like Daily — a row per day
   of the week — except each day takes a NUMBER (how many pieces were done)
   instead of a tick. */
const OFTEN_OPTIONS = ["Daily Count", "Weekly Count", "Daily", "Weekly", "As Needed"];
/* Activity row controls. `appearance-none` removes the native select arrow —
   the owner asked for no arrows — and centring every cell lines the row up
   with the day columns, which are centred by nature. */
/* A row control is a CHIP, not a slab. At `w-full` each one stretched the whole
   column, so four columns of 150-200px pills dwarfed the task names they were
   describing. Capped and centred, they sit in their column like the header pill
   above them. */
const ACT_CELL =
  "h-7 w-full max-w-[128px] cursor-pointer appearance-none rounded-md border px-2 text-center " +
  "text-[11px] font-medium outline-none ring-1 ring-inset transition-colors duration-150 " +
  "focus:ring-2 focus:ring-indigo-500/30";

/** Wraps a row control so it is centred at its capped width inside the cell. */
const ACT_CELL_WRAP = "mx-auto flex w-full max-w-[128px] justify-center";

/** Row-data tones, deliberately a DIFFERENT hue from each column's header pill,
 *  so the header names the column and the data reads as its own thing. */
const ACT_ROW_TONE = {
  owner: "border-slate-200 bg-slate-50/80 text-slate-700 ring-slate-500/10 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
  frequency: "border-indigo-200 bg-indigo-50/80 text-indigo-700 ring-indigo-500/10 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/10",
  date: "border-teal-200 bg-teal-50/80 text-teal-700 ring-teal-500/10 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/10",
  priority: "border-rose-200 bg-rose-50/80 text-rose-700 ring-rose-500/10 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/10",
} as const;

/* ── Activity tab design tokens ────────────────────────────────────────────
 * One vocabulary for all three Activity sections (checklist, analytics, log),
 * so they read as one surface instead of three separately-styled tables.
 *
 * Radius follows the company hierarchy: `rounded-md` for every container and
 * control, `rounded-full` for pills only. Every colour is a semantic token, and
 * every accent carries BOTH a light and a dark value — a bare `text-indigo-300`
 * is unreadable on a light background, which is what most of this tab used. */
const ACT_SURFACE = "overflow-hidden rounded-md border border-dark-border bg-dark-bg2";
const ACT_BAND = "flex flex-wrap items-center justify-between gap-3 border-b border-dark-border bg-dark-bg3/40 px-4 py-3";
/* Section titles and column headers are ALL ColumnPills now — one coloured
   vocabulary across the tab instead of a mix of bare uppercase text, a local
   gradient chip and a blurred pill. The old ACT_TITLE/ACT_SUB pair is gone with
   the sub-captions it styled: every one of them restated the heading above it. */
/* Segmented control — the week and frequency switchers, and the mood picker. */
const ACT_SEG = "flex w-fit items-center gap-1 rounded-md border border-dark-border bg-dark-bg2 p-1";
const ACT_SEG_BTN = "cursor-pointer rounded-md px-3 py-1.5 text-[11px] font-semibold transition-colors duration-150";
const ACT_SEG_ON = "bg-indigo-600 text-white shadow-sm";
const ACT_SEG_OFF = "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text";
/* Stat tile used by the analytics rail. */
/* ── Activity chips ────────────────────────────────────────────────────────
 * One recipe, shared with ColumnPill and with the W List dashboard: a soft
 * tinted plate with a single hairline of top-edge highlight. A heavier
 * treatment was tried here — brand-sand gradients with real drop shadows — and
 * a row of them read muddy rather than premium, so the lift stays to one line.
 */

/** One tone per weekday, so seven columns are told apart by colour as well as
 *  by their label. Ordered to keep neighbours distinct. */
const DAY_TONES: HeaderTone[] = ["indigo", "sky", "teal", "emerald", "amber", "violet", "rose"];

/** The three moods. Coloured ALWAYS, not only once chosen — a row of grey faces
 *  reads as disabled, and choosing one is the entire point of the row. */
const MOOD_TONE = {
  angry: {
    on: "border-rose-300 bg-rose-100 ring-1 ring-inset ring-rose-500/20 dark:border-rose-500/50 dark:bg-rose-500/20",
    off: "border-transparent hover:border-rose-200 hover:bg-rose-50 dark:hover:border-rose-500/30 dark:hover:bg-rose-500/10",
  },
  sad: {
    on: "border-amber-300 bg-amber-100 ring-1 ring-inset ring-amber-500/20 dark:border-amber-500/50 dark:bg-amber-500/20",
    off: "border-transparent hover:border-amber-200 hover:bg-amber-50 dark:hover:border-amber-500/30 dark:hover:bg-amber-500/10",
  },
  happy: {
    on: "border-emerald-300 bg-emerald-100 ring-1 ring-inset ring-emerald-500/20 dark:border-emerald-500/50 dark:bg-emerald-500/20",
    off: "border-transparent hover:border-emerald-200 hover:bg-emerald-50 dark:hover:border-emerald-500/30 dark:hover:bg-emerald-500/10",
  },
} as const;

/** The Completed Date face. Same plate as its amber column header, so the
 *  column reads as one object from the header down. */
const ACT_DATE_CELL =
  "h-7 w-full max-w-[128px] cursor-pointer appearance-none rounded-md border px-2 text-center " +
  "text-[11px] font-medium tabular-nums outline-none ring-1 ring-inset transition-colors duration-150 " +
  ACT_ROW_TONE.date;

/* Real emoji, at the owner's explicit request. A deliberate, documented
   exception to the lucide-only icon rule: a mood picker is an expressive
   control, not a status indicator, and the rest of the tab stays lucide.
   The font stack is explicit so a machine whose default sans carries a
   monochrome outline cannot fall back to it. */
const EMOJI_FONT = { fontFamily: '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Twemoji Mozilla",sans-serif' } as const;

const ACT_TILE = "rounded-md border border-dark-border bg-dark-bg px-3 py-2.5";
const ACT_TILE_N = "text-base font-bold leading-none tabular-nums text-dark-text";
const ACT_TILE_L = "mt-1.5 text-[10px] font-semibold uppercase tracking-wide text-dark-text2";

/** "2026-09-26" -> "26 Sep". Empty stays a dash rather than "Invalid Date". */
const formatDayMonth = (value?: string) => {
  if (!value) return "--";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return "--";
  return `${date.getDate()} ${date.toLocaleString("en-US", { month: "short" })}`;
};

const isDailyCount = (freq?: string) => (freq || "").trim().toLowerCase() === "daily count";
const isWeeklyCount = (freq?: string) => (freq || "").trim().toLowerCase() === "weekly count";
const isCountFrequency = (freq?: string) => isDailyCount(freq) || isWeeklyCount(freq);

/* ── Splitting combined owner names ────────────────────────────────────────
 * The sheet holds a single Owner cell per row, and some rows carry more than
 * one person in it — "Shy Edmund Simranjeet". Those combined strings were
 * being offered as if they were people, so the filter listed "Shy",
 * "Shy Edmund" and "Shy Edmund Simranjeet" as three separate choices.
 *
 * The split is deliberately CONSERVATIVE, because a wrong guess here renames a
 * real colleague. A multi-word value is split ONLY when every one of its words
 * is already known to be a person on its own — i.e. that word appears
 * somewhere in the sheet as a whole cell by itself, OR it is listed in
 * KNOWN_PEOPLE below.
 *
 * KNOWN_PEOPLE exists because the sheet does not always contain a name on its
 * own. "Edmund Aiza" is two people, but neither ever appears alone, so no
 * amount of inference could tell that apart from one person with a surname.
 * It is stated here instead of guessed. ADD A NAME HERE when a colleague is
 * only ever written next to someone else.
 */
const KNOWN_PEOPLE = [
  "Shy", "Edmund", "Aiza", "Simranjeet", "Viktor", "Carol", "Farzan",
  "Bisma", "Adelina", "Charisse", "Frank", "Emma",
];

export function splitOwnerNames(rawValues: string[]): string[] {
  const values = rawValues.map(v => (v || "").trim()).filter(Boolean);
  const atomic = new Set([
    ...values.filter(v => !v.includes(" ")).map(v => v.toLowerCase()),
    ...KNOWN_PEOPLE.map(v => v.toLowerCase()),
  ]);
  const out = new Set<string>();
  values.forEach(v => {
    const words = v.split(/\s+/);
    if (words.length > 1 && words.every(w => atomic.has(w.toLowerCase()))) {
      words.forEach(w => out.add(w));
    } else {
      out.add(v);
    }
  });
  return Array.from(out).sort((a, b) => a.localeCompare(b));
}

/** The people on ONE row, for the Activity owner picker. */
export function ownersOfRow(value: string | undefined, roster: string[]): string[] {
  const v = (value || "").trim();
  if (!v) return [];
  const words = v.split(/\s+/);
  const known = new Set([...roster, ...KNOWN_PEOPLE].map(r => r.toLowerCase()));
  if (words.length > 1 && words.every(w => known.has(w.toLowerCase()))) return words;
  return [v];
}
const SOP_WEEKDAY_CHECKLIST = [
  { key: "mon", label: "MON" },
  { key: "tue", label: "TUE" },
  { key: "wed", label: "WED" },
  { key: "thu", label: "THU" },
  { key: "fri", label: "FRI" },
  { key: "sat", label: "SAT" },
  { key: "sun", label: "SUN" },
] as const;
const SOP_TDO_DEPARTMENTS = [
  "Customer Service",
  "AI Team",
  "Content",
  "Finance",
  "Klaviyo",
  "Marketing",
  "Marketplaces",
  "Operations",
  "Remote",
  "Returns",
  "Reviews",
  "Shipping",
  "Social Media",
  "W List",
];

const EMPTY_TASK_TRACKER_META: FilterMeta = {
  statuses: [],
  priorities: ["Low", "Medium", "High", "Urgent"],
  sync_statuses: ["Synced", "Syncing", "Sync Failed", "Data Validation Failed"],
  evidence_kinds: ["screenshot", "video", "document", "sheet", "shopify", "other"],
  tags: { process: [], store: [], channel: [], system: [], role: [] },
  departments: [],
  templates: [],
  assignees: [],
  transition_matrix: [],
  thresholds: {
    overload_active: 0,
    overload_overdue: 0,
    stalled_after_days: 0,
    escalation_ageing_days: 0,
  },
  my_role: "admin",
  my_id: 0,
};

// Status palette + board columns mirror the work-order board (To Do / In Progress / On Hold / Done).
const STATUS_META: Record<SopStatus, { label: string; column: string; icon: any; cls: string; dot: string }> = {
  open: { label: "Open", column: "To Do", icon: Circle, cls: "border-violet-500/40 bg-violet-500/15 text-violet-300", dot: "bg-violet-400" },
  in_progress: { label: "In Progress", column: "In Progress", icon: Clock, cls: "border-sky-500/40 bg-sky-500/20 text-sky-300", dot: "bg-sky-400" },
  on_hold: { label: "On Hold", column: "On Hold", icon: PauseCircle, cls: "border-amber-500/40 bg-amber-500/20 text-amber-300", dot: "bg-amber-400" },
  done: { label: "Done", column: "Done", icon: CheckCircle2, cls: "border-emerald-500/40 bg-emerald-500/20 text-emerald-300", dot: "bg-emerald-400" },
};

const statusOf = (it: SopTask | SopSubtask): SopStatus => it.status?.status ?? "open";

const SOP_COLUMNS_PREF_KEY = "sop.columns";

type TrackerTab = "hourly" | "employeeRanking" | "connections";
type SopTab = "overview" | "new_overview" | "main" | "connectionSheet" | "connection" | TrackerTab;
const TRACKER_TABS = [["hourly", "Hourly"], ["employeeRanking", "Employee Ranking"], ["connections", "Tracker Connections"]] as const;
type SopColumnKey = "task" | "description" | "owner" | "spot_checker" | "often" | "length" | "next_step" | "today" | "priority";

type SopMetricAnalytics = {
  mode: "metric" | "source_checklist";
  label: string;
  total: number;
  sourceUnavailable?: boolean;
  days: Array<{
    key: string;
    label: string;
    date?: string;
    dateLabel: string;
    value: number;
    checked?: boolean;
    people?: { name: string; count: number }[];
  }>;
};
type SopRowWithAnalytics = (SopTask | SopSubtask) & { analytics?: SopMetricAnalytics };
type SopAsset = { id: string; name: string; type: "image" | "video"; url: string; size: number; addedAt: string };
type SopAssetCategory = "assigned" | "employee";
type SopAssetLinkKind = "image" | "video" | "reference";
type SopDayMood = "angry" | "sad" | "happy";
type SopActivityLogRow = { id: number; row_key: string; task_name: string; activity_date: string; assigned: string; frequency: string; priority: string; notes: string; created_at: string };
type SopSectionPermission = { can_view: boolean; can_edit: boolean };


function SopAssetPreviewSurface({ url, name, isVideo }: { url: string; name: string; isVideo: boolean }) {
  const [fallbackIndex, setFallbackIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const info = assetPreviewInfoFromUrl(url, name, isVideo ? "video" : "image");
  const thumb = fallbackIndex < info.thumbUrls.length ? info.thumbUrls[fallbackIndex] : "";
  const driveEmbed = googleDriveEmbedUrl(url);
  const directVideo = /\.(mp4|mov|webm|ogg|m4v)(\?|#|$)/i.test(url);

  useEffect(() => {
    setFallbackIndex(0);
    setLoaded(false);
  }, [url, name, isVideo]);

  useEffect(() => {
    if (!thumb || loaded) return;
    const timer = window.setTimeout(() => setFallbackIndex((current) => current + 1), 2500);
    return () => window.clearTimeout(timer);
  }, [thumb, loaded]);

  if (thumb) {
    return (
      <img
        src={thumb}
        alt={name}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={() => setFallbackIndex((current) => current + 1)}
        className="h-full w-full object-cover"
      />
    );
  }

  if (isVideo && directVideo) {
    const videoSrc = `${mediaPreviewUrl(url)}#t=0.001`;
    return (
      <div className="relative h-full w-full bg-slate-900">
        <video src={videoSrc} className="h-full w-full object-cover" muted preload="metadata" />
        <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black/20">
          <div className="grid h-6 w-6 place-items-center rounded-full bg-white/90 text-indigo-700 shadow-sm dark:bg-dark-bg2/90 dark:text-indigo-300">
            <Video size={13} />
          </div>
        </div>
      </div>
    );
  }

  if (driveEmbed) {
    return (
      <span className="relative flex h-full w-full items-center justify-center overflow-hidden bg-slate-100 text-indigo-500">
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-[9px] font-black uppercase tracking-[0.08em] text-indigo-400">
          {isVideo ? <Video size={18} /> : <ImageIcon size={18} />}
          Drive preview
        </span>
        <iframe
          src={driveEmbed}
          title={name}
          className="absolute inset-0 h-full w-full border-0 bg-transparent"
          allow="autoplay; encrypted-media"
          loading="lazy"
        />
      </span>
    );
  }

  return (
    <span className="flex h-full w-full flex-col items-center justify-center gap-1 bg-slate-100 px-1 text-center text-[9px] font-black uppercase tracking-[0.08em] text-indigo-400 dark:bg-dark-bg3">
      {isVideo ? <Video size={18} /> : <ImageIcon size={18} />}
      <span className="max-w-[90%] truncate text-[8px] font-medium text-slate-500 dark:text-dark-text3">{name || (isVideo ? "Video" : "Image")}</span>
    </span>
  );
}
// "task" is the row identity, so it is never hideable — it is left out here.
const SOP_COLUMNS: { key: SopColumnKey; label: string }[] = [
  { key: "description", label: "Description" },
  { key: "owner", label: "Owner" },
  { key: "spot_checker", label: "Spot checker" },
  { key: "often", label: "Frequency" },
  { key: "length", label: "Length" },
  { key: "next_step", label: "Recommended next step" },
  { key: "today", label: "Today" },
  { key: "priority", label: "Priority" },
];

const DEFAULT_SOP_COLUMNS: Record<SopColumnKey, boolean> = {
  task: true, description: true, owner: true, spot_checker: true,
  often: true, length: true, next_step: true, today: true, priority: true,
};

/** Where every column on this dashboard comes from. Column D (Content) is
 *  deliberately absent — the owner asked for it to stay out of the UI. */
const SOP_COLUMN_SOURCE: { label: string; source: string }[] = [
  { label: "Task", source: "Listings!A - Tasks" },
  { label: "Subtask", source: "Listings!B - Subtask" },
  { label: "Description", source: "Listings!C - Description" },
  { label: "Assignee", source: "Listings!E - Owner" },
  { label: "Spot checker", source: "Listings!F - Spot Checker" },
  { label: "Frequency", source: "Listings!G - Often" },
  { label: "Length", source: "Listings!H - Length" },
  { label: "Recommended next step", source: "Listings Review!H - Recommended next step" },
  { label: "Today", source: "Local - auto-created for every Daily row" },
];

// Standardized header pill + frozen-column seam, matching the Products table.
const TH_PILL = "inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-800 dark:text-indigo-100/85";
const STICKY_EDGE = "-4px 0 0 0 rgb(var(--bg2)), 6px 0 8px -6px rgba(0,0,0,0.30)";

const FREQ_STYLES: Record<string, string> = {
  daily: "bg-emerald-500/15 text-emerald-400 border-emerald-500/25",
  weekly: "bg-indigo-500/15 text-indigo-400 border-indigo-500/25",
  "as needed": "bg-amber-500/15 text-amber-400 border-amber-500/25",
};

// Left-edge accent color per frequency.
function freqAccent(_often: string): string {
  return "";
}

function FreqPill({ often }: { often: string }) {
  if (!often) return <span className="text-dark-text3">-</span>;
  const cls = FREQ_STYLES[often.toLowerCase()] ?? "bg-dark-bg3 text-dark-text2 border-dark-border";
  return (
    <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${cls}`}>
      {often}
    </span>
  );
}

/** Close `open` when a click lands outside `ref`. */
function useOutsideClose(ref: React.RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, ref, close]);
}

/** 3-state status control (Open / In Progress / Done) shown as a colored pill dropdown. */
/** Inline text edit for a free-text sheet cell (task name, description).
 *
 *  Click to edit in place, Enter or blur to save, Escape to abandon. No pencil
 *  icon and no separate edit mode: the row already carries enough chrome, and a
 *  cell that simply becomes a field when clicked is less to learn.
 */
function EditableText({
  value, canEdit, busy, onSave, className = "", placeholder = "-", multiline = false, onActivate,
}: {
  value: string; canEdit: boolean; busy: boolean; onSave: (v: string) => void;
  className?: string; placeholder?: string; multiline?: boolean;
  /** Reserved: a cell that is also a navigation target. Nothing uses it today —
   *  the task title stays a plain link so opening a task is never blocked by an
   *  edit box. */
  onActivate?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const editAccessRef = useRef(canEdit);
  editAccessRef.current = canEdit;
  useEffect(() => { if (!editing) setDraft(value ?? ""); }, [value, editing]);
  useEffect(() => { if (!canEdit) { setEditing(false); setDraft(value ?? ""); } }, [canEdit, value]);

  const commit = () => {
    setEditing(false);
    if (!editAccessRef.current) { setDraft(value ?? ""); return; }
    const next = draft.trim();
    if (next !== (value ?? "").trim()) onSave(next);
  };

  if (!canEdit) return multiline ? <SopCellPreview value={value || placeholder} /> : <span className={className}>{value || placeholder}</span>;

  if (editing) {
    const shared = {
      autoFocus: true,
      value: draft,
      onChange: (e: any) => setDraft(e.target.value),
      onBlur: commit,
      onClick: (e: any) => e.stopPropagation(),
      onKeyDown: (e: any) => {
        if (e.key === "Escape") { setDraft(value ?? ""); setEditing(false); }
        else if (e.key === "Enter" && !(multiline && e.shiftKey)) { e.preventDefault(); commit(); }
      },
      className: `w-full rounded-md border border-indigo-500 bg-dark-bg px-2 py-1 text-center text-sm text-dark-text outline-none ${className}`,
    };
    return multiline ? <textarea rows={2} {...shared} /> : <input {...shared} />;
  }

  return (
    <span
      role="button"
      tabIndex={0}
      onClick={e => { e.stopPropagation(); if (onActivate) onActivate(); else setEditing(true); }}
      onDoubleClick={e => { if (!onActivate) return; e.stopPropagation(); setEditing(true); }}
      onKeyDown={e => { if (e.key === "Enter") { e.stopPropagation(); setEditing(true); } }}
      title={multiline && value ? value : onActivate ? "Click to open · double-click to rename" : "Click to edit"}
      className={`-mx-1 block w-full rounded px-1 transition-colors duration-150 hover:bg-dark-bg3 ${onActivate ? "cursor-pointer hover:text-indigo-400" : "cursor-text"} ${busy ? "opacity-50" : ""} ${className}`}
    >
      {multiline ? <SopCellPreview value={value || placeholder} /> : value || <span className="text-dark-text3">{placeholder}</span>}
    </span>
  );
}

function StatusControl({
  row, onSelect, busy, align = "center", compact = false, canEdit = true,
}: {
  row: SopTask | SopSubtask;
  onSelect: (status: SopStatus) => void;
  busy: boolean;
  align?: "center" | "right";
  /** compact = width hugs the label (cards); default = fixed width so table rows line up. */
  compact?: boolean;
  canEdit?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutsideClose(ref, open, () => setOpen(false));
  useEffect(() => { if (!canEdit) setOpen(false); }, [canEdit]);

  /* Shown on EVERY row, not only seeded Daily ones. A Weekly, As Needed or
     Wholesale task still gets worked on and still needs marking; those rows
     used to render a bare "-" with nothing to click. With no stored status yet
     the control simply starts at Open, and the first choice creates the row
     server-side (the endpoint upserts). */
  const cur: SopStatus = row.status?.status ?? "open";
  const m = STATUS_META[cur];
  const Icon = m.icon;

  return (
    <div ref={ref} className="relative inline-block" onClick={e => e.stopPropagation()}>
      <button
        onClick={() => setOpen(o => !o)}
        disabled={busy || !canEdit}
        title={row.status?.done ? `Done by ${row.status.done_by ?? "-"}` : `Status: ${m.label}`}
        className={`inline-flex items-center justify-center gap-1 rounded-md border py-1 text-[10px] font-bold leading-none transition hover:brightness-125 disabled:opacity-40 ${compact ? "w-auto px-2.5" : "w-[116px] px-2"} ${m.cls}`}
      >
        <Icon size={11} />
        {m.label}
      </button>
      {open && canEdit && (
        <div className={`absolute top-full z-50 mt-1.5 min-w-[142px] overflow-hidden rounded-md border border-dark-border bg-dark-bg2/95 py-1 shadow-2xl backdrop-blur-xl ${align === "right" ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
          {STATUSES.map(s => {
            const sm = STATUS_META[s];
            const SIcon = sm.icon;
            const isCur = s === cur;
            return (
              /* One plain row per status with a coloured dot, rather than four
                 stacked pills — a menu of pills reads as four buttons competing
                 with the one already in the cell. */
              <button
                key={s}
                onClick={() => { setOpen(false); if (canEdit && s !== cur) onSelect(s); }}
                className={`flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-[11px] font-semibold transition-colors duration-150 ${
                  isCur ? "bg-dark-bg3 text-dark-text" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"
                }`}
              >
                <span className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${sm.cls}`}>
                  <SIcon size={9} />
                </span>
                <span className="min-w-0 flex-1 truncate">{sm.label}</span>
                {isCur && <Check size={11} className="shrink-0 text-indigo-400" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Inline editable cell for Owner / Often — click to pick from existing options, writes to the sheet. */
function EditableCell({
  kind, value, options, canEdit, busy, onSave, align = "left",
}: {
  kind: "owner" | "often" | "spot_checker";
  value: string;
  options: string[];
  canEdit: boolean;
  busy: boolean;
  onSave: (value: string) => void;
  align?: "left" | "center";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const editAccessRef = useRef(canEdit);
  editAccessRef.current = canEdit;
  useEffect(() => { if (!canEdit) setOpen(false); }, [canEdit]);
  useOutsideClose(ref, open, () => setOpen(false));

  const display = kind === "often"
    ? <FreqPill often={value} />
    : <span className="text-dark-text2">{value || "-"}</span>;

  if (!canEdit) return display;

  if (kind !== "often") return (
    <div className="inline-flex max-w-full" onClick={event => event.stopPropagation()}>
      <CustomDropdown portal searchable menuMinWidth={240} rows={7}
        ariaLabel={kind === "owner" ? "Set owner" : "Set spot checker"}
        searchPlaceholder="Search people..." placeholder="Unassigned"
        value={value} disabled={busy}
        className="w-40 max-w-full [&_[data-dropdown-trigger]]:min-h-8 [&_[data-dropdown-trigger]]:shadow-none"
        options={[...new Set([value, ...options])].map(name => ({ value: name, label: name || "Unassigned", icon: <span aria-hidden="true">{name ? <Avatar name={name} size={18} /> : <User size={18} />}</span> }))}
        onChange={name => { if (editAccessRef.current && !busy && name !== value) onSave(name); }} />
    </div>
  );

  return (
    <div ref={ref} className="relative inline-flex" onClick={e => e.stopPropagation()}>
      <button
        onClick={() => setOpen(o => !o)}
        disabled={busy}
        className="group inline-flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3 disabled:opacity-40"
        title="Click to edit"
      >
        {display}
      </button>
      {open && (
        <div className={`absolute top-full z-50 mt-1 max-h-56 min-w-[150px] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-xl shadow-black/40 ${align === "center" ? "left-1/2 -translate-x-1/2" : "left-0"}`}>
          {options.length === 0 && <div className="px-2 py-1.5 text-[11px] text-dark-text3">No options</div>}
          {options.map(opt => (
            <button
              key={opt}
              onClick={() => { setOpen(false); if (editAccessRef.current && opt !== value) onSave(opt); }}
              className="flex w-full items-center justify-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3"
            >
              {kind === "often"
                ? <FreqPill often={opt} />
                : <span className="w-full truncate text-center text-[11px] text-dark-text2">{opt}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Priority pill styles — same translucent pill format as the frequency FreqPill.
const PRIORITY_PILL_STYLES: Record<string, string> = {
  urgent: "bg-red-500/15 text-red-400 border-red-500/25",
  high: "bg-violet-500/15 text-violet-400 border-violet-500/25",
  medium: "bg-blue-500/15 text-blue-400 border-blue-500/25",
  low: "bg-slate-500/15 text-slate-400 border-slate-500/25",
};

/** Priority cell — same pill + dropdown look as the Frequency (Often) column. */
function PriorityControl({
  value, canEdit, busy = false, onSave, align = "center",
}: {
  value: string;
  canEdit: boolean;
  busy?: boolean;
  onSave: (priority: string) => void;
  align?: "left" | "center";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const editAccessRef = useRef(canEdit);
  editAccessRef.current = canEdit;
  useEffect(() => { if (!canEdit) setOpen(false); }, [canEdit]);
  useOutsideClose(ref, open, () => setOpen(false));

  const cur = priorityOptionBy(value || "medium");

  const display = (
    <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${PRIORITY_PILL_STYLES[cur.value] ?? PRIORITY_PILL_STYLES.medium}`}>
      {cur.label}
    </span>
  );

  if (!canEdit) return display;

  return (
    <div ref={ref} className="relative inline-flex" onClick={e => e.stopPropagation()}>
      <button
        onClick={() => setOpen(o => !o)}
        disabled={busy}
        className="group inline-flex items-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3 disabled:opacity-40"
        title="Click to change priority"
      >
        {display}
      </button>
      {open && (
        <div className={`absolute top-full z-50 mt-1 max-h-56 min-w-[150px] overflow-y-auto rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-xl shadow-black/40 ${align === "center" ? "left-1/2 -translate-x-1/2" : "left-0"}`}>
          {PRIORITY_OPTIONS.map(o => (
            <button
              key={o.value}
              onClick={() => { setOpen(false); if (editAccessRef.current && o.value !== cur.value) onSave(o.value); }}
              className="flex w-full items-center justify-center rounded-md px-1.5 py-1 transition-colors hover:bg-dark-bg3"
            >
              <span className={`inline-flex justify-center rounded-md border px-2 py-1 text-[10px] font-bold leading-none ${PRIORITY_PILL_STYLES[o.value]}`}>
                {o.label}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MetaCell({
  icon: Icon, label, value, chip = "bg-dark-bg2 text-dark-text3",
}: { icon: any; label: string; value: string; chip?: string }) {
  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2">
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${chip}`}>
        <Icon size={13} />
      </span>
      <div className="min-w-0">
        <div className="text-[9px] font-semibold uppercase tracking-wider text-dark-text3">{label}</div>
        <div className="truncate text-xs font-medium text-dark-text" title={value}>{value || "-"}</div>
      </div>
    </div>
  );
}

const STAT_ACCENTS = {
  slate: { bar: "bg-dark-text3/40", chip: "bg-dark-bg3 text-dark-text2", value: "text-dark-text" },
  indigo: { bar: "bg-indigo-500/70", chip: "bg-indigo-500/10 text-indigo-300", value: "text-dark-text" },
  emerald: { bar: "bg-emerald-500/70", chip: "bg-emerald-500/10 text-emerald-300", value: "text-emerald-400" },
  amber: { bar: "bg-amber-500/70", chip: "bg-amber-500/10 text-amber-300", value: "text-amber-400" },
} as const;

function StatCard({
  label, value, icon: Icon, accent = "slate",
}: { label: string; value: number; icon: any; accent?: keyof typeof STAT_ACCENTS }) {
  const a = STAT_ACCENTS[accent];
  return (
    <div className="card relative flex items-center gap-3 overflow-hidden p-3">
      <span className={`absolute inset-y-0 left-0 w-1 ${a.bar}`} />
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${a.chip}`}>
        <Icon size={15} />
      </span>
      <div className="min-w-0">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">{label}</div>
        <div className={`text-lg font-bold leading-tight ${a.value}`}>{value}</div>
      </div>
    </div>
  );
}

function fmtDate(value: string | null | undefined) {
  if (!value) return "Never";
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  return isNaN(d.getTime()) ? value : d.toLocaleString();
}

/** Work tab — kanban board (To Do / In Progress / On Hold / Done) of the subtasks. */
function WorkBoard({
  taskName, row, subtasks, isSubtask, busyKey, onSetStatus, onSetPriority, canEdit = true, canReassign = true,
}: {
  taskName: string;
  row: SopTask | SopSubtask;
  subtasks: SopSubtask[];
  isSubtask: boolean;
  busyKey: string | null;
  onSetStatus: (task: string, subtask: string, status: SopStatus) => void;
  onSetPriority?: (task: string, subtask: string, priority: string) => void;
  canEdit?: boolean;
  canReassign?: boolean;
}) {
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  const [addingSubtaskFor, setAddingSubtaskFor] = useState<string | null>(null);
  const [newSubTitle, setNewSubTitle] = useState("");
  const [localSubtaskCache, setLocalSubtaskCache] = useState<Record<string, SopSubtask[]>>({});
  const [reAssignWo, setReAssignWo] = useState<any | null>(null);
  useEffect(() => { if (!canEdit) setAddingSubtaskFor(null); if (!canReassign) setReAssignWo(null); }, [canEdit, canReassign]);

  const items = [row];
  const nameOf = (it: any): string => ("subtask" in it ? it.subtask : (it.task ?? ""));
  const subNameOf = (it: any): string => ("subtask" in it ? it.subtask : "");

  const toggleExpand = (name: string) => {
    setExpandedCards(prev => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col p-5">
      <style>{`
        @keyframes wo-card-arrive {
          0%   { opacity: 0; transform: translateY(-16px) scale(0.94); filter: blur(2px); }
          60%  { opacity: 1; transform: translateY(4px)   scale(1.02); filter: blur(0); }
          100% { opacity: 1; transform: translateY(0)     scale(1); filter: blur(0); }
        }
        @keyframes wo-card-glow {
          0%,100% { box-shadow: 0 4px 16px rgba(0,0,0,0.25); }
          40%     { box-shadow: 0 4px 30px rgba(99,102,241,0.55), 0 0 0 1px rgba(167,139,250,0.35); }
        }
        @keyframes wo-subtask-slide {
          from { opacity: 0; transform: translateY(-6px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        .wo-card-arrive { animation: wo-card-arrive 620ms cubic-bezier(.34,1.56,.64,1) both, wo-card-glow 900ms ease-out; }
        .wo-subtask-slide > * { animation: wo-subtask-slide 300ms ease-out both; }
      `}</style>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-4">
        {WORK_COLUMNS.map(col => {
          const colItems = items.filter(it => statusOf(it) === col.id);
          return (
            <div key={col.id} className="flex min-h-[320px] flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-white/[0.02] backdrop-blur-sm">
              {/* Column header — atomic-dark with accent glow */}
              <div className={`px-3.5 py-3 border-b border-white/[0.06] flex items-center justify-between rounded-t-2xl ${col.headerBg}`}>
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${col.dotBg} shadow-[0_0_8px_currentColor]`} />
                  <h3 className={`font-bold text-[13px] tracking-tight ${col.color}`}>{col.label}</h3>
                </div>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${col.border} ${col.color} bg-white/[0.03]`}>
                  {colItems.length}
                </span>
              </div>

              {/* Cards */}
              <div className="flex-1 space-y-3 overflow-y-auto p-3">
                {colItems.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 opacity-40">
                    <Inbox size={24} />
                    <p className="text-xs mt-2 italic text-dark-text3">No tasks</p>
                  </div>
                ) : colItems.map(it => {
                  const itemKey = nameOf(it);
                  const sn = subNameOf(it);
                  const assignee = it.owner || row.owner || "Unassigned";
                  const isExpanded = expandedCards.has(itemKey);
                  const cardSubtasks = localSubtaskCache[itemKey] || (isSubtask ? [] : subtasks);
                  const totalSubs = cardSubtasks.length;
                  const doneSubs = cardSubtasks.filter(s => s.status?.done).length;
                  const cardDisplayId = `SOP-${String(it.sheet_row || 1).padStart(3, '0')}`;

                  return (
                    <div key={itemKey} className="group relative bg-gradient-to-br from-white/[0.05] via-white/[0.03] to-white/[0.05] border border-white/[0.08] rounded-xl backdrop-blur-md shadow-[0_4px_16px_rgba(0,0,0,0.25)] hover:border-white/[0.18] hover:shadow-[0_8px_24px_rgba(0,0,0,0.35)] transition-all duration-200 p-3 space-y-2.5 wo-card-arrive">
                      {/* Subtle accent glow at the top edge */}
                      <div className={`pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-${col.accent}-400/40 to-transparent`} />

                      {/* Title + ID tag badge */}
                      <div className="flex justify-between items-start gap-2">
                        <div className="font-bold text-xs text-dark-text line-clamp-2 leading-snug group-hover:text-white transition-colors">
                          {itemKey}
                        </div>
                        <div className="text-[9px] font-mono text-dark-text3 bg-white/[0.04] px-1.5 py-0.5 rounded shrink-0 border border-white/[0.06]">
                          {cardDisplayId}
                        </div>
                      </div>

                      {/* Description */}
                      {it.description && <div className="line-clamp-2 text-[11px] leading-relaxed text-dark-text3">{it.description}</div>}

                      {/* Assignee + Status + Priority Pills */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                        <span title={`Assignee: ${assignee}`} className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 py-0.5 pl-0.5 pr-2 text-[11px] font-medium text-indigo-200">
                          <Avatar name={assignee} size={18} /> {assignee}
                        </span>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {it.daily && it.status ? (
                            <StatusControl row={it} canEdit={canEdit} compact align="right" busy={busyKey === `${taskName}|${sn}`} onSelect={s => { if (canEdit) onSetStatus(taskName, sn, s); }} />
                          ) : (
                            <FreqPill often={it.often} />
                          )}

                          <WOPriorityPicker
                            key={String(canEdit)} disabled={!canEdit}
                            value={it.priority || "medium"}
                            onChange={v => { if (canEdit) onSetPriority?.(taskName, sn, v); }}
                            size="xs"
                          />
                        </div>
                      </div>

                      {/* Subtask progress bar */}
                      <div className="mt-2 flex items-center gap-2">
                        <div className="flex-1 h-1 bg-white/[0.06] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-sky-500 to-sky-400 rounded-full shadow-[0_0_6px_currentColor] transition-all"
                            style={{ width: `${totalSubs ? Math.round((doneSubs / totalSubs) * 100) : 0}%` }}
                          />
                        </div>
                        <span className="text-[9px] text-dark-text3 tabular-nums shrink-0">
                          {doneSubs}/{totalSubs}
                        </span>
                      </div>

                      {/* Subtask expand toggle button */}
                      <button
                        type="button"
                        onClick={() => toggleExpand(itemKey)}
                        className="w-full px-2 py-1.5 border-t border-white/[0.05] flex items-center gap-1.5 text-[10px] text-dark-text3 hover:text-dark-text hover:bg-white/[0.03] transition-colors rounded-b-lg"
                      >
                        <ChevronRight size={11} className={`transition-transform duration-200 ${isExpanded ? "rotate-90" : ""}`} />
                        {totalSubs > 0 ? (
                          <>
                            <span className="font-medium">{totalSubs} subtask{totalSubs > 1 ? "s" : ""}</span>
                            <span className="text-dark-text3">·</span>
                            <span className="tabular-nums">{doneSubs}/{totalSubs} done</span>
                          </>
                        ) : (
                          <span className="font-medium">Subtasks</span>
                        )}
                        <span className="ml-auto text-[9px] italic text-dark-text3 opacity-60">{isExpanded ? "hide" : "view"}</span>
                      </button>

                      {/* Expanded subtask list */}
                      {isExpanded && (
                        <div className="px-2 pt-1.5 pb-2 space-y-2 border-t border-white/[0.05] bg-white/[0.015]">
                          {cardSubtasks.length === 0 ? (
                            <div className="text-[10px] text-dark-text3 italic py-1 text-center">No subtasks yet</div>
                          ) : (
                            <div className="space-y-2">
                              {cardSubtasks.map((st, si) => {
                                const isStDone = !!st.status?.done;
                                const canTickSt = canEdit && st.daily && !!st.status;
                                const stAssignee = st.owner || row.owner || "Unassigned";
                                return (
                                  <div
                                    key={st.subtask || si}
                                    className="rounded-lg border border-slate-200 dark:border-white/[0.05] bg-slate-50/80 dark:bg-white/[0.02] hover:border-slate-300 dark:hover:border-white/[0.12] hover:bg-slate-100/80 dark:hover:bg-white/[0.04] p-2 transition-colors space-y-1.5 group overflow-hidden"
                                  >
                                    {/* Top row: Checkbox completion box + Title */}
                                    <div className="flex items-center justify-between gap-1.5">
                                      <div className="flex items-center gap-1.5 flex-1 min-w-0">
                                        <button
                                          type="button"
                                          onClick={() => canTickSt && onSetStatus(taskName, st.subtask, isStDone ? "open" : "done")}
                                          disabled={!canTickSt || busyKey === `${taskName}|${st.subtask}`}
                                          className={`w-3.5 h-3.5 rounded border shrink-0 flex items-center justify-center transition-all ${isStDone
                                              ? "bg-indigo-500 border-indigo-500 shadow-[0_0_6px_rgba(99,102,241,0.5)]"
                                              : "border-slate-400 dark:border-white/25 hover:border-indigo-500"
                                            }`}
                                          aria-label={isStDone ? "Mark incomplete" : "Mark complete"}
                                        >
                                          {isStDone && <Check size={9} className="text-white" />}
                                        </button>
                                        <span className={`text-[11px] flex-1 leading-snug font-medium truncate ${isStDone ? "line-through text-slate-400 dark:text-dark-text3" : "text-slate-900 dark:text-white"}`}>
                                          {st.subtask}
                                        </span>
                                      </div>
                                    </div>

                                    {/* Bottom controls row: Assignee left, Status + Priority right */}
                                    <div className="flex items-center justify-between gap-1 pt-0.5 min-w-0 overflow-hidden">
                                      <span title={`Assignee: ${stAssignee}`} className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 text-[9px] font-medium text-indigo-200 min-w-0 overflow-hidden">
                                        <Avatar name={stAssignee} size={14} /> <span className="truncate">{stAssignee}</span>
                                      </span>
                                      <div className="flex items-center gap-1 shrink-0">
                                        {st.daily && st.status ? (
                                          <StatusControl
                                            canEdit={canEdit}
                                            row={st}
                                            compact
                                            align="right"
                                            busy={busyKey === `${taskName}|${st.subtask}`}
                                            onSelect={s => onSetStatus(taskName, st.subtask, s)}
                                          />
                                        ) : (
                                          <FreqPill often={st.often || row.often} />
                                        )}

                                        <WOPriorityPicker
                                          key={String(canEdit)} disabled={!canEdit}
                                          value={st.priority || "medium"}
                                          onChange={v => { if (canEdit) onSetPriority?.(taskName, st.subtask, v); }}
                                          size="xs"
                                          variant="vivid"
                                          iconOnly
                                        />
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* Quick subtask add button */}
                          <div className="pt-1">
                            {canEdit && addingSubtaskFor === itemKey ? (
                              <div className="rounded-lg border border-indigo-500/30 bg-indigo-950/30 p-2 space-y-1.5">
                                <input
                                  type="text"
                                  value={newSubTitle}
                                  onChange={e => setNewSubTitle(e.target.value)}
                                  placeholder="Subtask title…"
                                  className="w-full text-[10px] bg-black/40 border border-white/15 rounded px-2 py-1 text-white outline-none"
                                  autoFocus
                                  onKeyDown={e => {
                                    if (canEdit && e.key === "Enter" && newSubTitle.trim()) {
                                      const newSub: SopSubtask = {
                                        sheet_row: Date.now(),
                                        subtask: newSubTitle.trim(),
                                        description: "",
                                        owner: row.owner || "Unassigned",
                                        spot_checker: row.spot_checker || "",
                                        often: row.often || "Daily",
                                        length: "15 mins",
                                        priority: "medium",
                                        daily: true,
                                        status: { owner: null, status: "open", done: false, done_at: null, done_by: null }
                                      };
                                      setLocalSubtaskCache(prev => ({
                                        ...prev,
                                        [itemKey]: [...(prev[itemKey] || cardSubtasks), newSub]
                                      }));
                                      setNewSubTitle("");
                                      setAddingSubtaskFor(null);
                                    }
                                    if (e.key === "Escape") {
                                      setAddingSubtaskFor(null);
                                      setNewSubTitle("");
                                    }
                                  }}
                                />
                                <div className="flex items-center justify-between text-[9px] text-indigo-300">
                                  <span>Press Enter to add</span>
                                  <button type="button" onClick={() => { setAddingSubtaskFor(null); setNewSubTitle(""); }} className="text-dark-text3 hover:text-white">Cancel</button>
                                </div>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={!canEdit}
                                onClick={() => { if (canEdit) { setAddingSubtaskFor(itemKey); setNewSubTitle(""); } }}
                                className="w-full flex items-center justify-center gap-1 py-1 rounded text-[10px] font-semibold text-indigo-300 bg-indigo-500/[0.06] hover:bg-indigo-500/15 border border-dashed border-indigo-500/25 transition-all"
                              >
                                <Plus size={10} /> Add subtask
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Re-assign button */}
                      <div className="pt-1 border-t border-white/[0.05]">
                        <button
                          type="button"
                          disabled={!canReassign}
                          onClick={() => canReassign && setReAssignWo({
                            id: row.sheet_row || 999000,
                            sqlid: row.sheet_row || 999000,
                            title: `SOP Task: ${taskName}`,
                            status: typeof row.status === "string" ? row.status : (row.status?.status || "open"),
                            priority: row.priority || "medium",
                            display_id: "SOP-001",
                            imported_from: taskName,
                            assignees: [{ id: row.owner as any, name: row.owner || "Unassigned" }],
                          } as any)}
                          className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-[10px] font-medium text-indigo-300 hover:text-indigo-200 bg-indigo-500/[0.06] hover:bg-indigo-500/15 border border-indigo-500/15 hover:border-indigo-500/35 transition-all"
                        >
                          <UserCheck size={11} />
                          Re-assign to someone
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {reAssignWo && canReassign && (
        <ReAssignModal
          canAssign={canReassign}
          workOrder={reAssignWo}
          onClose={() => setReAssignWo(null)}
          onSuccess={() => setReAssignWo(null)}
        />
      )}
    </div>
  );
}

/**
 * Detail popup for a task or one of its subtasks — same shell as the product
 * drawer, with the Description / Work tab strip the owner asked for.
 */
/* ── Tab rename migration: "overview" → "asset" ────────────────────────────
 * The old Overview tab was renamed to **Asset** and a NEW, blank Overview took
 * its key. Tab keys double as section-permission keys, so without this every
 * rule an admin had written for the old Overview would silently transfer to the
 * new blank board — hiding the wrong tab and exposing the asset content. It
 * fails silently rather than loudly, because `canViewSection` DEFAULTS TO ALLOW
 * for a key it has never seen.
 *
 * So: move `overview` → `asset`, and leave the new `overview` unset, which the
 * default-allow rule renders as "visible to everyone" — the correct starting
 * state for a tab nobody has configured yet.
 *
 * Idempotent by design. It only fires when `asset` is absent, so re-running it
 * over an already-migrated config is a no-op and a later, deliberate rule for
 * the new Overview is never clobbered.
 */
function migrateOverviewToAsset(perms: Record<string, any>): Record<string, any> {
  if (!perms || typeof perms !== "object") return perms;
  if (perms.asset !== undefined || perms.overview === undefined) return perms;
  const { overview, ...rest } = perms;
  return { ...rest, asset: overview };
}

/* ── Resources / Assets vocabulary ─────────────────────────────────────────
 * One plate style for every label in the assets cards, per the company design
 * system: a tinted pill instead of black `tracking-[0.2em]` uppercase text,
 * which was shouting at a size nobody needed to read from across the room.
 *
 * `rounded-full` is used ONLY for these badges (§4 reserves it for pills and
 * chips); every container and control below is `rounded-md`. Each tone is a
 * light/dark PAIR — a 300-weight ink is unreadable on the light sheet.
 */
const ASSET_PILL =
  /* Rectangular, not a lozenge: a squared plate reads as a LABEL for the block
     under it, while a full-round chip reads as a status badge floating on its
     own. Bumped a size and given a real border so it is unmistakably visible
     rather than a faint tint. `rounded-md` is also the house radius (§4). */
  "inline-flex w-fit items-center gap-1.5 rounded-md border px-2.5 py-[4px] " +
  "text-[10.5px] font-bold uppercase tracking-[0.07em] leading-none ring-1 ring-inset " +
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.6),0_1px_1px_rgba(15,23,42,0.05)] " +
  "dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_1px_1px_rgba(0,0,0,0.35)]";

const ASSET_TONE: Record<string, string> = {
  images:    "border-sky-200 bg-sky-50 text-sky-700 ring-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
  imageLink: "border-cyan-200 bg-cyan-50 text-cyan-700 ring-cyan-500/10 dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-300 dark:ring-cyan-400/10",
  videos:    "border-violet-200 bg-violet-50 text-violet-700 ring-violet-500/10 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/10",
  videoLink: "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-500/10 dark:border-fuchsia-500/40 dark:bg-fuchsia-500/15 dark:text-fuchsia-300 dark:ring-fuchsia-400/10",
  reference: "border-amber-200 bg-amber-50 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/10",
  assigned:  "border-indigo-200 bg-indigo-50 text-indigo-700 ring-indigo-500/10 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/10",
  employee:  "border-emerald-200 bg-emerald-50 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/10",
};

/* Input and its Add button share ONE height. They were `py-3` (~46px) beside an
   `h-12` (48px) button, so the pair sat 2px out of line in every row. */
const ASSET_FIELD =
  "h-9 w-full rounded-md border border-dark-border bg-dark-bg px-9 text-[12.5px] font-medium " +
  "text-dark-text outline-none transition-colors duration-150 placeholder:text-dark-text3 " +
  "focus:border-dark-accent focus-visible:ring-2 focus-visible:ring-dark-accent/40";

/** Defers a section until the card holding it is actually on screen.
 *
 *  Every slot on `sopFieldCtx` used to be built EAGERLY, on every render of the
 *  drawer — so opening any task rendered SOP, Activity, History, Resources,
 *  Analytics, Subtasks and both asset cards whether or not a single one of them
 *  was on the Overview board. That is a lot of wasted work, and worse: a section
 *  that throws while its own tab has never been opened takes the whole drawer
 *  down with it, which is exactly the shape of "the SOP dashboard will not open".
 *
 *  Rendering through a component instead means the function runs during THAT
 *  component's render, i.e. only when a card is really mounted, and a failure
 *  is contained to the card rather than the page. */
function LazySlot({ render }: { render: () => React.ReactNode }) {
  return <>{render()}</>;
}

type SopDetailTab = "overview" | "steps" | "files" | "tags";
const SOP_DETAIL_TABS: BlockCatalog<SopDetailTab> = {
  blocks: { overview: BLOCKS.overview, steps: BLOCKS.steps, files: BLOCKS.files, tags: BLOCKS.tags },
  standard: ["overview", "steps", "files", "tags"],
  storageKey: "tdo.sop.detailTabs.v1",
  noun: "SOP task",
};

function SopDetailDrawer({
  row: sourceRow, taskName, subtaskName, subtasks: sourceSubtasks, availableOwners, onClose, onSetStatus, onSetPriority, busyKey, onBack, rightPanelOpen, rightPanelWidth, panelData, embedded = false, embeddedActions, canEditDashboard, canEditOperations = false, operationsUser, customTask, canUseFeature = () => true, detailSource = "",
}: {
  row: SopTask | SopSubtask;
  canEditDashboard: boolean;
  canEditOperations?: boolean;
  operationsUser?: OperationsUser | null;
  canUseFeature?: (name: string) => boolean;
  detailSource?: string;
  customTask?: CustomTask | null;
  taskName: string;
  subtaskName: string;
  subtasks: SopSubtask[];
  availableOwners?: string[];
  onClose: () => void;
  onSetStatus: (task: string, subtask: string, status: SopStatus) => void;
  onSetPriority?: (task: string, subtask: string, priority: string) => void;
  busyKey: string | null;
  onBack?: () => void;
  rightPanelOpen?: boolean;
  rightPanelWidth?: number;
  /* The SAME data the SOP board's Tools panel runs on. Tools dropped into the
     popup were being handed `{ items: [], stages: [], connectionKey: "" }`, so
     every one of them rendered its empty state — wired, but showing nothing.
     They now read the dashboard's real rows. */
  panelData?: PanelData;
  /* Render the First Overview canvas ALONE, with no modal shell — the SOP
     dashboard's First Overview department tab hosts the drawer this way so the
     board and its cards come from one implementation rather than a copy. */
  embedded?: boolean;
  /* The host page's own controls for that canvas, rendered on the SAME row as
     Push to Overview. Passed in rather than drawn by the page above this
     component, which is what produced a second control row. */
  embeddedActions?: ReactNode;
}) {
  const canManageTools = canUseFeature("detail_tools");
  const drawerMountedRef = useRef(true);
  const featureRef = useRef(canUseFeature);
  featureRef.current = (name) => drawerMountedRef.current && canUseFeature(name);
  useEffect(() => {
    drawerMountedRef.current = true;
    featureRef.current = (name) => drawerMountedRef.current && canUseFeature(name);
    sectionAccessRef.current = { canViewSection, canEditSection };
    return () => {
      drawerMountedRef.current = false;
      featureRef.current = () => false;
      sectionAccessRef.current = { canViewSection: () => false, canEditSection: () => false };
    };
  }, []);
  const sectionFeature = (section: string): string => ({
    overview: "detail_overview", asset: "detail_info", workflow: "detail_workflow",
    steps: "detail_workflow", files: "detail_info", tags: "detail_info",
    returns_workspace: "detail_workflow",
    oos_workspace: "detail_workflow", marketplace_workspace: "detail_workflow",
    checklist: "detail_activity", activity: "detail_activity", history: "detail_history",
    notes: "detail_notes", freshdesk: "detail_info", sop: "detail_info", resources: "detail_info", insight: "detail_activity",
  }[section] || (section.startsWith("custom_") ? "detail_tools" : ""));
  const rowKey = customTask ? `custom-task:${customTask.id}|` : `${taskName}|${subtaskName}`;
  const subtaskInfoKey = (sub: SopSubtask) => customTask ? `custom-task:${customTask.id}|${sub.sheet_row}` : `${taskName}|${sub.subtask}`;
  const [taskInformation, setTaskInformation] = useState<Record<string, SopTaskInformation>>({});
  const [infoSaving, setInfoSaving] = useState(false);
  const [infoError, setInfoError] = useState("");
  const infoSavingRef = useRef(false);
  const infoRevision = useRef(0);
  const currentInfoKey = useRef(rowKey);
  currentInfoKey.current = rowKey;
  const row = useMemo(() => {
    const info = taskInformation[rowKey];
    const defaultSpotChecker = customTask?.created_by_name || sourceRow.spot_checker || "";
    const resolvedDescription = (info?.description && info.description.trim())
      || (customTask?.description && customTask.description.trim())
      || (sourceRow.description && sourceRow.description.trim())
      || "";
    return info ? { ...sourceRow,
      owner: info.owner ?? sourceRow.owner,
      description: resolvedDescription,
      spot_checker: info.spot_checker ?? defaultSpotChecker,
    } : {
      ...sourceRow,
      description: resolvedDescription,
      spot_checker: defaultSpotChecker,
    };
  }, [sourceRow, taskInformation, rowKey, customTask]);
  const [tab, setTab] = useState<string>("overview");
  const detailLayout = useBlockLayout(SOP_DETAIL_TABS);
  const [showDetailTabs, setShowDetailTabs] = useState(false);
  const detailTabsButton = useRef<HTMLButtonElement>(null);
  const closeDetailTabs = useCallback(() => {
    setShowDetailTabs(false);
    detailTabsButton.current?.focus();
  }, []);

  const [isAddTabModalOpen, setIsAddTabModalOpen] = useState(false);

  /* ── opening a task folds both rails ──────────────────────────────────────
     This used to dispatch `openToolPanel` on mount, which threw the Tools panel
     wide open every single time a task was opened — a shelf nobody asked for,
     covering the drawer they did ask for. Opening the panel is the reader's
     decision, so the rail now stays collapsed until they click it.

     Replaced with the same pair the Designer's details popup and the W List
     customer popup fire. `tdo:dialog-open` is what Layout listens to in order
     to fold the department rail and put it back exactly as the user had it
     afterwards — so the pair MUST stay balanced, hence the cleanup firing the
     close. Neither rail disappears: they fold to their collapsed widths, so you
     can still switch page or grab a tool without closing the task first. */
  /* Not when embedded: the First Overview tab is a page, not a dialog. Firing
     the pair there would fold both rails on arrival and, worse, leave the
     open/close balance owed by a component that never opened a dialog. */
  useEffect(() => {
    if (embedded) return;
    window.dispatchEvent(new CustomEvent("tdo:dialog-open"));
    window.dispatchEvent(new CustomEvent("collapseToolPanel"));
    return () => { window.dispatchEvent(new CustomEvent("tdo:dialog-close")); };
  }, [embedded]);



  const [showWorkPanel, setShowWorkPanel] = useState(false);
  const [workPanelClosed, setWorkPanelClosed] = useState(false);
  const [expandedSub, setExpandedSub] = useState<Set<number>>(new Set());
  const [weekChecks, setWeekChecks] = useState<Record<string, boolean>>({});
  const [dayMoods, setDayMoods] = useState<Record<string, SopDayMood>>({});
  const [checklistFrequency, setChecklistFrequency] = useState(row.often || "Daily");
  const [checklistDate, setChecklistDate] = useState("");
  const [checklistWeek, setChecklistWeek] = useState<"this" | "past">("this");
  const [subtaskChecklistState, setSubtaskChecklistState] = useState<Record<string, { checks: Record<string, boolean>; date: string; frequency: string }>>({});
  const [csTicketDrill, setCsTicketDrill] = useState<{ day: string; loading: boolean; count: number; tickets: { id: number; subject: string; status_label: string; agent_name: string; created: string; resolved: string; closed: string }[] } | null>(null);
  const [assets, setAssets] = useState<SopAsset[]>([]);
  const [assignedAssets, setAssignedAssets] = useState<SopAsset[]>([]);
  const [employeeAssets, setEmployeeAssets] = useState<SopAsset[]>([]);
  const [assignedLinks, setAssignedLinks] = useState<{ title: string; url: string }[]>([]);
  const [employeeLinks, setEmployeeLinks] = useState<{ title: string; url: string }[]>([]);
  const [newAssignedLinkTitle, setNewAssignedLinkTitle] = useState("");
  const [newEmployeeLinkTitle, setNewEmployeeLinkTitle] = useState("");
  const [referenceLinkSaving, setReferenceLinkSaving] = useState<Record<SopAssetCategory, boolean>>({ assigned: false, employee: false });
  const referenceSaveBusy = useRef<Record<SopAssetCategory, boolean>>({ assigned: false, employee: false });
  const [assetLinkInputs, setAssetLinkInputs] = useState<Record<SopAssetCategory, Record<SopAssetLinkKind, string>>>({
    assigned: { image: "", video: "", reference: "" },
    employee: { image: "", video: "", reference: "" },
  });
  const [procedureLinkOpen, setProcedureLinkOpen] = useState(false);
  const [procedureLinkUrl, setProcedureLinkUrl] = useState("");
  const [procedureLinkError, setProcedureLinkError] = useState<string | null>(null);
  const [procedureLinkSaving, setProcedureLinkSaving] = useState(false);
  const [assetError, setAssetError] = useState<string | null>(null);
  const [lightboxAsset, setLightboxAsset] = useState<{ url: string; filename: string; isVideo?: boolean } | null>(null);
  const [workOrderSubtasks, setWorkOrderSubtasks] = useState<{ id: number; subtasks: SopSubtask[] } | null>(null);
  const workOrderSubtasksRequest = useRef(0);
  const isSubtask = Boolean(subtaskName);
  const title = isSubtask ? subtaskName : taskName;
  const workOrderId = !isSubtask ? Number((row as SopTask).id) || 0 : 0;
  const subtasks = workOrderSubtasks?.id === workOrderId ? workOrderSubtasks.subtasks : sourceSubtasks;
  const detailKey = workOrderId ? `work-order:${workOrderId}` : JSON.stringify([detailSource, taskName, subtaskName]);

  const emitWorkOrderUpdated = useCallback((workOrderId: number) => {
    window.dispatchEvent(new CustomEvent("workorder_updated", { detail: { workOrderId } }));
    window.dispatchEvent(new CustomEvent("refreshWorkOrders", { detail: { workOrderId } }));
  }, []);

  const mapWorkOrderStatus = useCallback((value: unknown): SopStatus => {
    const raw = String(value || "open");
    if (raw === "completed" || raw === "done") return "done";
    if (raw === "in_progress" || raw === "working") return "in_progress";
    if (raw === "on_hold" || raw === "stuck" || raw === "blocked") return "on_hold";
    return "open";
  }, []);

  const mapWorkOrderSubtasks = useCallback((list: any[]) => {
    const owner = String((row as any)?.owner || (row as any)?.assignee_name || "");
    return list.map((sub: any, index: number) => {
      const subStatus = sub?.is_completed ? "done" : mapWorkOrderStatus(sub?.status || "open");
      return {
        sheet_row: Number(sub?.id) || index + 1,
        subtask: String(sub?.title || `Subtask ${index + 1}`),
        description: String(sub?.pending_reason || ""),
        owner: sub?.assignee_name || owner,
        spot_checker: row.spot_checker || "",
        often: "As Needed",
        length: sub?.time_spent_minutes ? `${sub.time_spent_minutes} min` : "",
        priority: String(sub?.priority || row.priority || "medium"),
        deadline: sub?.deadline || sub?.due_date || sub?.expected_deadline || null,
        due_date: sub?.due_date || sub?.deadline || sub?.expected_deadline || null,
        expected_deadline: sub?.expected_deadline || sub?.deadline || sub?.due_date || null,
        daily: false,
        status: { owner: sub?.assignee_name || owner, status: subStatus, done: subStatus === "done", done_at: sub?.completed_at || null, done_by: null },
      };
    });
  }, [(row as any)?.owner, (row as any)?.assignee_name, row.spot_checker, row.priority, mapWorkOrderStatus]);

  const loadWorkOrderSubtasks = useCallback(async () => {
    const request = ++workOrderSubtasksRequest.current;
    if (!workOrderId || !featureRef.current("details")) return;
    try {
      const list = await api.workOrders.subtasks.list(workOrderId);
      if (request !== workOrderSubtasksRequest.current || !featureRef.current("details") || currentInfoKey.current !== rowKey) return;
      if (Array.isArray(list)) setWorkOrderSubtasks({ id: workOrderId, subtasks: mapWorkOrderSubtasks(list) });
    } catch {
      // Keep sheet subtasks visible if the work-order subtask endpoint is unavailable.
    }
  }, [workOrderId, rowKey, mapWorkOrderSubtasks]);

  const loadWorkOrderAttachments = useCallback(async () => {
    if (!featureRef.current("details") || !featureRef.current("detail_info")) return;
    const woId = Number((row as any)?.id);
    if (!woId) {
      setAssignedAssets([]);
      setEmployeeAssets([]);
      setAssignedLinks([]);
      setEmployeeLinks([]);
      return;
    }

    try {
      const attachments = await api.workOrders.getAttachments(woId);
      if (!featureRef.current("details") || !featureRef.current("detail_info") || currentInfoKey.current !== rowKey) return;
      const loadedAssigned: SopAsset[] = [];
      const loadedEmployee: SopAsset[] = [];
      const loadedAssignedLinks: { title: string; url: string }[] = [];
      const loadedEmployeeLinks: { title: string; url: string }[] = [];

      if (Array.isArray(attachments)) {
        attachments.forEach((att: any) => {
          const url = String(att.file_path || "");
          const name = String(att.filename || "Reference Link");
          if (!url) return;
          const category: SopAssetCategory = att.category === "employee" ? "employee" : "assigned";
          const bucket = category === "employee" ? loadedEmployee : loadedAssigned;
          const linkBucket = category === "employee" ? loadedEmployeeLinks : loadedAssignedLinks;
          const info = assetPreviewInfoFromUrl(url, name, name);
          if (info.kind === "image") {
            bucket.push({ id: `wo-att-img-${att.id}`, name: name || "Image link", type: "image", url, size: att.file_size || 0, addedAt: att.uploaded_at || new Date().toISOString() });
          } else if (info.kind === "video") {
            bucket.push({ id: `wo-att-vid-${att.id}`, name: name || "Video link", type: "video", url, size: att.file_size || 0, addedAt: att.uploaded_at || new Date().toISOString() });
          } else {
            linkBucket.push({ title: name || "Reference Link", url });
          }
        });
      }

      setAssignedAssets(loadedAssigned);
      setEmployeeAssets(loadedEmployee);
      setAssignedLinks(loadedAssignedLinks);
      setEmployeeLinks(loadedEmployeeLinks);
      const allAssets = [...loadedAssigned, ...loadedEmployee];
      setAssets(allAssets);
      setTtImages(allAssets.filter(asset => asset.type === "image").map(asset => asset.url));
      setTtVideos(allAssets.filter(asset => asset.type === "video").map(asset => asset.url));
      setReferenceLinks([...loadedAssignedLinks, ...loadedEmployeeLinks]);
    } catch (err) {
      console.error("Failed to load work order attachments:", err);
    }
  }, [(row as any)?.id]);

  const refreshLinkedWorkOrderData = useCallback(() => {
    void loadWorkOrderSubtasks();
    void loadWorkOrderAttachments();
  }, [loadWorkOrderSubtasks, loadWorkOrderAttachments]);
  // If the drawer maps to a work order, keep subtasks and attachments sourced from the Work Order record.
  useEffect(() => {
    void loadWorkOrderSubtasks();
    void loadWorkOrderAttachments();
  }, [loadWorkOrderSubtasks, loadWorkOrderAttachments]);

  useEffect(() => {
    const woId = Number((row as any)?.id);
    if (!woId) return;
    const refreshWorkOrderData = (event: Event) => {
      const detail = (event as CustomEvent<{ workOrderId?: number }>).detail;
      const changedWorkOrderId = Number(detail?.workOrderId || 0);
      if (changedWorkOrderId && changedWorkOrderId !== woId) return;
      refreshLinkedWorkOrderData();
    };

    window.addEventListener("workorder_updated", refreshWorkOrderData);
    window.addEventListener("refreshWorkOrders", refreshWorkOrderData);
    return () => {
      window.removeEventListener("workorder_updated", refreshWorkOrderData);
      window.removeEventListener("refreshWorkOrders", refreshWorkOrderData);
    };
  }, [(row as any)?.id, refreshLinkedWorkOrderData]);

  // No subtasks - using empty array
  const effectiveSubtasks: SopSubtask[] = [];

  // Task Tracker tab states (matches Task Tracker dashboard modal)
  const [taskTrackerSubTab, setTaskTrackerSubTab] = useState<"details" | "stages">("details");
  const [workflowType, setWorkflowType] = useState<"hourly" | "custom" | "repeated" | "multi">("hourly");
  const [ttTaskName, setTtTaskName] = useState(title);
  const [ttStyle, setTtStyle] = useState("Product photography");
  const [ttAssignee, setTtAssignee] = useState(row.owner || "Abhishek");
  const [ttCustomStyle, setTtCustomStyle] = useState("");
  const [isTtCustomStyleSelected, setIsTtCustomStyleSelected] = useState(false);
  const [ttCustomAssignee, setTtCustomAssignee] = useState("");
  const [isTtCustomAssigneeSelected, setIsTtCustomAssigneeSelected] = useState(false);
  const [ttPriority, setTtPriority] = useState("Medium");
  const [ttProgress, setTtProgress] = useState("Working on it");
  const [ttHours, setTtHours] = useState<number | string>(6);
  const [ttDeadline, setTtDeadline] = useState("2026-08-16");
  const [ttDepartment, setTtDepartment] = useState("Operations");
  const [ttCustomDepartment, setTtCustomDepartment] = useState("");
  const [isTtCustomDepartmentSelected, setIsTtCustomDepartmentSelected] = useState(false);
  const [ttImages, setTtImages] = useState<string[]>([]);
  const [ttVideos, setTtVideos] = useState<string[]>([]);
  const [ttImageLink, setTtImageLink] = useState("");
  const [ttVideoLink, setTtVideoLink] = useState("");

  const [activeStageIdx, setActiveStageIdx] = useState(0);
  const [stageStatuses, setStageStatuses] = useState<Record<number, { status: "wait" | "active" | "stuck" | "done"; owner: string; urgency: "normal" | "urgent" | "rush"; due: string; notes: string; imageUrls: string[]; videoUrls: string[]; linkUrls: string[] }>>({
    0: { status: "active", owner: row.owner || "Abhishek", urgency: "normal", due: "", notes: "", imageUrls: [], videoUrls: [], linkUrls: [] },
  });
  const [stageImageLink, setStageImageLink] = useState("");
  const [stageVideoLink, setStageVideoLink] = useState("");
  const [stageRefLink, setStageRefLink] = useState("");
  const [ttSaveFeedback, setTtSaveFeedback] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const [isActive, setIsActive] = useState(false);
  const [approvalStatus, setApprovalStatus] = useState<string | null>("DRAFT");
  /* Highlights the tab strip while a tool is being dragged over it, so the
     drop target is discoverable — an invisible target is one nobody finds. */
  const [tabDropActive, setTabDropActive] = useState(false);

  /* While a tool is being dragged, nearing the top or bottom of whatever the
     pointer is over scrolls it — otherwise a gap that is off-screen when the
     drag starts simply cannot be reached, because HTML5 drag-and-drop does not
     scroll on its own. Declared with the other hooks, above every early return:
     a hook after a conditional return is called on some renders and not others,
     which is what took the SOP page down earlier today. */
  useDragAutoScroll();

  /* Custom tool tabs, PERSISTED per task. They were plain `useState`, so a tab
     the user built from a tool vanished the moment the drawer closed — the tab
     was real until you looked away. Keyed by row so a tab added to one task
     does not appear on every other one. */

  /* The Overview board's contents, per user. Same engine the Designer and the
     W List use — localStorage first so a reload has the layout before anything
     async resolves, then the preferences API so it follows the user to another
     machine. Keyed by row, because a board is a view of THIS task. */
  const sopBoard = usePushedFields(`sop.pushed.${rowKey || "unknown"}`, {
    labelOf: fieldId => SOP_FIELD_BY_ID[fieldId]?.label,
    surfaceLabels: { overview1: "the First Overview", overview2: "the popup Overview" },
  }, canManageTools, canUseFeature("details"));

  /* Tools dropped onto the Overview board. Same store the Designer and W List
     use for attached widgets, so placement and settings persist the same way.
     One slot key, because this board is one surface. */
  const sopTools = useAttachedWidgets(`sop.tools.${rowKey || "unknown"}`, canManageTools, canUseFeature("details"));
  /* Tabs made from a tool — see `useToolTabs`. */
  const sopToolTabs = useToolTabs(sopTools, "sop_popup", `sop.customTabs.${rowKey}`, canManageTools);
  const customTabs = canManageTools ? sopToolTabs.tabs : [];
  /* A removed tab cannot stay selected. */
  useEffect(() => {
    if (tab.startsWith("custom_") && !customTabs.some(t => t.id === tab)) setTab("asset");
  }, [tab, customTabs]);
  /* ONE slot per surface. The popup's Overview keeps the key it has always
     used, so no existing board loses its tools; First Overview gets its own,
     because two surfaces sharing a slot would mirror each other — dropping a
     Calendar on one would silently place it on the other, and removing it from
     either would take it off both. Everything else about a tool — its card
     chrome, its default box, its drag and its resize — is the SAME code path
     for both surfaces, which is what keeps a Calendar the same size wherever
     it is dropped. */
  const SOP_BOARD_SLOT = "sop_overview";
  const SOP_BOARD_SLOT1 = "sop_overview1";
  const slotFor = (surface: Surface) => (surface === "overview1" ? SOP_BOARD_SLOT1 : SOP_BOARD_SLOT);
  const toolIdsFor = (surface: Surface) => canManageTools ? sopTools.attached[slotFor(surface)] ?? [] : [];

  /* A tool landing strip for the gap between two sections. Keyed by tab AND
     position, so a tool dropped between Description and Details stays exactly
     there and does not reappear in every gap of every tab. */
  /* Routing for every drop area in the drawer. The area decides WHICH boundary
     was meant; these two just carry it out. */
  const addToolAt = useCallback((slotKey: string, widgetId: string) => {
    if (featureRef.current("detail_tools")) sopTools.attach(slotKey, widgetId);
  }, [sopTools]);

  const moveToolTo = useCallback((fromSlot: string, toSlot: string, widgetId: string) => {
    if (featureRef.current("detail_tools")) sopTools.moveToSlot(fromSlot, toSlot, widgetId);
  }, [sopTools]);

  const toolGap = (where: string) => {
    if (!canManageTools) return null;
    const slotKey = `sop_gap_${where}`;
    return (
      <SectionToolGap
        canEdit={canManageTools}
        slotKey={slotKey}
        ids={sopTools.attached[slotKey] ?? []}
        data={panelData}
        onRemove={(k, widgetId) => sopTools.requestRemove(k, widgetId, "this tab")}
        /* The widget settings store — where `ResizableToolContainer` keeps the
           width and height the user dragged, exactly as the Designer persists
           its attached tools. */
        settings={sopTools.settings}
        onSettings={(settingsKey, patch) => sopTools.patchSettings(settingsKey, patch)}
      />
    );
  };

  /* Which preset was last applied — PER SURFACE. Remembered per task so
     reopening a task shows the arrangement the user left, and the pill row says
     which one it is rather than making them guess from the shape.

     It was a single value shared by both boards, which was wrong the moment
     First Overview existed: applying Grid there lit the Grid pill on the
     popup's Overview too, describing a layout that board had never been given.
     A record keyed by surface, the same shape the W List board bar already
     uses. The old single value cannot be read back, so an existing preference
     simply starts empty — no pill lit until the next preset is applied, which
     is honest rather than wrong. */
  const [sopLayoutMode, setSopLayoutMode] = useUserPreferenceState<Partial<Record<Surface, SopLayoutMode | null>>>(
    `sop.layoutMode.${rowKey}`,
    {},
    canManageTools,
  );
  const sopBoardHostRef = useRef<HTMLDivElement | null>(null);


  /* The task popup is resizable, the same way the ShipStation and Chargeback
     dialogs are — eight handles, a remembered box, and a drag that writes to
     the node and commits on release. Its OWN store key, so it does not inherit
     a size chosen for the customer popup.

     `wide` is true on EVERY tab. It used to track Overview alone, so the box
     grew on Overview and snapped narrower the moment you clicked Asset or
     History — the dialog jumped around as you read across the tabs. The roomy
     box was the one people wanted, so it is now simply the default everywhere.
     It only applies while the box is still ours — once the user has sized it
     themselves their choice wins and nothing moves under them. */
  const sopDialog = useResizableDialog(true, "tdo.sop.dialogSize");

  /* Measure the real board width rather than assuming one: the drawer resizes,
     and a layout computed against a guessed width lands wrong. `- 40` is the
     p-5 padding on both sides of the scroll container. */
  const sopBoardWidth = () =>
    Math.max(320, (sopBoardHostRef.current?.clientWidth ?? 1200) - 40);

  const applySopLayout = useCallback((mode: SopLayoutMode, surface: Surface = "overview2") => {
    if (!featureRef.current("detail_tools")) return;
    const width = sopBoardWidth();
    const items = surface === "overview1" ? sopBoard.overview1 : sopBoard.overview2;
    const slot = slotFor(surface);
    const toolIds = toolIdsFor(surface);
    /* Sections first, then tools — the same order they are drawn in, so a
       preset's result matches what the eye already expects. */
    const uids = [
      ...items.map(it => it.uid),
      ...toolIds.map(id => `tool:${id}`),
    ];
    /* The presets must know which cards are wide, or Balanced/Grid would squeeze
       Activity and Insight into half a column — the exact thing their `wide`
       flag exists to prevent. Measured heights go with it so a preset lays out
       against what the cards really are, not a constant. */
    const wide = new Set(
      items
        .filter(it => SOP_FIELD_BY_ID[it.fieldId]?.wide)
        .map(it => it.uid),
    );
    const boxes = computeSopLayout(mode, uids, width, {}, wide);
    for (const it of items) {
      const b = boxes.get(it.uid);
      if (!b) continue;
      sopBoard.move(surface, it.uid, b.x, b.y);
      /* `manual: false` on purpose — a preset's size is a starting point the
         card may still grow past, not a hand-set box it must be trapped in. */
      sopBoard.resize(surface, it.uid, b.w, b.h, false);
    }
    for (const id of toolIds) {
      const b = boxes.get(`tool:${id}`);
      if (!b) continue;
      sopTools.movePosition(`${slot}_${id}`, b.x, b.y);
      sopTools.resizePosition(`${slot}_${id}`, b.w, b.h, false);
    }
    setSopLayoutMode(prev => ({ ...prev, [surface]: mode }));
  }, [sopBoard, sopTools, setSopLayoutMode]);

  const [showSettings, setShowSettings] = useState(false);
  const [receivedCounts, setReceivedCounts] = useState<Record<string, number>>(() => {
    const loaded: Record<string, number> = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith("sop.receivedCount.")) {
          loaded[key.replace("sop.receivedCount.", "")] = Number(localStorage.getItem(key)) || 0;
        }
      }
    } catch (e) { }
    return loaded;
  });

  const [newLinkTitle, setNewLinkTitle] = useState("");
  const [newLinkUrl, setNewLinkUrl] = useState("");
  const [referenceLinks, setReferenceLinks] = useState<ReferenceLink[]>([]);
  const [realHistory, setRealHistory] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const getEffectiveDate = (dateStr: string) => {
    if (dateStr) return dateStr;
    return new Date().toISOString().split("T")[0];
  };

  const getDayKeyFromDate = (dateStr: string) => {
    const effective = getEffectiveDate(dateStr);
    const d = new Date(effective + "T12:00:00");
    const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    return days[d.getDay()];
  };


  const [sopContent, setSopContent] = useState({
    purpose: "Define the primary purpose and objectives of this standard operating procedure.",
    trigger: "Specify the conditions, events, or scheduled times that trigger this task.",
    procedure: "Provide the detailed, step-by-step instructions required to complete the task.",
    procedure_links: [] as { kind: SopAssetLinkKind; title: string; url: string }[],
    exceptions: "Describe any common exceptions, special cases, or edge cases and how to handle them.",
    escalation: "Outline the path of escalation and who to contact if problems arise.",
    standard: "Define the quality and completion standard expected for a successful run."
  });
  const dueEscalationGeneratedPrefix = "Escalate to ";
  const dueEscalationMarkers = ["Due today", "Overdue", "Task is due", "Task is overdue", "Due subtasks", "Overdue subtasks"];
  const parseDueDate = (value: unknown) => {
    const raw = String(value || "").trim();
    if (!raw) return null;
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00` : raw;
    const parsed = new Date(normalized);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  };
  const formatDueDate = (value: Date) => value.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const dueState = (value: unknown) => {
    const due = parseDueDate(value);
    if (!due) return null;
    const today = new Date();
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    const dueStart = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
    if (dueStart < todayStart) return { kind: "overdue" as const, due };
    if (dueStart === todayStart) return { kind: "today" as const, due };
    return null;
  };
  const generatedEscalationFor = (owner: string, rows: (SopTask | SopSubtask)[], taskDue?: unknown) => {
    const assignee = owner || "Unassigned";
    const taskDueState = row.status?.done ? null : dueState(taskDue);
    const overdueSubtasks: string[] = [];
    const dueTodaySubtasks: string[] = [];
    rows.forEach(item => {
      if (item.status?.done) return;
      const itemDue = dueState((item as any).deadline || (item as any).due_date || (item as any).expected_deadline);
      if (!itemDue) return;
      const label = "subtask" in item ? item.subtask : item.task;
      const ownerName = item.owner || assignee;
      const text = `${label} (${ownerName}, due ${formatDueDate(itemDue.due)})`;
      if (itemDue.kind === "overdue") overdueSubtasks.push(text);
      else dueTodaySubtasks.push(text);
    });

    const lines: string[] = [];
    if (taskDueState?.kind === "overdue") lines.push(`Task is overdue since ${formatDueDate(taskDueState.due)}. Escalate to ${assignee} immediately.`);
    if (taskDueState?.kind === "today") lines.push(`Task is due today (${formatDueDate(taskDueState.due)}). Escalate to ${assignee} if it is not completed before the deadline.`);
    if (overdueSubtasks.length) lines.push(`Overdue subtasks: ${overdueSubtasks.join("; ")}. Escalate immediately.`);
    if (dueTodaySubtasks.length) lines.push(`Due today subtasks: ${dueTodaySubtasks.join("; ")}. Escalate if not completed before deadline.`);
    return lines.length ? lines.join("\n") : `Escalate to ${assignee}.`;
  };
  const isGeneratedEscalation = (value: unknown) => {
    const content = String(value || "").trim();
    if (!content) return true;
    return content.startsWith(dueEscalationGeneratedPrefix) || dueEscalationMarkers.some(marker => content.includes(marker));
  };
  const realTaskDeadline = (row as any)?.expected_deadline || (row as any)?.deadline || (row as any)?.due_date || ((ttDeadline && ttDeadline !== "2026-08-16") ? ttDeadline : "");
  const buildCurrentEscalation = (rows: (SopTask | SopSubtask)[] = []) => generatedEscalationFor(taskInformation[rowKey]?.escalation_owner || row.owner || ttAssignee || "Unassigned", rows, realTaskDeadline);
  const escalationDetailValue = (() => {
    const explicit = taskInformation[rowKey]?.escalation_owner;
    if (explicit !== undefined) return explicit || row.owner || "Unassigned";
    const value = String(isGeneratedEscalation(sopContent.escalation) ? buildCurrentEscalation() : sopContent.escalation || "").trim();
    const assigneeMatch = value.match(/escalate to\s+(.+?)(?=\s+(?:immediately|if)\b|[.\n]|$)/i);
    return assigneeMatch?.[1]?.trim() || value;
  })();
  const escalationStatusInfo = () => {
    const taskState = row.status?.done ? null : dueState(realTaskDeadline);
    const pendingSubtaskStates: Array<{ kind: "overdue" | "today"; due: Date }> = [];
    const hasOverdue = taskState?.kind === "overdue" || pendingSubtaskStates.some(item => item.kind === "overdue");
    const hasDueToday = taskState?.kind === "today" || pendingSubtaskStates.some(item => item.kind === "today");
    const parsedDeadline = parseDueDate(realTaskDeadline);

    if (hasOverdue) {
      return {
        label: "Overdue",
        message: "This task needs escalation now. The generated guideline below includes the overdue task/subtask details.",
        icon: AlertTriangle,
        className: "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300",
      };
    }
    if (hasDueToday) {
      return {
        label: "Due today",
        message: "Escalate if this is not completed before the deadline today.",
        icon: Clock,
        className: "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300",
      };
    }
    return {
      label: parsedDeadline ? "On track" : "No due date",
      message: parsedDeadline
        ? `Deadline is ${formatDueDate(parsedDeadline)}. Escalation stays normal until it is due.`
        : "No task deadline is saved, so escalation stays on the default assignee path.",
      icon: CheckCircle2,
      className: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300",
    };
  };
  const sopContentForPersistence = (content = sopContent) => ({
    ...content,
    procedure_links: Array.isArray((content as any).procedure_links) ? (content as any).procedure_links : [],
    escalation: isGeneratedEscalation((content as any).escalation) ? buildCurrentEscalation() : (content as any).escalation,
  });

  useEffect(() => {
    const nextEscalation = buildCurrentEscalation();
    setSopContent(prev => {
      if (!isGeneratedEscalation(prev.escalation) || prev.escalation === nextEscalation) return prev;
      return { ...prev, escalation: nextEscalation };
    });
  }, [realTaskDeadline, row.owner, ttAssignee, taskInformation, rowKey]);

  // Tab Access control states (mirrors Product modal tab access bar)
  const [bulkAccessDropdownOpen, setBulkAccessDropdownOpen] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState<number[]>([]);
  const [bulkViewActive, setBulkViewActive] = useState(true);
  const [bulkEditActive, setBulkEditActive] = useState(true);
  const [accessSaved, setAccessSaved] = useState(false);
  const [hiddenTabs, setHiddenTabs] = useState<string[]>([]);
  const [userPermissions, setUserPermissions] = useState<Record<number, SopSectionPermission>>({
    1: { can_view: true, can_edit: true },
    2: { can_view: true, can_edit: true },
    3: { can_view: true, can_edit: true },
    4: { can_view: true, can_edit: true },
    5: { can_view: true, can_edit: true },
  });
  const [sectionPermissions, setSectionPermissions] = useState<Record<string, Record<number, SopSectionPermission>>>({});
  const tabAccessUsers = [
    { id: 1, name: "Abhishek", email: "abhi8828961929@gmail.com" },
    { id: 2, name: "Prerna", email: "careers.dtlamarketing@gmail.com" },
    { id: 3, name: "Admin", email: "admin@tdo.com" },
    { id: 4, name: "Felya Sof", email: "felyasof@thedressoutlet.com" },
    { id: 5, name: "Admin", email: "admin@example.com" },
  ];
  const defaultSectionPermissions = useCallback(() => {
    return tabAccessUsers.reduce<Record<number, SopSectionPermission>>((acc, user) => {
      acc[user.id] = { can_view: true, can_edit: true };
      return acc;
    }, {});
  }, []);

  const getPermissionsForSection = useCallback((section: string) => {
    return sectionPermissions[section] || userPermissions || defaultSectionPermissions();
  }, [defaultSectionPermissions, sectionPermissions, userPermissions]);

  const updatePermissionsForSection = useCallback((section: string, updater: (current: Record<number, SopSectionPermission>) => Record<number, SopSectionPermission>) => {
    if (!featureRef.current("detail_settings")) return;
    setSectionPermissions(prev => {
      const current = prev[section] || userPermissions || defaultSectionPermissions();
      return { ...prev, [section]: updater(current) };
    });
  }, [defaultSectionPermissions, userPermissions]);

  const currentUserId = useMemo(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("tdo_user") || "null");
      return Number(stored?.id || 0) || null;
    } catch {
      return null;
    }
  }, []);

  const currentUserRole = useMemo(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("tdo_user") || "null");
      return String(stored?.role || "").toLowerCase();
    } catch {
      return "";
    }
  }, []);

  const canManageAssignedAssets = !currentUserRole || currentUserRole === "admin" || currentUserRole === "manager";
  const isReturnsAndExchangesSop = /returns?\s*(?:&|and|\+)\s*exchanges?/i.test(taskName);
  const isRetailPhoneCallsSop = !embedded && !customTask && !subtaskName && isRetailPhoneCallsTask(taskName);
  const isOutOfStockSop = !embedded && !customTask && !subtaskName && isOutOfStockTask(taskName);
  const isMarketplaceSop = !embedded && !customTask && !subtaskName && /^(?:Marketplace health checks|Sellbrite\s*\/\s*LitCommerce sync monitoring)$/i.test(taskName.trim());
  const isFreshdeskTask = /freshdesk/i.test(taskName);

  const canViewSection = useCallback((section: string) => {
    if (!canUseFeature("details")) return false;
    if (section === "returns_workspace") return isReturnsAndExchangesSop;
    if (section === "oos_workspace" && !isOutOfStockSop) return false;
    if (section === "marketplace_workspace" && !isMarketplaceSop) return false;
    if (isOperationsSection(section) && !canViewOperationsWorkspace(section, canUseFeature, operationsUser)) return false;
    const feature = sectionFeature(section);
    if (!feature || !canUseFeature(feature)) return false;
    if (!currentUserId) return true;
    const permission = getPermissionsForSection(section)[currentUserId];
    return permission?.can_view !== false;
  }, [currentUserId, getPermissionsForSection, canUseFeature, isReturnsAndExchangesSop, isOutOfStockSop, isMarketplaceSop, operationsUser]);

  const canEditSection = useCallback((section: string) => {
    const dashboardEditable = isOperationsSection(section) ? canEditOperations : canEditDashboard;
    if (!dashboardEditable || !canUseFeature("detail_edit") || !canViewSection(section)) return false;
    if (section === "returns_workspace") return true;
    if (!currentUserId) return true;
    const permission = getPermissionsForSection(section)[currentUserId];
    return permission?.can_edit !== false;
  }, [canEditDashboard, canEditOperations, currentUserId, getPermissionsForSection, canUseFeature, canViewSection]);
  const sectionAccessRef = useRef({ canViewSection, canEditSection });
  sectionAccessRef.current = { canViewSection, canEditSection };
  const canWriteNow = (section: string) => drawerMountedRef.current && currentInfoKey.current === rowKey && sectionAccessRef.current.canEditSection(section);
  const canWriteInfoNow = () => ["asset", "sop", "resources"].some(canWriteNow);
  const canUseLocalActivity = canUseFeature("detail_activity_local") && canViewSection("checklist");
  const canUseLocalActivityNow = () => drawerMountedRef.current && currentInfoKey.current === rowKey && featureRef.current("detail_activity_local") && sectionAccessRef.current.canViewSection("checklist");


  const currentSectionPermissions = getPermissionsForSection(tab);
  const showOverviewSection = canViewSection("overview");
  const permittedDetailLayout = useMemo(() => detailLayout.layout
    .filter(item => canViewSection(item.id) && (item.id !== "files" || canViewSection("resources")))
    .map(item => showOverviewSection ? item : { ...item, place: "tab" as const, hidden: false }),
  [detailLayout.layout, canViewSection, showOverviewSection]);
  const { tabs: detailTabs, inOverview: detailOverviewTabs } = useLayoutTabs(permittedDetailLayout);
  const canConfigureDetailTabs = showOverviewSection && permittedDetailLayout.length > 1;
  const moveDetailSection = (id: SopDetailTab, direction: number) => {
    const neighbor = permittedDetailLayout[permittedDetailLayout.findIndex(item => item.id === id) + direction];
    if (!neighbor) return;
    const index = detailLayout.layout.findIndex(item => item.id === id);
    const nextIndex = detailLayout.layout.findIndex(item => item.id === neighbor.id);
    detailLayout.move(id, nextIndex - index);
  };
  /* The tabs this popup ACTUALLY has, computed once and used by both the tab
     strip and the Add Components menu.

     It was computed inline in the strip only, so the menu listed every group in
     the registry regardless — a department whose tasks have no subtasks has no
     Workflow tab, yet "Workflow" was still offered there. Offering a component
     for a tab that does not exist is inventing a section. Deriving both from
     the same list is what stops them drifting again. */
  const visibleTabs = useMemo(() => {
    const list: [string, string][] = [["asset", "Info"]];
    if (isFreshdeskTask) {
      list.push(["freshdesk", "Inbox"]);
    }
    if (!isSubtask) {
      list.push(["workflow", "Workflow"]);
    }
    if (isReturnsAndExchangesSop) {
      list.push(["returns_workspace", "Returns workspace"]);
    }
    if (isOutOfStockSop) list.push(["oos_workspace", "Out of Stock workspace"]);
    if (isMarketplaceSop) list.push(["marketplace_workspace", "Marketplace workspace"]);
    list.push(["checklist", "Activity"]);
    list.push(["history", "History"]);
    list.push(["notes", "Notes"]);
    return list.filter(([key]) => !hiddenTabs.includes(key) && canViewSection(key));
  }, [isSubtask, hiddenTabs, canViewSection, isReturnsAndExchangesSop, isFreshdeskTask, isOutOfStockSop, isMarketplaceSop]);

  /* The registry groups things by the tab they were lifted from; the drawer
     calls one of them `checklist` and the registry calls it `activity`. Mapped
     explicitly rather than hoped to match. */
  const availableFieldTabs = useMemo(() => {
    const keys = new Set(visibleTabs.map(([k]) => k));
    const has = (drawerKey: string) => keys.has(drawerKey);
    const out = new Set<string>();
    if (has("asset")) out.add("asset");
    if (has("sop")) out.add("sop");
    if (has("workflow")) out.add("workflow");
    if (has("checklist")) out.add("activity");
    if (has("history")) out.add("history");
    if (has("resources")) out.add("resources");
    if (has("insight")) out.add("insight");
    return out;
  }, [visibleTabs]);
  /* Which registry tab the Push to Overview menu should scope itself to.
     `undefined` on Overview — that tab is a destination, not a source, so it
     has no components of its own and the whole catalogue is offered instead.
     The drawer calls one tab `checklist` and the registry calls it `activity`,
     so that pair is mapped explicitly rather than hoped to match — the same
     mapping `availableFieldTabs` above already makes. */
  const pushMenuTab = useMemo((): SopFieldTab | undefined => {
    if (tab === "overview") return undefined;
    const key = tab === "checklist" ? "activity" : tab;
    return (SOP_TAB_ORDER as string[]).includes(key) ? (key as SopFieldTab) : undefined;
  }, [tab]);

  const currentTabCanEdit = canEditSection(tab);

  useEffect(() => {
    if (selectedUserIds.length === 0) {
      setBulkViewActive(true);
      setBulkEditActive(true);
      return;
    }
    const selectedPermissions = selectedUserIds.map(id => currentSectionPermissions[id] || { can_view: true, can_edit: true });
    setBulkViewActive(selectedPermissions.every(perm => perm.can_view));
    setBulkEditActive(selectedPermissions.every(perm => perm.can_edit));
  }, [currentSectionPermissions, selectedUserIds]);
  useEffect(() => {
    if (canViewSection(tab) && !hiddenTabs.includes(tab) &&
        (!(tab in SOP_DETAIL_TABS.blocks) || detailTabs.some(item => item.id === tab))) return;
    setTab(detailTabs[0]?.id || visibleTabs[0]?.[0] || (canManageTools ? customTabs[0]?.id : "") || "");
  }, [canViewSection, hiddenTabs, detailTabs, visibleTabs, tab, canManageTools, customTabs]);

  // Load configuration from database on mount or rowKey change
  useEffect(() => {
    if (!rowKey || !featureRef.current("details")) return;

    try {
      const savedConfig = localStorage.getItem(`sop_tab_access_${rowKey}`);
      if (savedConfig) {
        const parsed = JSON.parse(savedConfig);
        if (parsed.userPermissions) setUserPermissions(parsed.userPermissions);
        if (parsed.sectionPermissions) setSectionPermissions(migrateOverviewToAsset(parsed.sectionPermissions));
        else if (parsed.userPermissions) {
          setSectionPermissions({
            asset: parsed.userPermissions,
            overview: parsed.userPermissions,
            sop: parsed.userPermissions,
            workflow: parsed.userPermissions,
            checklist: parsed.userPermissions,
            history: parsed.userPermissions,
            resources: parsed.userPermissions,
            insight: parsed.userPermissions,
          });
        }
        if (parsed.selectedUserIds) setSelectedUserIds(parsed.selectedUserIds);
      }
    } catch (e) { }

    // 1. Fetch details
    api.sop.getTaskDetails(rowKey)
      .then(data => {
        if (!featureRef.current("details") || currentInfoKey.current !== rowKey) return;
        if (data) {
          setWorkflowType(data.workflow_type);
          if (data.style) {
            if (["Product photography", "Commercial fashion", "Lifestyle", "Editorial"].includes(data.style)) {
              setTtStyle(data.style);
              setIsTtCustomStyleSelected(false);
            } else {
              setTtStyle("custom");
              setTtCustomStyle(data.style);
              setIsTtCustomStyleSelected(true);
            }
          }
          if (data.assignee) {
            const standardOwners = availableOwners && availableOwners.length > 0 ? availableOwners : ["Abhishek", "Bisma", "Anita", "Varinder", "Adelina"];
            if (standardOwners.includes(data.assignee)) {
              setTtAssignee(data.assignee);
              setIsTtCustomAssigneeSelected(false);
            } else {
              setTtAssignee("custom");
              setTtCustomAssignee(data.assignee);
              setIsTtCustomAssigneeSelected(true);
            }
          }
          if (data.priority) setTtPriority(data.priority);
          if (data.status) setTtProgress(data.status);
          if (data.expected_hours !== undefined) setTtHours(data.expected_hours);
          if (data.expected_deadline) setTtDeadline(data.expected_deadline);
          if (data.images) setTtImages(data.images);
          if (data.videos) setTtVideos(data.videos);
          if (data.is_saved !== undefined) setIsSaved(data.is_saved);
          if (data.is_active !== undefined) setIsActive(data.is_active);
          if (data.approval_status !== undefined) setApprovalStatus(data.approval_status);
          if (data.department) {
            if (["Customer Service", "AI Team", "Content", "Finance", "Klaviyo", "Listings", "Marketing", "Marketplaces", "Operations", "Remote"].includes(data.department)) {
              setTtDepartment(data.department);
              setIsTtCustomDepartmentSelected(false);
            } else {
              setTtDepartment("custom");
              setTtCustomDepartment(data.department);
              setIsTtCustomDepartmentSelected(true);
            }
          }

          // Load real reference links
          if (data.reference_links) {
            setReferenceLinks(normalizeReferenceLinks(data.reference_links));
          } else {
            setReferenceLinks([]);
          }

          // Load real SOP content
          if (data.description) {
            try {
              const parsed = JSON.parse(data.description);
              if (parsed && typeof parsed === "object" && "purpose" in parsed) {
                setSopContent({
                  ...parsed,
                  procedure_links: Array.isArray((parsed as any).procedure_links) ? (parsed as any).procedure_links : [],
                  escalation: isGeneratedEscalation((parsed as any).escalation)
                    ? generatedEscalationFor(row.owner || "Unassigned", [], data.expected_deadline || realTaskDeadline)
                    : (parsed as any).escalation,
                });
              } else {
                setSopContent({
                  purpose: data.description,
                  trigger: row.often || "Daily",
                  procedure: subtasks && subtasks.length > 0
                    ? subtasks.map((sub, i) => `${i + 1}. ${sub.subtask}`).join("\n")
                    : "No procedure steps documented yet.",
                  procedure_links: [],
                  exceptions: "Report anomalies to supervisor.",
escalation: generatedEscalationFor(row.owner || "Unassigned", [], data.expected_deadline || realTaskDeadline),
                  standard: `Mark all checklist items as done.`
                });
              }
            } catch (e) {
              setSopContent({
                purpose: data.description,
                trigger: row.often || "Daily",
                procedure: subtasks && subtasks.length > 0
                  ? subtasks.map((sub, i) => `${i + 1}. ${sub.subtask}`).join("\n")
                  : "No procedure steps documented yet.",
                procedure_links: [],
                exceptions: "Report anomalies to supervisor.",
                escalation: generatedEscalationFor(row.owner || "Unassigned", [], data.expected_deadline || realTaskDeadline),
                standard: `Mark all checklist items as done.`
              });
            }
          } else {
            // Default generated dynamically using sheet info
            setSopContent({
              purpose: row.description || "Define the primary purpose and objectives of this standard operating procedure.",
              trigger: row.often || "Daily",
              procedure: subtasks && subtasks.length > 0
                ? subtasks.map((sub, i) => `${i + 1}. ${sub.subtask}`).join("\n")
                : "No procedure steps documented yet.",
              procedure_links: [],
              exceptions: "Report anomalies to supervisor.",
              escalation: generatedEscalationFor(row.owner || "Unassigned", [], realTaskDeadline),
              standard: `All items must be marked done and spot checked by: ${row.spot_checker || "Adelina"}`
            });
          }
          // Load database-backed assets
          const loadedAssets: SopAsset[] = [];
          if (data.images && Array.isArray(data.images)) {
            data.images.forEach((img: string, idx: number) => {
              loadedAssets.push({
                id: `db-img-${idx}-${Date.now()}`,
                name: `Reference Image ${idx + 1}`,
                type: "image",
                url: img,
                size: 0,
                addedAt: new Date().toISOString()
              });
            });
          }
          if (data.videos && Array.isArray(data.videos)) {
            data.videos.forEach((vid: string, idx: number) => {
              loadedAssets.push({
                id: `db-vid-${idx}-${Date.now()}`,
                name: `Reference Video ${idx + 1}`,
                type: "video",
                url: vid,
                size: 0,
                addedAt: new Date().toISOString()
              });
            });
          }
          if (loadedAssets.length > 0) {
            setAssets(loadedAssets);
          } else {
            // Fallback to local storage if database images/videos are empty
            try {
              const saved = localStorage.getItem(assetStorageKey);
              setAssets(saved ? JSON.parse(saved) : []);
            } catch {
              setAssets([]);
            }
          }


        }
      })
      .catch(err => console.error("Error loading task details:", err));

  }, [rowKey, availableOwners, canUseFeature("details")]);

  const overviewItems = embedded ? sopBoard.overview1 : tab === "overview" ? sopBoard.overview2 : [];
  const needsHistory = canViewSection("history") && ((!embedded && tab === "history") || overviewItems.some(item => item.fieldId === "history.log"));
  const needsActivityLog = canViewSection("checklist") && ((!embedded && tab === "checklist") || overviewItems.some(item => item.fieldId === "activity.list"));

  // Hidden sections do not compete with the record's details on opening.
  useEffect(() => {
    if (!rowKey || !canUseFeature("details") || !needsHistory) return;
    let cancelled = false;
    setLoadingHistory(true);
    api.sop.getMonitoringSummary()
      .then(summary => {
        if (cancelled) return;
        const taskNameClean = taskName.trim().toLowerCase();
        const filtered = (summary?.active_runs || []).filter((run: any) => {
          const runSopNameClean = (run.sop_name || "").trim().toLowerCase();
          return runSopNameClean === taskNameClean || rowKey.toLowerCase().includes(runSopNameClean);
        });
        setRealHistory(filtered.map((run: any) => ({
          id: `WO-${String(run.id).padStart(3, '0')}`,
          date: run.started_at ? run.started_at.split("T")[0] : new Date().toISOString().split("T")[0],
          runner: run.started_by_name || "System",
          status: run.status === "completed" ? "PASSED" : run.status === "on_hold" ? "FLAGGED" : "RUNNING",
          notes: `SOP execution run under department: ${run.department_name || "Operations"}.`,
          reviewer: "Carol"
        })));
      })
      .catch(err => { if (!cancelled) console.error("Failed to load SOP run history:", err); })
      .finally(() => { if (!cancelled) setLoadingHistory(false); });
    return () => { cancelled = true; };
  }, [rowKey, taskName, needsHistory, canUseFeature("details")]);

  const assetStorageKey = `sop.assets.${rowKey}`;
  const sourceAnalytics = (row as SopRowWithAnalytics).analytics;
  const metricAnalytics = sourceAnalytics?.mode === "metric" ? sourceAnalytics : undefined;
  const sourceChecklistAnalytics = sourceAnalytics?.mode === "source_checklist" ? sourceAnalytics : undefined;
  const weekStorageKey = checklistWeek === "past" ? "past" : "this";
  /* The "As Needed" received counter is a shared record of work arriving, so
     it goes to the SERVER like the daily counts. Stored in the same activity
     table under a `::received` row key against the week's first date — one
     value per row per week, which is exactly what it is. */
  const updateReceivedCount = (itemKey: string, val: number) => {
    if (!(canWriteNow("checklist"))) return;
    const nextVal = Math.max(0, val);
    setReceivedCounts(prev => ({ ...prev, [`${itemKey}.${weekStorageKey}`]: nextVal }));
    const weekDay = checklistDays[0]?.dateValue;
    if (!weekDay) return;
    void api.saveSopActivityDaily({
      sop_task_key: rowKey, row_key: `${itemKey}::received`, day: weekDay, count: nextVal,
    }).catch(() => { /* re-read on next open gives the server's truth */ });
  };
  const saveSopContent = () => {
    if (!canWriteNow("sop")) return;
    const detailsPayload = {
      sop_task_key: rowKey,
      sheet_row: (row as any).id ? undefined : row.sheet_row,
      work_order_id: Number((row as any)?.id) || undefined,
      workflow_type: workflowType || "hourly",
      style: ttStyle === "custom" ? ttCustomStyle : ttStyle,
      assignee: ttAssignee === "custom" ? ttCustomAssignee : ttAssignee,
      priority: ttPriority,
      status: ttProgress,
      expected_hours: Number(ttHours) || 0,
      expected_deadline: ttDeadline || null,
      images: ttImages || [],
      videos: ttVideos || [],
      description: JSON.stringify(sopContentForPersistence()),
      reference_links: referenceLinks || [],
      department: ttDepartment === "custom" ? ttCustomDepartment : ttDepartment,
      subtasks: subtasks && subtasks.length > 0 ? subtasks.map(s => ({ title: s.subtask, assigned_to: s.owner || "", priority: "medium", status: s.status?.status || "open" })) : []
    };

    api.sop.saveTaskDetails(detailsPayload)
      .then(() => {
        setIsSaved(true);
        setTtSaveFeedback("SOP instructions saved to database successfully!");
        setTimeout(() => setTtSaveFeedback(null), 4000);
      })
      .catch(err => {
        console.error("Failed to save SOP instructions:", err);
        setTtSaveFeedback("Error: Failed to save to database");
        setTimeout(() => setTtSaveFeedback(null), 4000);
      });
  };

  const uniqueUrls = (items: string[]) => {
    const seen = new Set<string>();
    return items.filter((item) => {
      const key = String(item || "").trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  const uniqueReferenceLinkItems = (items: ReferenceLink[]) => {
    const seen = new Set<string>();
    return items.filter((item) => {
      const key = String(item.url || "").trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  const persistSopAssetColumns = async (
    nextImages: string[],
    nextVideos: string[],
    nextReferenceLinks: ReferenceLink[],
    nextSopContent = sopContent,
  ) => {
    if (!canWriteInfoNow()) return;
    const detailsPayload = {
      sop_task_key: rowKey,
      sheet_row: (row as any).id ? undefined : row.sheet_row,
      work_order_id: Number((row as any)?.id) || undefined,
      workflow_type: workflowType || "hourly",
      style: ttStyle === "custom" ? ttCustomStyle : ttStyle,
      assignee: ttAssignee === "custom" ? ttCustomAssignee : ttAssignee,
      priority: ttPriority,
      status: ttProgress,
      expected_hours: Number(ttHours) || 0,
      expected_deadline: ttDeadline || null,
      images: uniqueUrls(nextImages),
      videos: uniqueUrls(nextVideos),
      description: JSON.stringify(sopContentForPersistence(nextSopContent)),
      reference_links: uniqueReferenceLinkItems(nextReferenceLinks),
      department: ttDepartment === "custom" ? ttCustomDepartment : ttDepartment,
      subtasks: subtasks && subtasks.length > 0 ? subtasks.map(s => ({ title: s.subtask, assigned_to: s.owner || "", priority: "medium", status: s.status?.status || "open" })) : []
    };
    await api.sop.saveTaskDetails(detailsPayload);
    setIsSaved(true);
  };

  const removeProcedureLink = async (item: { kind: SopAssetLinkKind; title: string; url: string }, source: "inline" | "structured") => {
    if (!(canWriteNow("sop"))) return;
    const cleanUrl = String(item.url || "").trim();
    if (!cleanUrl) return;

    const currentProcedureLinks = Array.isArray((sopContent as any).procedure_links)
      ? ((sopContent as any).procedure_links as { kind: SopAssetLinkKind; title: string; url: string }[])
      : [];
    const nextProcedureLinks = currentProcedureLinks.filter((link) => !(link.kind === item.kind && String(link.url || "").trim() === cleanUrl));
    const nextProcedure = source === "inline"
      ? String(sopContent.procedure || "")
        .split("\n")
        .filter((line) => !new RegExp(`^\\s*${item.kind === "image" ? "Image link" : item.kind === "video" ? "Video link" : "Reference link"}:\\s*${cleanUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i").test(line))
        .join("\n")
      : sopContent.procedure;
    const nextSopContent = { ...sopContent, procedure: nextProcedure, procedure_links: nextProcedureLinks };

    const nextImages = item.kind === "image" ? ttImages.filter((url) => String(url || "").trim() !== cleanUrl) : ttImages;
    const nextVideos = item.kind === "video" ? ttVideos.filter((url) => String(url || "").trim() !== cleanUrl) : ttVideos;
    const nextReferenceLinks = item.kind === "reference" ? referenceLinks.filter((link) => String(link.url || "").trim() !== cleanUrl) : referenceLinks;

    setSopContent(nextSopContent);
    if (item.kind === "image") {
      setTtImages(nextImages);
      setAssignedAssets((prev) => prev.filter((asset) => String(asset.url || "").trim() !== cleanUrl));
      setEmployeeAssets((prev) => prev.filter((asset) => String(asset.url || "").trim() !== cleanUrl));
    } else if (item.kind === "video") {
      setTtVideos(nextVideos);
      setAssignedAssets((prev) => prev.filter((asset) => String(asset.url || "").trim() !== cleanUrl));
      setEmployeeAssets((prev) => prev.filter((asset) => String(asset.url || "").trim() !== cleanUrl));
    } else {
      setReferenceLinks(nextReferenceLinks);
      setAssignedLinks((prev) => prev.filter((link) => String(link.url || "").trim() !== cleanUrl));
      setEmployeeLinks((prev) => prev.filter((link) => String(link.url || "").trim() !== cleanUrl));
    }

    const woId = Number((row as any)?.id);
    if (woId) {
      try {
        const attachments = await api.workOrders.getAttachments(woId);
        if (!canWriteNow("sop")) return;
        const matches = Array.isArray(attachments) ? attachments.filter((att: any) => String(att.file_path || "").trim() === cleanUrl) : [];
        await Promise.all(matches.map((att: any) => api.workOrders.deleteAttachment(woId, Number(att.id))));
        emitWorkOrderUpdated(woId);
      } catch (err) {
        console.error("Failed to delete procedure attachment from work order:", err);
      }
    }

    await persistSopAssetColumns(nextImages, nextVideos, nextReferenceLinks, nextSopContent);
  };
  /* The people this popup can assign to. `availableOwners` is the section's
     own owner list, so combined cells are split here exactly as they are in the
     page filter — one roster, one behaviour. */
  const ownerRoster = useMemo(() => splitOwnerNames(availableOwners ?? []), [availableOwners]);

  const checklistStorageKey = `sop.weekChecklist.${rowKey}.${weekStorageKey}`;
  const moodStorageKey = `sop.dayMoods.${rowKey}.${weekStorageKey}`;
  /* Per-row owner overrides and per-day counts, held on the SERVER — these are
     shared facts about work done, so a browser-local copy would have shown one
     person's numbers to nobody else and lost them on a cache clear. */
  /* Which Activity row's description is on screen. One popover for the table,
     so every tab — SOP, Customer Service, Wholesale Customer Service and the
     rest — gets it from the same place rather than each growing its own. */
  const [descriptionRow, setDescriptionRow] = useState<{ label: string; description?: string; owner?: string; frequency?: string } | null>(null);

  const [checklistOwners, setChecklistOwners] = useState<Record<string, string>>({});
  const [activityPriorities, setActivityPriorities] = useState<Record<string, string>>({});
  const [activityNotes, setActivityNotes] = useState<Record<string, string>>({});
  /* Which rows have their notes editor open. Presentation only — the note text
     and every save handler are untouched. A full-width notes block under EVERY
     row broke the table's rhythm and pushed the rows apart; collapsed by
     default, the table reads as a table and the editor is one click away.
     A row with text already in it opens on its own, so nothing is hidden. */
  const [openActivityNotes, setOpenActivityNotes] = useState<Record<string, boolean>>({});
  const [activityLog, setActivityLog] = useState<SopActivityLogRow[]>([]);
  const [activityLogSaving, setActivityLogSaving] = useState<string | null>(null);
  const [managerNoteJournal, setManagerNoteJournal] = useState("");
  const [agentNoteJournal, setAgentNoteJournal] = useState("");
  const [savingManagerNote, setSavingManagerNote] = useState(false);
  const [savingAgentNote, setSavingAgentNote] = useState(false);
  const managerNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const agentNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dailyCounts, setDailyCounts] = useState<Record<string, Record<string, number>>>({});
  useEffect(() => {
    if (!canUseFeature("detail_image") || !["asset", "sop", "resources"].some(canViewSection)) setLightboxAsset(null);
    if (!canUseFeature("detail_description") || !canViewSection("checklist")) setDescriptionRow(null);
    if (!canUseFeature("detail_tickets") || !canViewSection("checklist")) setCsTicketDrill(null);
    if (!canUseFeature("detail_settings")) { setShowSettings(false); setBulkAccessDropdownOpen(false); }
    if (!canManageTools) { setIsAddTabModalOpen(false); setTabDropActive(false); }
    if (!canEditSection("sop")) setProcedureLinkOpen(false);
    if (!canEditSection("notes")) {
      if (managerNoteTimer.current) clearTimeout(managerNoteTimer.current);
      if (agentNoteTimer.current) clearTimeout(agentNoteTimer.current);
      setSavingManagerNote(false); setSavingAgentNote(false);
    }
    if (!canEditSection("checklist")) setOpenActivityNotes({});
  }, [canUseFeature("detail_image"), canUseFeature("detail_description"), canUseFeature("detail_tickets"), canUseFeature("detail_settings"), canViewSection("asset"), canViewSection("checklist"), canEditSection("sop"), canEditSection("notes"), canEditSection("checklist"), canManageTools]);

  const managerNoteStorageKey = `sop.managerNotes.${currentUserId || "guest"}.${rowKey}`;

  useEffect(() => {
    try { setManagerNoteJournal(localStorage.getItem(managerNoteStorageKey) || ""); }
    catch { setManagerNoteJournal(""); }
    setAgentNoteJournal("");
  }, [managerNoteStorageKey, rowKey]);

  useEffect(() => () => {
    if (managerNoteTimer.current) clearTimeout(managerNoteTimer.current);
    if (agentNoteTimer.current) clearTimeout(agentNoteTimer.current);
  }, []);

  const scheduleManagerNoteSave = (next: string) => {
    if (!(canWriteNow("notes"))) return;
    setManagerNoteJournal(next);
    setSavingManagerNote(true);
    if (managerNoteTimer.current) clearTimeout(managerNoteTimer.current);
    managerNoteTimer.current = setTimeout(() => {
      if (!canWriteNow("notes")) return;
      try { localStorage.setItem(managerNoteStorageKey, next); } catch { }
      setSavingManagerNote(false);
    }, 500);
  };

  const scheduleAgentNoteSave = (next: string) => {
    if (!(canWriteNow("notes"))) return;
    setAgentNoteJournal(next);
    setSavingAgentNote(true);
    if (agentNoteTimer.current) clearTimeout(agentNoteTimer.current);
    agentNoteTimer.current = setTimeout(() => {
      if (!canWriteNow("notes")) return;
      void api.saveSopActivityOwner({ sop_task_key: rowKey, row_key: rowKey, agent_notes: next })
        .finally(() => setSavingAgentNote(false));
    }, 700);
  };

  const persistTaskInformation = async (itemKey: string, patch: SopTaskInformation, section = "asset") => {
    if (!canWriteNow(section) || infoSavingRef.current) throw new Error("Wait for the current save to finish or check your edit access.");
    if (!Object.keys(patch).length) return;
    const scope = rowKey;
    infoSavingRef.current = true;
    infoRevision.current++;
    setInfoSaving(true);
    setInfoError("");
    try {
      const result = await api.saveSopActivityOwner({ sop_task_key: scope, row_key: itemKey, ...patch });
      if (currentInfoKey.current !== scope || !canWriteNow(section)) return;
      const { success: _success, row_key: identity, ...saved } = result as any;
      setTaskInformation(previous => ({ ...previous, [identity]: { ...previous[identity], ...saved } }));
      if (saved.owner !== undefined) setChecklistOwners(previous => ({ ...previous, [identity]: saved.owner! }));
      if (saved.priority !== undefined) setActivityPriorities(previous => ({ ...previous, [identity]: saved.priority! }));
      if (saved.frequency !== undefined) {
        if (identity === rowKey) setChecklistFrequency(saved.frequency);
        else setSubtaskChecklistState(previous => ({ ...previous, [identity]: { ...(previous[identity] || { checks: {}, date: "" }), frequency: saved.frequency! } }));
      }
      if (customTask) {
        emitWorkOrderUpdated(customTask.id);
        const customPatch: any = {};
        if (patch.owner !== undefined) customPatch.assignee_name = patch.owner;
        if (patch.priority !== undefined) customPatch.priority = patch.priority;
        if (patch.frequency !== undefined) customPatch.recurrence_rule = patch.frequency;
        if (patch.description !== undefined) customPatch.description = patch.description;
        if (Object.keys(customPatch).length) {
          void api.customTasks.update(customTask.id, customPatch).then(() => {
            window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
          }).catch(() => {});
        }
      }
    } catch (error) {
      if (currentInfoKey.current === scope) setInfoError(error instanceof Error ? error.message : "Could not save task information. Please try again.");
      throw error;
    } finally { infoRevision.current++; infoSavingRef.current = false; setInfoSaving(false); }
  };
  const saveActivityInformation = (itemKey: string, patch: SopTaskInformation) => {
    void persistTaskInformation(itemKey, patch, "checklist").catch(() => {});
  };
  const setRowOwnerFor = (itemKey: string, value: string) => saveActivityInformation(itemKey, { owner: value });
  const setRowPriorityFor = (itemKey: string, value: string) => saveActivityInformation(itemKey, { priority: value });

  const addActivityRecord = async (data: Omit<SopActivityLogRow, "id" | "created_at">) => {
    if (!(canWriteNow("checklist"))) return;
    setActivityLogSaving(data.row_key);
    try {
      const created = await api.createSopActivityLog({ sop_task_key: rowKey, ...data });
      if (!canWriteNow("checklist")) return;
      setActivityLog(previous => [created, ...previous]);
      setActivityNotes(previous => ({ ...previous, [data.row_key]: "" }));
      void api.saveSopActivityOwner({ sop_task_key: rowKey, row_key: data.row_key, notes: "" });
    } catch (error) {
      if (canWriteNow("checklist")) setInfoError(error instanceof Error ? error.message : "Activity log is unavailable.");
    } finally {
      setActivityLogSaving(null);
    }
  };

  /** One day's count. Empty or 0 clears the day rather than storing a zero. */
  const setDailyCountFor = (itemKey: string, dayKey: string, raw: string) => {
    if (!(canWriteNow("checklist"))) return;
    const n = Math.max(0, Math.min(9999, Math.floor(Number(raw) || 0)));
    setDailyCounts(prev => {
      const row = { ...(prev[itemKey] || {}) };
      if (n > 0) row[dayKey] = n; else delete row[dayKey];
      return { ...prev, [itemKey]: row };
    });
    const day = checklistDays.find(d => d.key === dayKey)?.dateValue;
    if (!day) return;
    void api.saveSopActivityDaily({ sop_task_key: rowKey, row_key: itemKey, day, count: n })
      .catch(() => { /* the next open re-reads the server's truth */ });
  };
  const checklistDateStorageKey = `sop.weekChecklistDate.${rowKey}.${weekStorageKey}`;
  const checklistRows = useMemo(() => {
    const parentRow = { key: rowKey, label: title, description: row.description || "No description in the sheet.", owner: row.owner || "Unassigned", often: row.often || "Daily", priority: row.priority || "medium", done: Boolean(row.status?.done) };
    if (isSubtask) return [parentRow];
    return [
      parentRow,
      ...subtasks.map(sub => ({
        key: subtaskInfoKey(sub),
        label: sub.subtask || "Subtask",
        description: taskInformation[subtaskInfoKey(sub)]?.description ?? sub.description ?? "No description in the sheet.",
        owner: sub.owner || row.owner || "Unassigned",
        often: sub.often || row.often || "Daily",
        priority: sub.priority || row.priority || "medium",
        done: Boolean(sub.status?.done),
      })),
    ];
  }, [isSubtask, row, rowKey, subtasks, taskName, title, taskInformation, customTask]);
  const checklistDays = useMemo(() => {
    const today = new Date();
    const monday = new Date(today);
    const dayIndex = today.getDay();
    const daysFromMonday = dayIndex === 0 ? -6 : 1 - dayIndex;
    monday.setDate(today.getDate() + daysFromMonday + (checklistWeek === "past" ? -7 : 0));
    return SOP_WEEKDAY_CHECKLIST.map((day, index) => {
      const date = new Date(monday);
      date.setDate(monday.getDate() + index);
      return {
        ...day,
        dateLabel: date.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
        dateValue: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
      };
    });
  }, [checklistWeek, rowKey]);

  /* Loaded from the server for the week on screen, so a count entered by one
     person is the count everybody sees. Keyed by REAL DATE, not "mon"/"tue" —
     a weekday key would silently carry last week's numbers into this one. */
  useEffect(() => {
    const days = checklistDays.map(d => d.dateValue).filter(Boolean).sort();
    if (!rowKey || !featureRef.current("details") || days.length === 0) return;
    let cancelled = false;
    const revision = infoRevision.current;
    api.getSopActivityState(rowKey, days[0], days[days.length - 1])
      .then(res => {
        if (cancelled) return;
        const byRow: Record<string, Record<string, number>> = {};
        (res.counts || []).forEach(c => {
          if (c.row_key.endsWith("::received")) return;
          const dayKey = checklistDays.find(d => d.dateValue === c.day)?.key;
          if (!dayKey) return;
          (byRow[c.row_key] ||= {})[dayKey] = c.count;
        });
        setDailyCounts(byRow);
        if (revision !== infoRevision.current || infoSavingRef.current) return;
        setTaskInformation((res as any).information || {});
        setChecklistOwners(res.owners || {});
        setActivityPriorities(res.priorities || {});
        setActivityNotes(res.notes || {});
        setAgentNoteJournal(res.agent_notes?.[rowKey] || "");
        /* Restore the saved frequency. Without this the effect below resets it
           from the sheet on every open, which is what put the checkboxes back
           after a hard refresh and made the typed counts look lost — they were
           on the server the whole time, just not being rendered. */
        // `::received` rows are the As Needed counters, not day counts.
        const received: Record<string, number> = {};
        (res.counts || []).forEach(c => {
          if (!c.row_key.endsWith("::received")) return;
          received[`${c.row_key.replace("::received", "")}.${weekStorageKey}`] = c.count;
        });
        if (Object.keys(received).length) setReceivedCounts(prev => ({ ...prev, ...received }));

        const freqs = res.frequencies || {};
        if (freqs[rowKey] || freqs["__parent__"]) setChecklistFrequency(freqs[rowKey] || freqs["__parent__"]);
        setSubtaskChecklistState(prev => {
          const next = { ...prev };
          Object.entries(freqs).forEach(([k, v]) => {
            if (k === "__parent__" || !v) return;
            next[k] = { ...(next[k] || { checks: {}, date: "", frequency: v }), frequency: v };
          });
          return next;
        });
      })
      .catch(() => { /* leave the week empty rather than showing stale numbers */ });
    return () => { cancelled = true; };
  }, [rowKey, checklistDays, canUseFeature("details")]);

  useEffect(() => {
    if (!rowKey || !featureRef.current("details")) return;
    let cancelled = false;
    if (!needsActivityLog) return;
    api.getSopActivityLog(rowKey)
      .then(rows => { if (!cancelled) setActivityLog(rows || []); })
      .catch(() => { if (!cancelled) setActivityLog([]); });
    return () => { cancelled = true; };
  }, [rowKey, needsActivityLog, canUseFeature("details")]);


  // Removed competing useEffect hook to prevent overwriting fetched backend assets.

  const saveAssets = (next: SopAsset[]) => {
    if (!canWriteInfoNow()) return;
    if (!canEditDashboard) return;
    setAssets(next);
    try {
      localStorage.setItem(assetStorageKey, JSON.stringify(next));
      setAssetError(null);
    } catch {
      setAssetError("Assets are too large for browser storage. Try smaller files or fewer uploads.");
    }

    const images = next.filter(a => a.type === "image").map(a => a.url);
    const videos = next.filter(a => a.type === "video").map(a => a.url);

    const detailsPayload = {
      sop_task_key: rowKey,
      sheet_row: (row as any).id ? undefined : row.sheet_row,
      work_order_id: Number((row as any)?.id) || undefined,
      workflow_type: workflowType || "hourly",
      style: ttStyle === "custom" ? ttCustomStyle : ttStyle,
      assignee: ttAssignee === "custom" ? ttCustomAssignee : ttAssignee,
      priority: ttPriority,
      status: ttProgress,
      expected_hours: Number(ttHours) || 0,
      expected_deadline: ttDeadline || null,
      images,
      videos,
      description: JSON.stringify(sopContentForPersistence()),
      reference_links: referenceLinks || [],
      department: ttDepartment === "custom" ? ttCustomDepartment : ttDepartment,
      subtasks: subtasks && subtasks.length > 0 ? subtasks.map(s => ({ title: s.subtask, assigned_to: s.owner || "", priority: "medium", status: s.status?.status || "open" })) : []
    };

    api.sop.saveTaskDetails(detailsPayload)
      .then(() => {
        setIsSaved(true);
        setTtImages(images);
        setTtVideos(videos);
      })
      .catch(err => {
        console.error("Failed to auto-save assets to SQLite:", err);
      });
  };

  const addAssets = async (files: FileList | null, category: "assigned" | "employee" = "assigned") => {
    if (!(canWriteNow("resources") && (category !== "assigned" || canManageAssignedAssets))) return;
    if (!files?.length) return;
    const supported = Array.from(files).filter(file => file.type.startsWith("image/") || file.type.startsWith("video/"));
    if (supported.length !== files.length) setAssetError("Only image and video files can be attached here.");

    const woId = Number((row as any)?.id);
    if (woId) {
      try {
        const uploadPromises = supported.map(async (file) => {
          if (!canWriteNow("resources")) throw new Error("Edit access was removed.");
          const att = await api.workOrders.uploadAttachment(woId, file, category);
          const lowerFilename = file.name.toLowerCase();
          const isVideo = lowerFilename.endsWith(".mp4") || lowerFilename.endsWith(".mov") || lowerFilename.endsWith(".webm") || file.type.startsWith("video/");
          return {
            id: isVideo ? `wo-att-vid-${att.id}` : `wo-att-img-${att.id}`,
            name: file.name,
            type: isVideo ? "video" as const : "image" as const,
            url: att.file_path,
            size: file.size,
            addedAt: new Date().toISOString()
          };
        });
        const nextFiles = await Promise.all(uploadPromises);
        if (!canWriteNow("resources")) return;
        if (category === "employee") {
          setEmployeeAssets(prev => [...prev.filter(p => !nextFiles.some(l => l.url === p.url)), ...nextFiles]);
        } else {
          setAssignedAssets(prev => [...prev.filter(p => !nextFiles.some(l => l.url === p.url)), ...nextFiles]);
        }
        setAssetError(null);
        emitWorkOrderUpdated(woId);
      } catch (err) {
        console.error("Failed to upload assets to work order:", err);
        setAssetError("Could not upload files to server. Please try again.");
      }
    } else {
      const readFile = (file: File) => new Promise<SopAsset>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({
          id: `${Date.now()}-${file.name}-${Math.random().toString(36).slice(2)}`,
          name: file.name,
          type: file.type.startsWith("video/") ? "video" : "image",
          url: String(reader.result || ""),
          size: file.size,
          addedAt: new Date().toISOString(),
        });
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });

      try {
        const nextFiles = await Promise.all(supported.map(readFile));
        saveAssets([...assets, ...nextFiles]);
      } catch {
        setAssetError("Could not attach one of these files. Please try again.");
      }
    }
  };

  const removeAsset = (assetId: string) => {
    if (!(canWriteNow("asset"))) return;
    const assetToRemove = assets.find(a => a.id === assetId);
    saveAssets(assets.filter(asset => asset.id !== assetId));

    const woId = Number((row as any)?.id);
    if (woId && assetToRemove && assetToRemove.id.startsWith("wo-att-")) {
      const parts = assetToRemove.id.split("-");
      const sqlid = Number(parts[parts.length - 1]);
      if (sqlid) {
        api.workOrders.deleteAttachment(woId, sqlid).then(() => emitWorkOrderUpdated(woId)).catch(err => {
          console.error("Failed to delete attachment from work order:", err);
        });
      }
    }
  };

  const removeCategorizedAsset = (kind: "assigned" | "employee", assetId: string) => {
    if (!(canWriteNow("resources") && (kind !== "assigned" || canManageAssignedAssets))) return;
    const list = kind === "assigned" ? assignedAssets : employeeAssets;
    const assetToRemove = list.find(a => a.id === assetId);
    if (kind === "assigned") {
      setAssignedAssets(prev => prev.filter(a => a.id !== assetId));
    } else {
      setEmployeeAssets(prev => prev.filter(a => a.id !== assetId));
    }

    const woId = Number((row as any)?.id);
    if (woId && assetToRemove && assetToRemove.id.startsWith("wo-att-")) {
      const parts = assetToRemove.id.split("-");
      const sqlid = Number(parts[parts.length - 1]);
      if (sqlid) {
        api.workOrders.deleteAttachment(woId, sqlid).then(() => emitWorkOrderUpdated(woId)).catch(err => {
          console.error("Failed to delete attachment from work order:", err);
        });
      }
    }
  };

  const formatAssetSize = (size: number) => {
    if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    if (size >= 1024) return `${Math.round(size / 1024)} KB`;
    return `${size} B`;
  };

  const buildSopTaskDescription = (r: SopTask | SopSubtask) => {
    return r.description || "";
  };

  const toggleSub = (rowId: number) => setExpandedSub(prev => {
    const next = new Set(prev);
    next.has(rowId) ? next.delete(rowId) : next.add(rowId);
    return next;
  });

  // Reset to the Overview tab whenever we drill between task and subtask.
  useEffect(() => {
    const link = readOperationsLink(window.location.search);
    const linkedSection = (isOutOfStockSop && link?.section === "oos_workspace") || (isMarketplaceSop && link?.section === "marketplace_workspace")
      ? link.section : "overview";
    setTab(sectionAccessRef.current.canViewSection(linkedSection) ? linkedSection : "overview");
    setExpandedSub(new Set()); setWorkPanelClosed(false);
  }, [taskName, subtaskName, isOutOfStockSop, isMarketplaceSop]);

  useEffect(() => {
    if (sourceChecklistAnalytics?.days?.length) {
      setWeekChecks(sourceChecklistAnalytics.days.reduce<Record<string, boolean>>((acc, day) => {
        acc[day.key] = Boolean(day.checked);
        return acc;
      }, {}));
      return;
    }

    const today = new Date().toLocaleDateString("en-US", { weekday: "short" }).toLowerCase();
    const fallback = SOP_WEEKDAY_CHECKLIST.reduce<Record<string, boolean>>((acc, day) => {
      acc[day.key] = Boolean(row.status?.done && today === day.key);
      return acc;
    }, {});
    try {
      const saved = localStorage.getItem(checklistStorageKey);
      setWeekChecks(saved ? { ...fallback, ...JSON.parse(saved) } : fallback);
    } catch {
      setWeekChecks(fallback);
    }
  }, [checklistStorageKey, row.status?.done, sourceChecklistAnalytics]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(moodStorageKey) || "{}");
      const valid = Object.fromEntries(
        Object.entries(saved).filter((entry): entry is [string, SopDayMood] => ["angry", "sad", "happy"].includes(String(entry[1])))
      );
      setDayMoods(valid);
    } catch {
      setDayMoods({});
    }
  }, [moodStorageKey]);

  const selectDayMood = (dayKey: string, mood: SopDayMood) => {
    if (!canUseLocalActivityNow()) return;
    setDayMoods(previous => {
      const next = { ...previous, [dayKey]: mood };
      try { localStorage.setItem(moodStorageKey, JSON.stringify(next)); } catch { }
      return next;
    });
  };

  /* Only seeds from the sheet when the popup switches to a DIFFERENT task —
     the server-stored choice is applied a moment later by the loader above and
     must not be clobbered by `row.often` changing underneath it. */
  useEffect(() => { setChecklistFrequency(row.often || "Daily"); }, [rowKey]);

  useEffect(() => {
    try { setChecklistDate(localStorage.getItem(checklistDateStorageKey) || ""); }
    catch { setChecklistDate(""); }
  }, [checklistDateStorageKey]);

  const updateChecklistDate = (value: string) => {
    if (!canUseLocalActivityNow()) return;
    setChecklistDate(value);
    try { localStorage.setItem(checklistDateStorageKey, value); } catch { }
  };

  useEffect(() => {
    const next: Record<string, { checks: Record<string, boolean>; date: string; frequency: string }> = {};
    checklistRows.slice(1).forEach(item => {
      const checksKey = `sop.weekChecklist.${item.key}.${weekStorageKey}`;
      const dateKey = `sop.weekChecklistDate.${item.key}.${weekStorageKey}`;
      /* Frequency is no longer read from localStorage — the server holds it
         and the activity loader applies it. Reading a browser-local copy here
         would race that and could put the old value back. */
      const fallback = SOP_WEEKDAY_CHECKLIST.reduce<Record<string, boolean>>((acc, day) => {
        acc[day.key] = false;
        return acc;
      }, {});
      try {
        const savedChecks = localStorage.getItem(checksKey);
        const savedDate = localStorage.getItem(dateKey) || "";
                const savedFrequency = item.often || "Daily";
        next[item.key] = { checks: savedChecks ? { ...fallback, ...JSON.parse(savedChecks) } : fallback, date: savedDate, frequency: savedFrequency };
      } catch {
        next[item.key] = { checks: fallback, date: "", frequency: item.often || "Daily" };
      }
    });
    setSubtaskChecklistState(previous => Object.fromEntries(Object.entries(next).map(([key, value]) => [key, {
      ...value, frequency: taskInformation[key]?.frequency ?? previous[key]?.frequency ?? value.frequency,
    }])));
  }, [checklistRows, weekStorageKey]);

  const updateSubtaskChecklistDate = (itemKey: string, value: string) => {
    if (!canUseLocalActivityNow()) return;
    setSubtaskChecklistState(prev => ({
      ...prev,
      [itemKey]: { ...(prev[itemKey] || { checks: {}, frequency: "Daily", date: "" }), date: value },
    }));
    try { localStorage.setItem(`sop.weekChecklistDate.${itemKey}.${weekStorageKey}`, value); } catch { }
  };

  const updateSubtaskChecklistFrequency = (itemKey: string, value: string) => {
    if (!(canWriteNow("checklist"))) return;
    setSubtaskChecklistState(prev => ({
      ...prev,
      [itemKey]: { ...(prev[itemKey] || { checks: {}, date: "", frequency: value }), frequency: value },
    }));
    void api.saveSopActivityOwner({ sop_task_key: rowKey, row_key: itemKey, frequency: value }).catch(() => {});
  };

  const applyChecklistFrequencyToAll = (value: string) => {
    if (!(canWriteNow("checklist"))) return;
    setChecklistFrequency(value);
    // Server-held, so the choice survives a refresh and every teammate sees it.
    void api.saveSopActivityOwner({ sop_task_key: rowKey, row_key: "__parent__", frequency: value }).catch(() => {});
    setSubtaskChecklistState(prev => {
      if (!canWriteNow("checklist")) return prev;
      const next = { ...prev };
      checklistRows.slice(1).forEach(item => {
        next[item.key] = { ...(next[item.key] || { checks: {}, date: "", frequency: value }), frequency: value };
        void api.saveSopActivityOwner({ sop_task_key: rowKey, row_key: item.key, frequency: value }).catch(() => {});
      });
      return next;
    });
  };

  const toggleSubtaskChecklistDay = (itemKey: string, dayKey: string, dayDate: string) => {
    if (!canUseLocalActivityNow()) return;
    const current = subtaskChecklistState[itemKey] || { checks: {}, date: "", frequency: "Daily" };
    const nextChecked = !current.checks[dayKey];
    const nextChecks = { ...current.checks, [dayKey]: nextChecked };
    const nextDate = nextChecked ? dayDate : current.date;
    if (nextChecked && dayDate) updateSubtaskChecklistDate(itemKey, dayDate);
    setSubtaskChecklistState(prev => ({
      ...prev,
      [itemKey]: { ...(prev[itemKey] || current), checks: nextChecks, date: nextDate },
    }));
    try { localStorage.setItem(`sop.weekChecklist.${itemKey}.${weekStorageKey}`, JSON.stringify(nextChecks)); } catch { }
  };

  const openCsTickets = async (day: string) => {
    if (!(featureRef.current("detail_tickets") && sectionAccessRef.current.canViewSection("checklist"))) return;
    if (!day) return;
    setCsTicketDrill({ day, loading: true, count: 0, tickets: [] });
    try {
      const res = await api.getCsDashboardTickets(day);
      if (!featureRef.current("detail_tickets") || currentInfoKey.current !== rowKey || !sectionAccessRef.current.canViewSection("checklist")) return;
      setCsTicketDrill({ day, loading: false, count: res.count, tickets: res.tickets });
    } catch {
      if (!featureRef.current("detail_tickets") || currentInfoKey.current !== rowKey || !sectionAccessRef.current.canViewSection("checklist")) return;
      setCsTicketDrill({ day, loading: false, count: 0, tickets: [] });
    }
  };

  const toggleWeekCheck = (dayKey: string, dayDate: string) => {
    if (!canUseLocalActivityNow()) return;
    setWeekChecks(prev => {
      const nextChecked = !prev[dayKey];
      const next = { ...prev, [dayKey]: nextChecked };
      if (nextChecked && dayDate) updateChecklistDate(dayDate);
      try { localStorage.setItem(checklistStorageKey, JSON.stringify(next)); } catch { }
      return next;
    });
  };

  const checklistAnalytics = useMemo(() => {
    if (metricAnalytics?.days?.length) {
      const maxValue = Math.max(1, ...metricAnalytics.days.map(day => day.value || 0));
      const dayTotals = metricAnalytics.days.map(day => ({
        key: day.key,
        label: day.label,
        dateLabel: day.dateLabel,
        completed: day.value || 0,
        pending: 0,
        percent: Math.round(((day.value || 0) / maxValue) * 100),
        people: day.people || [],
      }));
      const completedTicks = metricAnalytics.total ?? dayTotals.reduce((sum, day) => sum + day.completed, 0);
      const bestDay = dayTotals.reduce((best, day) => day.completed > best.completed ? day : best, dayTotals[0]);
      const average = dayTotals.length ? Math.round(completedTicks / dayTotals.length) : 0;
      return {
        mode: "metric" as const,
        dayTotals,
        completedTicks,
        possibleTicks: dayTotals.length,
        completionPercent: 100,
        pendingTicks: average,
        todayCompleted: completedTicks,
        todayPending: average,
        bestDay,
        maxValue,
      };
    }

    const totalRows = Math.max(1, checklistRows.length);
    const dayTotals = checklistDays.map(day => {
      const completed = checklistRows.reduce((count, item, index) => {
        if (index === 0) return count + (weekChecks[day.key] ? 1 : 0);
        return count + (subtaskChecklistState[item.key]?.checks?.[day.key] ? 1 : 0);
      }, 0);
      const percent = Math.round((completed / totalRows) * 100);
      return { ...day, completed, pending: totalRows - completed, percent, people: [] as { name: string; count: number }[] };
    });
    const completedTicks = dayTotals.reduce((sum, day) => sum + day.completed, 0);
    const possibleTicks = totalRows * checklistDays.length;
    const completionPercent = possibleTicks ? Math.round((completedTicks / possibleTicks) * 100) : 0;
    const bestDay = dayTotals.reduce((best, day) => day.completed > best.completed ? day : best, dayTotals[0]);
    const todayValue = new Date();
    const todayDateValue = `${todayValue.getFullYear()}-${String(todayValue.getMonth() + 1).padStart(2, "0")}-${String(todayValue.getDate()).padStart(2, "0")}`;
    const todayTotal = dayTotals.find(day => day.dateValue === todayDateValue) || dayTotals.find(day => day.key === SOP_WEEKDAY_CHECKLIST[todayValue.getDay() === 0 ? 6 : todayValue.getDay() - 1]?.key) || dayTotals[0];
    const todayCompleted = todayTotal?.completed || 0;
    const todayPending = Math.max(0, totalRows - todayCompleted);
    return {
      mode: "checklist" as const,
      dayTotals,
      completedTicks,
      possibleTicks,
      completionPercent,
      pendingTicks: todayPending,
      todayCompleted,
      todayPending,
      bestDay,
      maxValue: totalRows,
    };
  }, [checklistDays, checklistRows, metricAnalytics, subtaskChecklistState, weekChecks]);

  useEffect(() => {
    // Esc goes back to the parent task if we're drilled into a subtask, else closes.
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") (onBack ?? onClose)(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onClose, onBack]);


  const renderProcedureStepsContent = (value: string) => {
    const rawLines = String(value || "").split(/\r?\n/).filter(line => line.trim());
    const plainLines: string[] = [];
    const inlineLinks: { kind: SopAssetLinkKind; title: string; url: string }[] = [];

    rawLines.forEach((line) => {
      const match = line.match(/^\s*(Image link|Video link|Reference link):\s*(https?:\/\/\S+)\s*$/i);
      if (!match) {
        plainLines.push(line);
        return;
      }
      const label = match[1].toLowerCase();
      const kind: SopAssetLinkKind = label.startsWith("image") ? "image" : label.startsWith("video") ? "video" : "reference";
      inlineLinks.push({ kind, title: kind === "image" ? "Image link" : kind === "video" ? "Video link" : "Reference link", url: match[2] });
    });

    const procedureLinks = Array.isArray((sopContent as any).procedure_links) ? (sopContent as any).procedure_links as { kind: SopAssetLinkKind; title: string; url: string }[] : [];
    const typedInlineLinks = inlineLinks.map((link) => ({ ...link, source: "inline" as const }));
    const typedProcedureLinks = procedureLinks.map((link) => ({ ...link, source: "structured" as const }));
    const seen = new Set<string>();
    const previewLinks = [...typedInlineLinks, ...typedProcedureLinks].filter(item => {
      const key = `${item.kind}:${String(item.url || "").trim()}`;
      if (!item.url || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    if (plainLines.length === 0 && previewLinks.length === 0) {
      return <div className="text-xs text-dark-text3">No procedure steps documented yet.</div>;
    }

    return (
      <div className="min-h-[74px] rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text">
        <div className="space-y-2">
          {plainLines.map((line, index) => (
            <div key={`${line}-${index}`} className="whitespace-pre-wrap leading-relaxed">{line}</div>
          ))}
          {previewLinks.map((item, index) => {
            const info = assetPreviewInfoFromUrl(item.url, item.title, item.title);
            const isImage = item.kind === "image" || info.kind === "image";
            const isVideo = item.kind === "video" || info.kind === "video";

            if (isImage || isVideo) {
              return (
                <div
                  key={`${item.kind}-${item.url}-${index}`}
                  role="button"
                  aria-disabled={!canUseFeature("detail_image")}
                  tabIndex={canUseFeature("detail_image") ? 0 : -1}
                  onClick={() => featureRef.current("detail_image") && setLightboxAsset({ url: item.url, filename: item.title, isVideo })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") featureRef.current("detail_image") && setLightboxAsset({ url: item.url, filename: item.title, isVideo });
                  }}
                  className="group flex w-full cursor-pointer items-center gap-3 rounded-xl border border-dark-border bg-dark-bg2 p-2 text-left transition-colors hover:border-indigo-400/60"
                >
                  <span className="relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-dark-border bg-dark-bg3">
                    <SopAssetPreviewSurface url={item.url} name={item.title} isVideo={isVideo} />
                    {isVideo ? <span className="absolute bottom-1 right-1 rounded bg-slate-950/75 px-1 text-[8px] font-black text-white">PLAY</span> : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-black text-dark-text">{item.title}</span>
                    <span className="mt-1 block truncate text-[11px] font-semibold text-indigo-300">{item.url}</span>
                  </span>
                  <Maximize2 size={14} className="shrink-0 text-dark-text3 transition-colors group-hover:text-indigo-300" />
                  <button
                    type="button"
                    disabled={!canEditSection("sop")}
                    onClick={(event) => {
                      event.stopPropagation();
                      void removeProcedureLink(item, item.source);
                    }}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-red-200 bg-red-50 text-red-600 transition-colors hover:bg-red-100 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                    title="Delete from procedure"
                    aria-label="Delete from procedure"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              );
            }

            return (
              <div
                key={`${item.kind}-${item.url}-${index}`}
                className="flex items-center gap-3 rounded-xl border border-dark-border bg-dark-bg2 p-2 transition-colors hover:border-indigo-400/60"
              >
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-w-0 flex-1 items-center gap-3"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-dark-border bg-dark-bg3 text-indigo-300">
                    <Link2 size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-black text-dark-text">{item.title || "Reference link"}</span>
                    <span className="mt-0.5 block truncate text-[11px] font-semibold text-indigo-300">{item.url}</span>
                  </span>
                  <Maximize2 size={14} className="shrink-0 text-dark-text3" />
                </a>
                <button
                  type="button"
                  disabled={!canEditSection("sop")}
                  onClick={() => void removeProcedureLink(item, item.source)}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-red-200 bg-red-50 text-red-600 transition-colors hover:bg-red-100 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                  title="Delete from procedure"
                  aria-label="Delete from procedure"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderSopSection = (editable = true) => {
    const fields = [
      { key: "purpose" as const, label: "Purpose & Scope", placeholder: "What does this SOP achieve?" },
      { key: "trigger" as const, label: "Execution Trigger", placeholder: "When and why should this task be run?" },
      { key: "procedure" as const, label: "Procedure Steps", placeholder: "List the detailed, step-by-step instructions..." },
      { key: "escalation" as const, label: "Escalation Guidelines", placeholder: "Who to contact and escalation path?" }
    ];
    const escalationStatus = escalationStatusInfo();
    const EscalationIcon = escalationStatus.icon;
    const currentStatusKey = statusOf(row);
    const currentStatusMeta = STATUS_META[currentStatusKey];

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between border-b border-dark-border pb-3">
          <div>
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-indigo-300">
              <Sparkles size={12} className="text-indigo-400" /> Standard Operating Instructions
            </div>
            <div className="mt-1 text-xs text-dark-text3">Document the official process guidelines and specifications.</div>
          </div>
          <button
            type="button"
            disabled={!editable}
            onClick={saveSopContent}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 transition-colors shadow-sm"
          >
            Save Instructions
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {fields.map(f => {
            const isProcedure = f.key === "procedure";
            const isTrigger = f.key === "trigger";
            const isEscalation = f.key === "escalation";
            const fieldValue = isEscalation && isGeneratedEscalation(sopContent.escalation) ? buildCurrentEscalation() : sopContent[f.key];
            const detectedKind = procedureLinkUrl.trim() ? autoDetectAssetLinkKind(procedureLinkUrl) : null;
            return (
              <div key={f.key} className="relative flex flex-col gap-2 rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-dark-text2">{f.label}</label>
                  {isProcedure && editable && (
                    <button
                      type="button"
                      onClick={() => {
                        setProcedureLinkOpen(prev => !prev);
                        setProcedureLinkError(null);
                      }}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-400/50 bg-indigo-500/10 text-indigo-300 transition-colors hover:bg-indigo-500/20 hover:text-white"
                      title="Add image, video, or reference link"
                    >
                      <Plus size={14} />
                    </button>
                  )}
                </div>
                {isProcedure && procedureLinkOpen && (
                  <div className="absolute right-4 top-12 z-30 w-[min(340px,calc(100vw-4rem))] rounded-xl border border-dark-border bg-dark-bg p-3 shadow-2xl">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[10px] font-black uppercase tracking-[0.14em] text-indigo-300">Add Procedure Link</div>
                        <div className="text-[10px] text-dark-text3">Auto-saves as image, video, or reference.</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setProcedureLinkOpen(false); setProcedureLinkError(null); }}
                        className="rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dark-text3" />
                        <input
                          value={procedureLinkUrl}
                          onChange={(event) => { setProcedureLinkUrl(event.target.value); setProcedureLinkError(null); }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              void handleAddProcedureLink();
                            }
                            if (event.key === "Escape") {
                              setProcedureLinkOpen(false);
                              setProcedureLinkError(null);
                            }
                          }}
                          placeholder="Paste any URL..."
                          className="h-10 w-full rounded-lg border border-dark-border bg-dark-bg2 pl-9 pr-3 text-xs font-medium text-dark-text outline-none focus:border-indigo-500/70"
                          autoFocus
                        />
                      </div>
                      <button
                        type="button"
                        disabled={procedureLinkSaving || !procedureLinkUrl.trim()}
                        onClick={() => void handleAddProcedureLink()}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-indigo-600 text-white transition-colors hover:bg-indigo-500 disabled:opacity-40"
                        title="Add link"
                      >
                        <Plus size={16} />
                      </button>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-dark-text3">
                      <span>Detected: <span className="font-bold text-dark-text2">{detectedKind ? detectedKind : "waiting for URL"}</span></span>
                      <span>Assign Assets</span>
                    </div>
                    {procedureLinkError && <div className="mt-2 rounded-lg bg-red-500/10 px-2 py-1.5 text-[10px] font-semibold text-red-300">{procedureLinkError}</div>}
                  </div>
                )}
                {isTrigger && (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-xs">
                    <span className="font-bold text-dark-text3">Current status</span>
                    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-black uppercase tracking-wide ${currentStatusMeta.cls}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${currentStatusMeta.dot}`} />
                      {currentStatusMeta.label}
                    </span>
                  </div>
                )}
                {isEscalation && (
                  <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${escalationStatus.className}`}>
                    <EscalationIcon size={15} className="mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <div className="font-black uppercase tracking-wide">{escalationStatus.label}</div>
                      <div className="mt-0.5 font-medium leading-snug">{escalationStatus.message}</div>
                    </div>
                  </div>
                )}

                {isProcedure ? (
                  renderProcedureStepsContent(sopContent.procedure)
                ) : (
                  <textarea
                    value={fieldValue}
                    onChange={e => editable && setSopContent(prev => ({ ...prev, [f.key]: e.target.value }))}
                    placeholder={f.placeholder}
                    rows={3}
                    className="w-full rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text outline-none focus:border-indigo-500/50 custom-scrollbar resize-none"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderHistorySectionContent = () => {
    if (loadingHistory) {
      return null;
    }

    if (realHistory.length === 0) {
      return (
        <div className="space-y-4">
          <div>
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-indigo-300">
              <Clock size={12} className="text-indigo-400" /> Historical Runs Log
            </div>
            <div className="mt-1 text-xs text-dark-text3">Past executions and completion records for this SOP.</div>
          </div>
          <div className="rounded-xl border border-dashed border-dark-border bg-dark-bg2/60 px-4 py-8 text-center text-xs text-dark-text3">
            No execution runs found in the database for this SOP task.
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div>
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-indigo-300">
            <Clock size={12} className="text-indigo-400" /> Historical Runs Log
          </div>
          <div className="mt-1 text-xs text-dark-text3">Past executions and completion records for this SOP.</div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
          <ColorableTable id="SopPage-1"><table className="w-full text-left text-xs">
            <thead className="bg-dark-bg2 text-[10px] font-semibold uppercase text-dark-text3 border-b border-dark-border">
              <tr>
                <th className="px-2 py-2.5">Run ID</th>
                <th className="px-2 py-2.5">Date</th>
                <th className="px-2 py-2.5">Completed By</th>
                <th className="px-2 py-2.5">Review Status</th>
                <th className="px-2 py-2.5">Notes</th>
                <th className="px-2 py-2.5">Reviewer</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-dark-border/50">
              {realHistory.map(h => (
                <tr key={h.id} className="hover:bg-dark-bg3/50 transition-colors h-10">
                  <td className="px-2 py-2 font-mono font-bold text-indigo-400">{h.id}</td>
                  <td className="px-2 py-2 text-dark-text2">{h.date}</td>
                  <td className="px-2 py-2 text-dark-text font-semibold">{h.runner}</td>
                  <td className="px-2 py-2">
                    <span className={`inline-flex items-center rounded px-2 py-0.5 text-[9px] font-bold ${h.status === "PASSED"
                        ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/25"
                        : h.status === "RUNNING"
                          ? "bg-indigo-500/10 text-indigo-400 border border-indigo-500/25"
                          : "bg-amber-500/10 text-amber-400 border border-amber-500/25"
                      }`}>
                      {h.status}
                    </span>
                  </td>
                  <td className="px-2 py-2 text-dark-text3 max-w-[200px] truncate" title={h.notes}>{h.notes}</td>
                  <td className="px-2 py-2 text-dark-text2">{h.reviewer}</td>
                </tr>
              ))}
            </tbody>
          </table></ColorableTable>
        </div>
      </div>
    );
  };

  const renderHistorySection = () => (
    <PageLoadingBoundary loading={loadingHistory} compact skeleton={<PageSkeleton name="Execution history" variant="detail" className="!min-h-0 !h-auto"><div className="space-y-4"><SkBlock width={160} height={14} /><SkTable rows={6} rowHeight={44} columns={["Run ID", "Date", "Completed By", "Review Status", "Notes", "Reviewer"].map(label => ({ key: label, label, kind: "text" as const, width: "16.66%" }))} /></div></PageSkeleton>}>
      {renderHistorySectionContent()}
    </PageLoadingBoundary>
  );

  const renderResourcesSection = (editable = true) => {
    return renderAssetsSection(!editable, !editable || !canManageAssignedAssets, !editable);
  };

  const renderAssetGrid = (list: SopAsset[], onRemove: (id: string) => void, readOnly = false) => (
    list.length === 0 ? (
      <div className="rounded-md border border-dashed border-dark-border bg-dark-bg2/60 px-4 py-5 text-center text-[12px] text-dark-text3">No assets yet.</div>
    ) : (
      <div className="flex flex-wrap gap-2.5">
        {list.map(asset => {
          const info = assetPreviewInfoFromUrl(asset.url, asset.name, asset.type);
          const isVideo = info.kind === "video" || asset.type === "video";
          const thumb = info.thumbUrls[0] || "";
          return (
            <div key={asset.id} className="group relative h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-dark-border bg-dark-bg3 shadow-sm transition-transform hover:scale-105">
              <SopAssetPreviewSurface url={asset.url} name={asset.name} isVideo={isVideo} />
              {isVideo ? <span className="absolute bottom-1 right-1 rounded bg-slate-950/75 px-1.5 py-0.5 text-[8px] font-black text-white">PLAY</span> : null}
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/55 opacity-0 transition-opacity group-hover:opacity-100">
                <button disabled={!canUseFeature("detail_image")}
                  type="button"
                  onClick={() => featureRef.current("detail_image") && setLightboxAsset({ url: asset.url, filename: asset.name, isVideo })}
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-white/20 text-white hover:bg-white/35 transition-colors"
                  title="Preview"
                >
                  <Maximize2 size={13} />
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => onRemove(asset.id)}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-rose-600/85 text-white hover:bg-rose-600 transition-colors"
                    title={`Remove ${asset.name}`}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    )
  );

  const linkPathname = (url: string) => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return url.split("?")[0].split("#")[0].toLowerCase();
    }
  };

  const isDriveFileLink = (url: string) => Boolean(googleDriveFileId(url));
  const isImageLink = (url: string) => /\.(png|jpe?g|webp|gif|svg)$/i.test(linkPathname(url)) || isDriveFileLink(url);
  const isDirectVideoLink = (url: string) => /\.(mp4|mov|webm|ogg)$/i.test(linkPathname(url));
  const isVideoLink = (url: string) => {
    const value = url.toLowerCase();
    return isDirectVideoLink(url) ||
      value.includes("youtube.com") ||
      value.includes("youtu.be") ||
      value.includes("vimeo.com") ||
      value.includes("loom.com");
  };

  const youtubeThumbnail = (url: string) => {
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/^www\./, "");
      const id = host === "youtu.be" ? parsed.pathname.split("/").filter(Boolean)[0] : parsed.searchParams.get("v");
      return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : null;
    } catch {
      return null;
    }
  };

  const loomThumbnailUrl = (url: string) => {
    const match = url.match(/loom\.com\/(?:share|embed)\/([a-zA-Z0-9_-]+)/i);
    return match?.[1] ? `https://cdn.loom.com/sessions/thumbnails/${match[1]}-with-play.gif` : null;
  };

  const handleRemoveCategoryLink = async (category: "assigned" | "employee", url: string) => {
    if (!(canWriteNow("resources") && (category !== "assigned" || canManageAssignedAssets))) return;
    if (Object.values(referenceSaveBusy.current).some(Boolean)) return;
    if (!Number((row as any)?.id)) {
      if (!canWriteInfoNow()) return;
      referenceSaveBusy.current[category] = true;
      setReferenceLinkSaving(prev => ({ ...prev, [category]: true }));
      try {
        const nextReferences = referenceLinks.filter(link => link.url !== url);
        await persistSopAssetColumns(ttImages, ttVideos, nextReferences);
        if (!canWriteNow("resources")) return;
        setReferenceLinks(nextReferences);
        setAssignedLinks(prev => prev.filter(link => link.url !== url));
        setEmployeeLinks(prev => prev.filter(link => link.url !== url));
        setAssetError(null);
      } catch { setAssetError("Could not remove this reference link. Please retry."); }
      finally { referenceSaveBusy.current[category] = false; setReferenceLinkSaving(prev => ({ ...prev, [category]: false })); }
      return;
    }
    if (category === "assigned") {
      setAssignedLinks(prev => prev.filter(l => l.url !== url));
    } else {
      setEmployeeLinks(prev => prev.filter(l => l.url !== url));
    }

    const woId = Number((row as any)?.id);
    if (woId) {
      api.workOrders.getAttachments(woId).then(attachments => {
        if (!canWriteNow("resources")) return;
        if (attachments && Array.isArray(attachments)) {
          const matched = attachments.find((att: any) => att.file_path === url);
          if (matched) return api.workOrders.deleteAttachment(woId, matched.id);
        }
      }).then(() => emitWorkOrderUpdated(woId)).catch(err => {
        console.error("Failed to delete attachment from work order:", err);
      });
    }
  };
  const setAssetLinkInput = (category: SopAssetCategory, kind: SopAssetLinkKind, value: string) => {
    setAssetLinkInputs(prev => ({
      ...prev,
      [category]: { ...prev[category], [kind]: value },
    }));
  };

  const clearAssetLinkInput = (category: SopAssetCategory, kind: SopAssetLinkKind) => {
    setAssetLinkInput(category, kind, "");
  };

  const addCategorizedAssetLink = async (category: SopAssetCategory, kind: SopAssetLinkKind, url: string, customTitle?: string, nextSopContent = sopContent, sourceSection = "resources") => {
    if (!(canWriteNow(sourceSection) && (sourceSection === "sop" || category !== "assigned" || canManageAssignedAssets))) return;
    const cleanUrl = url.trim();
    if (!cleanUrl) return;

    const title = customTitle || (kind === "image" ? "Image link" : kind === "video" ? "Video link" : "Reference link");
    const woId = Number((row as any)?.id);

    if (kind === "reference") {
      if (!isReferenceUrl(cleanUrl)) throw new Error("Reference links require an http or https URL");
      if (!canWriteInfoNow()) throw new Error("Reference link saving is not permitted");
      const nextReferenceLinks = uniqueReferenceLinkItems([...referenceLinks.filter(link => link.url !== cleanUrl), { title, url: cleanUrl, category }]);
      if (woId) await api.workOrders.addAttachmentUrl(woId, cleanUrl, title, category);
      if (!canWriteNow(sourceSection)) return;
      await persistSopAssetColumns(ttImages, ttVideos, nextReferenceLinks, nextSopContent);
      if (!canWriteNow(sourceSection)) return;
      if (category === "assigned") {
        setAssignedLinks(prev => [...prev.filter(link => link.url !== cleanUrl), { title, url: cleanUrl }]);
      } else {
        setEmployeeLinks(prev => [...prev.filter(link => link.url !== cleanUrl), { title, url: cleanUrl }]);
      }
      setReferenceLinks(nextReferenceLinks);
      return;
    }

    const type = kind === "video" ? "video" as const : "image" as const;
    let id = `url-${kind}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let addedAt = new Date().toISOString();
    let size = 0;
    if (woId) {
      const saved = await api.workOrders.addAttachmentUrl(woId, cleanUrl, title, category);
      if (!canWriteNow(sourceSection)) return;
      id = `${kind === "video" ? "wo-att-vid" : "wo-att-img"}-${saved.id}`;
      addedAt = (saved as any).uploaded_at || addedAt;
      size = (saved as any).file_size || 0;
    }
    const nextAsset: SopAsset = { id, name: title, type, url: cleanUrl, size, addedAt };
    if (category === "assigned") {
      setAssignedAssets(prev => [...prev.filter(asset => asset.url !== cleanUrl), nextAsset]);
    } else {
      setEmployeeAssets(prev => [...prev.filter(asset => asset.url !== cleanUrl), nextAsset]);
    }
    const nextImages = type === "image" ? uniqueUrls([...ttImages, cleanUrl]) : ttImages;
    const nextVideos = type === "video" ? uniqueUrls([...ttVideos, cleanUrl]) : ttVideos;
    if (type === "image") setTtImages(nextImages);
    if (type === "video") setTtVideos(nextVideos);
    await persistSopAssetColumns(nextImages, nextVideos, referenceLinks, nextSopContent);
  };

  const autoDetectAssetLinkKind = (url: string): SopAssetLinkKind => {
    const info = assetPreviewInfoFromUrl(url, "", "");
    if (info.kind === "video") return "video";
    if (info.kind === "image") return "image";
    return "reference";
  };

  const handleAddAssetLink = async (category: SopAssetCategory, kind: SopAssetLinkKind) => {
    if (!(canWriteNow("resources") && (category !== "assigned" || canManageAssignedAssets))) return;
    if (kind === "reference" && Object.values(referenceSaveBusy.current).some(Boolean)) return;
    const url = assetLinkInputs[category][kind].trim();
    if (!url) return;
    if (kind === "reference" && !isReferenceUrl(url)) { setAssetError("Enter a valid http or https reference URL."); return; }

    if (kind === "reference") { referenceSaveBusy.current[category] = true; setReferenceLinkSaving(prev => ({ ...prev, [category]: true })); }
    try {
      const title = kind === "reference" ? (category === "assigned" ? newAssignedLinkTitle : newEmployeeLinkTitle).trim() : undefined;
      await addCategorizedAssetLink(category, kind, url, title);
      if (!canWriteNow("resources")) return;
      clearAssetLinkInput(category, kind);
      if (kind === "reference") { if (category === "assigned") setNewAssignedLinkTitle(""); else setNewEmployeeLinkTitle(""); }
      setAssetError(null);
      const woId = Number((row as any)?.id);
      if (woId) emitWorkOrderUpdated(woId);
    } catch (err) {
      console.error("Failed to add attachment link to work order:", err);
      setAssetError("Could not add this link. Please check the URL and try again.");
    } finally {
      if (kind === "reference") { referenceSaveBusy.current[category] = false; setReferenceLinkSaving(prev => ({ ...prev, [category]: false })); }
    }
  };

  const handleAddProcedureLink = async () => {
    if (!canWriteNow("sop")) return;
    const url = procedureLinkUrl.trim();
    if (!url) {
      setProcedureLinkError("Paste a URL first.");
      return;
    }
    setProcedureLinkSaving(true);
    setProcedureLinkError(null);
    try {
      const kind = autoDetectAssetLinkKind(url);
      const title = kind === "image" ? "Image link" : kind === "video" ? "Video link" : "Reference link";
      const currentProcedureLinks = Array.isArray((sopContent as any).procedure_links) ? (sopContent as any).procedure_links as { kind: SopAssetLinkKind; title: string; url: string }[] : [];
      const nextProcedureLinks = [...currentProcedureLinks.filter(link => link.url !== url), { kind, title, url }];
      const nextSopContent = { ...sopContent, procedure_links: nextProcedureLinks };
      setSopContent(nextSopContent);
      await addCategorizedAssetLink("assigned", kind, url, title, nextSopContent, "sop");
      if (!canWriteNow("sop")) return;
      setProcedureLinkUrl("");
      setProcedureLinkOpen(false);
      setAssetError(null);
      const woId = Number((row as any)?.id);
      if (woId) emitWorkOrderUpdated(woId);
    } catch (err) {
      console.error("Failed to add procedure link:", err);
      setProcedureLinkError("Could not add this link. Please check the URL and try again.");
    } finally {
      setProcedureLinkSaving(false);
    }
  };

  const renderCategoryLinks = (category: "assigned" | "employee", readOnly = false) => {
    const categorized = category === "assigned" ? assignedLinks : employeeLinks;
    const list = Number((row as any)?.id) ? categorized : uniqueReferenceLinkItems([
      ...categorized, ...referenceLinks.filter(link => (link.category || "assigned") === category),
    ]);
    if (list.length === 0) return null;
    return (
      <div className="space-y-2">
        {list.map((link, idx) => {
          const info = assetPreviewInfoFromUrl(link.url, link.title, link.title);
          const isImage = info.kind === "image";
          const isVideo = info.kind === "video";
          const thumb = info.thumbUrls[0] || "";
          return (
            <div key={idx} className="flex items-center justify-between rounded-lg border border-dark-border bg-dark-bg2 px-3 py-2 transition-all group">
              <a href={!(isImage || isVideo) || canUseFeature("detail_image") ? link.url : undefined} target="_blank" rel="noreferrer" className="flex items-center gap-2 min-w-0"
                aria-disabled={(isImage || isVideo) && !canUseFeature("detail_image")}
                tabIndex={(isImage || isVideo) && !canUseFeature("detail_image") ? -1 : undefined}
                onClick={event => { if ((isImage || isVideo) && !featureRef.current("detail_image")) event.preventDefault(); }}
                onAuxClick={event => { if ((isImage || isVideo) && !featureRef.current("detail_image")) event.preventDefault(); }}>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-dark-border bg-dark-bg3 text-indigo-300">
                  {isVideo ? <Video size={14} /> : isImage ? <ImageIcon size={14} /> : <Paperclip size={14} />}
                </span>
                {(isImage || isVideo) && (
                  <span
                    role="button"
                    aria-disabled={!canUseFeature("detail_image")}
                    tabIndex={canUseFeature("detail_image") ? 0 : -1}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      featureRef.current("detail_image") && setLightboxAsset({ url: link.url, filename: link.title, isVideo });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        event.stopPropagation();
                        featureRef.current("detail_image") && setLightboxAsset({ url: link.url, filename: link.title, isVideo });
                      }
                    }}
                    className="group/preview relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-dark-border bg-dark-bg3"
                    title="Preview"
                  >
                    <SopAssetPreviewSurface url={link.url} name={link.title} isVideo={isVideo} />
                    {isVideo ? <span className="absolute bottom-1 right-1 rounded bg-slate-950/75 px-1 text-[8px] font-black text-white">PLAY</span> : null}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover/preview:opacity-100">
                      <Maximize2 size={14} className="text-white" />
                    </span>
                  </span>
                )}
                <div className="min-w-0">
                  <div className="text-xs font-bold text-dark-text truncate max-w-[200px]" title={link.title}>{link.title}</div>
                  <div className="text-[10px] text-dark-text3 mt-0.5 truncate max-w-[200px]" title={link.url}>{link.url}</div>
                </div>
              </a>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => handleRemoveCategoryLink(category, link.url)}
                  disabled={Object.values(referenceLinkSaving).some(Boolean)}
                  className="rounded p-1 text-red-400 hover:bg-red-500/10 transition-colors"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderAttachmentLinkInput = (category: SopAssetCategory, kind: SopAssetLinkKind, placeholder: string) => {
    const value = assetLinkInputs[category][kind];
    if (kind === "reference") return <NamedReferenceLinkInput
      name={category === "assigned" ? newAssignedLinkTitle : newEmployeeLinkTitle} url={value} disabled={Object.values(referenceLinkSaving).some(Boolean)}
      onNameChange={category === "assigned" ? setNewAssignedLinkTitle : setNewEmployeeLinkTitle}
      onUrlChange={url => setAssetLinkInput(category, kind, url)} onAdd={() => { void handleAddAssetLink(category, kind); }} />;
    const iconClass = "pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dark-text3";
    const icon = kind === "image" ? <ImageIcon className={iconClass} /> : kind === "video" ? <Video className={iconClass} /> : <Link2 className={iconClass} />;
    return (
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          {icon}
          <input
            value={value}
            onChange={(event) => setAssetLinkInput(category, kind, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleAddAssetLink(category, kind);
              }
            }}
            placeholder={placeholder}
            className={ASSET_FIELD}
          />
        </div>
        <button
          type="button"
          onClick={() => handleAddAssetLink(category, kind)}
          disabled={!value.trim()}
          className="h-9 shrink-0 cursor-pointer rounded-md border border-indigo-200 bg-indigo-50 px-4 text-[12px] font-bold text-indigo-700 transition-colors duration-150 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
        >
          Add
        </button>
      </div>
    );
  };

  const renderAttachmentUploadRow = (category: SopAssetCategory, kind: "image" | "video", list: SopAsset[], readOnly: boolean) => (
    <div className="flex flex-wrap items-start gap-3">
      {!readOnly && (
        <label className="grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-md border border-dashed border-indigo-300 bg-dark-bg text-indigo-600 transition-colors duration-150 hover:border-indigo-400 hover:bg-indigo-50 dark:border-indigo-400/60 dark:text-indigo-300 dark:hover:bg-indigo-500/10">
          <Plus size={16} />
          <input
            type="file"
            accept={kind === "image" ? "image/*" : "video/*"}
            multiple
            className="hidden"
            onChange={e => { addAssets(e.target.files, category); e.currentTarget.value = ""; }}
          />
        </label>
      )}
      {list.length > 0 ? renderAssetGrid(list, (id) => removeCategorizedAsset(category, id), readOnly) : readOnly ? null : null}
    </div>
  );

  const renderAttachmentCard = (category: SopAssetCategory, readOnly: boolean) => {
    const isAssigned = category === "assigned";
    const title = isAssigned ? "Assign Assets" : "Employee Assets";
    const subtitle = isAssigned ? "Assets and links added by the assignee / creator of the task." : "Assets and links added by employees working on the task.";
    const Icon = isAssigned ? UserCheck : Users;
    const tone = isAssigned ? ASSET_TONE.assigned : ASSET_TONE.employee;
    const assetsForCategory = isAssigned ? assignedAssets : employeeAssets;
    const linksForCategory = isAssigned ? assignedLinks : employeeLinks;
    const imageAssets = assetsForCategory.filter(asset => asset.type === "image");
    const videoAssets = assetsForCategory.filter(asset => asset.type === "video");

    readOnly = readOnly || !canEditSection("resources") || (isAssigned && !canManageAssignedAssets);
    return (
      <div className="rounded-md border border-dark-border bg-dark-bg2/40 p-4">
        <div className="mb-3.5">
          <span className={`${ASSET_PILL} ${tone}`}>
            <Icon size={11} /> {title}
          </span>
          {/* The description is context, not a heading — it reads below the pill
              at a quiet weight instead of competing with it. */}
          <p className="mt-1.5 text-[11.5px] leading-relaxed text-dark-text3">{subtitle}</p>
        </div>

        {readOnly ? (
          <div className="space-y-3">
            {assetsForCategory.length > 0 ? renderAssetGrid(assetsForCategory, (id) => removeCategorizedAsset(category, id), true) : null}
            {renderCategoryLinks(category, true)}
            {assetsForCategory.length === 0 && linksForCategory.length === 0 && (
              <div className="rounded-xl border border-dashed border-dark-border bg-dark-bg2/60 px-4 py-4 text-sm text-dark-text3">No assets yet.</div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <span className={`mb-2 ${ASSET_PILL} ${ASSET_TONE.images}`}>Images</span>
              {renderAttachmentUploadRow(category, "image", imageAssets, readOnly)}
            </div>
            <div>
              <span className={`mb-2 ${ASSET_PILL} ${ASSET_TONE.imageLink}`}>Image Links</span>
              {renderAttachmentLinkInput(category, "image", "Paste image link...")}
            </div>
            <div>
              <span className={`mb-2 ${ASSET_PILL} ${ASSET_TONE.videos}`}>Videos</span>
              {renderAttachmentUploadRow(category, "video", videoAssets, readOnly)}
            </div>
            <div>
              <span className={`mb-2 ${ASSET_PILL} ${ASSET_TONE.videoLink}`}>Video Links</span>
              {renderAttachmentLinkInput(category, "video", "Paste video link...")}
            </div>
            <div>
              <span className={`mb-2 ${ASSET_PILL} ${ASSET_TONE.reference}`}>Reference Links</span>
              {renderAttachmentLinkInput(category, "reference", "Paste reference link...")}
            </div>
            {renderCategoryLinks(category, readOnly)}
          </div>
        )}
      </div>
    );
  };

  const renderAssetsSection = (readOnly = false, assignedReadOnly = readOnly, employeeReadOnly = readOnly) => (
    <div className="space-y-6">
      {!employeeReadOnly && assetError && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-500">{assetError}</div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {renderAttachmentCard("assigned", assignedReadOnly)}
        {renderAttachmentCard("employee", employeeReadOnly)}
      </div>
    </div>
  );

  /* Render lightbox if active */
  const lightboxEl = lightboxAsset && canUseFeature("detail_image") && ["asset", "sop", "resources"].some(canViewSection)
    ? <PreviewLightbox url={lightboxAsset.url} filename={lightboxAsset.filename} isVideo={lightboxAsset.isVideo} onClose={() => setLightboxAsset(null)} />
    : null;

  const renderDailyCompletionControl = (
    item: (typeof checklistRows)[number],
    rowIndex: number,
    day: (typeof checklistDays)[number],
    dayIndex: number,
  ) => {
    const isParentChecklistRow = rowIndex === 0;
    const saved = subtaskChecklistState[item.key] || { checks: {}, date: "", frequency: item.often || "Daily" };
    const rowFrequency = isParentChecklistRow ? checklistFrequency : saved.frequency;
    const rowDate = isParentChecklistRow ? getEffectiveDate(checklistDate) : getEffectiveDate(saved.date);
    const rowCounts = dailyCounts[item.key] || {};
    const sourceDay = sourceAnalytics?.days?.[dayIndex];

    if (isParentChecklistRow && metricAnalytics) {
      const liveValue = sourceDay?.value ?? 0;
      const override = rowCounts[day.key];
      const hasOverride = override !== undefined;
      const value = hasOverride ? override : liveValue;
      return (
        <div className="space-y-1.5">
          <input disabled={!canEditSection("checklist")}
            type="number" min={0} max={9999} inputMode="numeric"
            value={hasOverride ? override : (liveValue || "")}
            placeholder={String(liveValue || 0)}
            aria-label={`${item.label} ${day.label} count`}
            title={hasOverride ? `Edited. Source reported ${liveValue}. Clear the box to restore it.` : "Live value from the source - type to override"}
            onChange={event => setDailyCountFor(item.key, day.key, event.target.value)}
            className={`h-8 w-full rounded-md border px-1 text-center text-xs font-black tabular-nums outline-none transition-colors [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${hasOverride
                ? "border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                : value
                ? "border-indigo-500/35 bg-indigo-500/10 text-indigo-600 focus:border-indigo-500 dark:text-indigo-200"
                : "border-dark-border bg-dark-bg3 text-dark-text3 focus:border-indigo-500"
              }`}
          />
          {(sourceDay?.people || []).map(person => (
            <div key={person.name} className="flex items-center justify-between gap-1 rounded-md border border-indigo-500/25 bg-indigo-500/10 px-1.5 py-1 text-[9px] leading-none text-indigo-700 dark:text-indigo-200">
              <span className="truncate capitalize">{person.name}</span>
              <span className="rounded bg-indigo-500/25 px-1 py-0.5 font-black tabular-nums text-indigo-900 dark:text-indigo-50">{person.count}</span>
            </div>
          ))}
        </div>
      );
    }

    if (isCountFrequency(rowFrequency)) {
      const count = rowCounts[day.key] ?? 0;
      return (
        <input disabled={!canEditSection("checklist")}
          type="number" min={0} max={9999} inputMode="numeric"
          value={count || ""}
          placeholder="-"
          aria-label={`${item.label} ${day.label} count`}
          onChange={event => setDailyCountFor(item.key, day.key, event.target.value)}
          className={`h-8 w-full rounded-md border px-1 text-center font-mono text-[13px] font-bold tabular-nums outline-none transition-colors [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${count > 0
              ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              : "border-dark-border bg-dark-bg3 text-dark-text3 placeholder:text-dark-text3/50 hover:border-indigo-400 focus:border-indigo-500"
            }`}
        />
      );
    }

    /* Parent row (e.g. "Prepare Listings"): editable number input for ALL 7 days */
    if (isParentChecklistRow) {
      const count = rowCounts[day.key] ?? 0;
      return (
        <input disabled={!canEditSection("checklist")}
          type="number" min={0} max={9999} inputMode="numeric"
          value={count || ""}
          placeholder="-"
          aria-label={`${item.label} ${day.label} count`}
          onChange={event => setDailyCountFor(item.key, day.key, event.target.value)}
          className={`h-10 w-full rounded-md border px-1 text-center font-mono text-[13px] font-bold tabular-nums outline-none transition-colors duration-150 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${count > 0
              ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              : "border-dark-border bg-dark-bg text-dark-text3 placeholder:text-dark-text3/50 hover:border-indigo-400 focus:border-indigo-500"
            }`}
        />
      );
    }

    /* Subtask rows: checkboxes for ALL 7 days */
    const checked = Boolean(saved.checks[day.key]);

    return (
      <button disabled={!canUseLocalActivity}
        type="button"
        onClick={() => toggleSubtaskChecklistDay(item.key, day.key, day.dateValue)}
        className={`mx-auto flex h-8 w-8 items-center justify-center rounded-md border transition-all ${checked
            ? "border-indigo-500 bg-indigo-600 text-white shadow-[0_0_10px_rgba(99,102,241,0.35)]"
            : "border-dark-border bg-dark-bg3 hover:border-indigo-400"
          }`}
        aria-label={`${checked ? "Uncheck" : "Check"} ${item.label} ${day.label}`}
      >
        {checked && <Check size={13} />}
      </button>
    );
  };

  const renderAsNeededSummary = (item: (typeof checklistRows)[number], rowIndex: number) => {
    const isParentChecklistRow = rowIndex === 0;
    const saved = subtaskChecklistState[item.key] || { checks: {}, date: "", frequency: item.often || "Daily" };
    const rowFrequency = isParentChecklistRow ? checklistFrequency : saved.frequency;
    if (rowFrequency?.toLowerCase() !== "as needed") return null;

    const checks = isParentChecklistRow ? weekChecks : saved.checks;
    const completedCount = Object.values(checks).filter(Boolean).length;
    const received = receivedCounts[`${item.key}.${weekStorageKey}`] ?? 0;
    const pending = Math.max(0, received - completedCount);
    const words = (item.label || "work").trim().split(/\s+/);
    const lastWord = words[words.length - 1].toLowerCase();
    const plural = lastWord.endsWith("s") ? lastWord : lastWord.endsWith("y") ? `${lastWord.slice(0, -1)}ies` : (lastWord.endsWith("ch") || lastWord.endsWith("sh")) ? `${lastWord}es` : `${lastWord}s`;
    const nextUncheckedDay = () => checklistDays.find(day => !checks[day.key]);
    const lastCheckedDay = () => [...checklistDays].reverse().find(day => checks[day.key]);
    const toggleDay = (day: (typeof checklistDays)[number] | undefined) => {
      if (!day) return;
      if (isParentChecklistRow) toggleWeekCheck(day.key, day.dateValue);
      else toggleSubtaskChecklistDay(item.key, day.key, day.dateValue);
    };

    return (
      <div key={item.key} className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-dark-border bg-dark-bg3/40 px-3 py-2 text-xs text-dark-text2">
        {checklistRows.length > 1 && <span className="max-w-[180px] truncate font-bold text-dark-text">{item.label}</span>}
        <span><strong className="text-dark-text">{received}</strong> <span className="text-dark-text3">{plural} received</span></span>
        <span><strong className="text-emerald-600 dark:text-emerald-400">{completedCount}</strong> <span className="text-dark-text3">completed</span></span>
        <span><strong className={pending > 0 ? "text-amber-600 dark:text-amber-400" : "text-dark-text3"}>{pending}</strong> <span className="text-dark-text3">pending</span></span>
        <div className="ml-auto flex items-center gap-1.5">
          <button disabled={!canEditSection("checklist")} type="button" onClick={() => updateReceivedCount(item.key, received + 1)} className="rounded border border-dark-border bg-dark-bg px-2 py-1 font-bold text-dark-text2 hover:border-indigo-400">+ Received</button>
          <button type="button" disabled={!canEditSection("checklist") || (received <= 0)} onClick={() => updateReceivedCount(item.key, received - 1)} className="rounded border border-dark-border bg-dark-bg px-2 py-1 font-bold text-dark-text3 disabled:opacity-30">- Received</button>
          <button type="button" disabled={!canUseLocalActivity || (completedCount >= 7)} onClick={() => toggleDay(nextUncheckedDay())} className="rounded border border-indigo-500/35 bg-indigo-500/10 px-2 py-1 font-bold text-indigo-300 disabled:opacity-30">+ Log</button>
          <button type="button" disabled={!canUseLocalActivity || (completedCount <= 0)} onClick={() => toggleDay(lastCheckedDay())} className="rounded border border-dark-border bg-dark-bg px-2 py-1 font-bold text-dark-text3 disabled:opacity-30">- Undo</button>
        </div>
      </div>
    );
  };

  const renderActivityNotesEditor = (itemKey: string, id: string, onAdd: () => void) => (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
      <div className="min-w-0 flex-1">
        <label className="mb-1.5 block text-left text-[10px] font-bold uppercase tracking-wide text-dark-text3" htmlFor={id}>Notes (optional)</label>
        <div className="relative">
          <textarea disabled={!canEditSection("checklist")}
            id={id}
            rows={3}
            maxLength={500}
            value={activityNotes[itemKey] ?? ""}
            onChange={event => setActivityNotes(previous => ({ ...previous, [itemKey]: event.target.value.slice(0, 500) }))}
            placeholder="Write a short note... (e.g. what happened, what is next, or what needs follow-up...)"
            className="w-full resize-none rounded-md border border-dark-border bg-dark-bg px-3 py-2 pb-6 text-[12px] leading-relaxed text-dark-text outline-none transition-colors duration-150 placeholder:text-dark-text3 hover:border-dark-border2 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
          />
          <span className="pointer-events-none absolute bottom-2 right-3 font-mono text-[10px] text-dark-text3">
            {(activityNotes[itemKey] ?? "").length}/500
          </span>
        </div>
      </div>
      <button aria-busy={Boolean(activityLogSaving === itemKey)}
        type="button"
        onClick={onAdd}
        disabled={!canEditSection("checklist") || (activityLogSaving === itemKey)}
        className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md bg-indigo-600 px-5 text-[13px] font-semibold text-white shadow-sm transition-colors duration-150 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 disabled:cursor-default disabled:opacity-60"
      >
        <Plus size={14} />
        {activityLogSaving === itemKey ? "Adding..." : "Add Record"}
      </button>
    </div>
  );

  const renderTaskNotesTab = () => {
    const canEditNotes = canEditSection("notes");
    return (
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="group flex min-h-[390px] flex-col rounded-2xl border border-indigo-500/25 bg-gradient-to-br from-indigo-500/[0.07] via-indigo-500/[0.02] to-transparent p-4 shadow-lg shadow-indigo-500/[0.04] transition-colors hover:border-indigo-500/40">
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-indigo-500/15 pb-3">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-500/25 bg-indigo-500/15 shadow-sm shadow-indigo-500/20">
                <StickyNote size={13} className="text-indigo-300" />
              </div>
              <div>
                <div className="text-[11px] font-bold uppercase leading-none tracking-wider text-indigo-300">Manager Notes</div>
                <div className="mt-0.5 text-[9px] text-indigo-400/60">Private</div>
              </div>
            </div>
            <div className="text-[9px] text-dark-text3">
              {savingManagerNote
                ? <span className="inline-flex items-center gap-1 text-indigo-300"> Saving</span>
                : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-indigo-400/50" /> Only you</span>}
            </div>
          </div>
          <DatedNoteEditor
                    key={`notes-${canEditSection("notes")}`}
            tone="indigo"
            minHeight={260}
            value={managerNoteJournal}
            disabled={!canEditNotes}
            onChange={scheduleManagerNoteSave}
            placeholder="Private note for today - only you can see this..."
          />
        </div>

        <div className="group flex min-h-[390px] flex-col rounded-2xl border border-cyan-500/25 bg-gradient-to-br from-cyan-500/[0.07] via-cyan-500/[0.02] to-transparent p-4 shadow-lg shadow-cyan-500/[0.04] transition-colors hover:border-cyan-500/40">
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-cyan-500/15 pb-3">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-500/25 bg-cyan-500/15 shadow-sm shadow-cyan-500/20">
                <Users size={13} className="text-cyan-300" />
              </div>
              <div>
                <div className="text-[11px] font-bold uppercase leading-none tracking-wider text-cyan-300">Agent Notes</div>
                <div className="mt-0.5 text-[9px] text-cyan-400/60">Shared</div>
              </div>
            </div>
            <div className="text-[9px] text-dark-text3">
              {savingAgentNote
                ? <span className="inline-flex items-center gap-1 text-cyan-300"> Saving</span>
                : <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-cyan-400/50" /> Team-wide</span>}
            </div>
          </div>
          <DatedNoteEditor
                    key={`notes-${canEditSection("notes")}`}
            tone="cyan"
            minHeight={260}
            value={agentNoteJournal}
            disabled={!canEditNotes}
            onChange={scheduleAgentNoteSave}
            placeholder={canEditNotes ? "Shared note for today - everyone on the team can see this..." : "Read-only"}
          />
        </div>
      </div>
    );
  };

  const renderActivityLogTable = () => (
    <div className={ACT_SURFACE}>
      <div className={ACT_BAND}>
        <ColumnPill label="Activity Log" tone="cyan" size="md" icon=<Clock size={12} /> />
        <span className="shrink-0 rounded-full border border-dark-border bg-dark-bg px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums text-dark-text2">
          {activityLog.length} record{activityLog.length === 1 ? "" : "s"}
        </span>
      </div>
      {/* Horizontal scroll only. The tab body already scrolls vertically, and a
          second capped scroller inside it was the source of the double vertical
          scrollbar the layout standard forbids. */}
      <div className="w-full overflow-x-auto theme-scrollbar">
        <ColorableTable id="SopPage-2"><table className="w-full min-w-[1040px] table-fixed text-xs">
          <thead className="bg-dark-bg2">
            <tr>
              {([
                ["#", "w-[60px]", "slate"],
                ["Task Name", "w-[240px]", "indigo"],
                ["Date", "w-[130px]", "cyan"],
                ["Assigned", "w-[150px]", "violet"],
                ["Freq", "w-[125px]", "sky"],
                ["Priority", "w-[110px]", "rose"],
                ["Notes", "w-[280px]", "emerald"],
              ] as const).map(([label, width, tone]) => (
                <th key={label} scope="col" className={`${width} px-2 py-2.5 text-left`}>
                  <ColumnPill label={label} tone={tone} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activityLog.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-xs text-dark-text3">No activity records added yet.</td></tr>
            ) : activityLog.map((entry, index) => {
              const priority = priorityOptionBy(entry.priority);
              const formattedDate = entry.activity_date
                ? new Date(`${entry.activity_date}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
                : "-";
              return (
                <tr key={entry.id} className="border-t border-dark-border/50 align-top transition-colors hover:bg-dark-bg3/50 h-10">
                  <td className="px-2 py-2"><span className="inline-flex min-w-7 justify-center rounded-md bg-dark-bg3 px-2 py-1 text-xs font-bold text-dark-text2">{index + 1}</span></td>
                  <td className="px-2 py-2 font-semibold text-dark-text"><div className="max-h-20 overflow-y-auto break-words pr-1">{entry.task_name}</div></td>
                  <td className="px-2 py-2 text-dark-text2">{formattedDate}</td>
                  <td className="px-2 py-2 text-dark-text2"><div className="max-h-20 overflow-y-auto break-words pr-1">{entry.assigned || "Unassigned"}</div></td>
                  <td className="px-2 py-2"><div className="max-h-20 overflow-y-auto pr-1"><span className="inline-flex max-w-full whitespace-normal break-words rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-1 text-[11px] font-bold text-amber-600 dark:text-amber-300">{entry.frequency || "-"}</span></div></td>
                  <td className="px-2 py-2"><div className="max-h-20 overflow-y-auto pr-1"><span className={`inline-flex max-w-full items-center gap-1.5 whitespace-normal break-words rounded-md px-2 py-1 text-[11px] font-bold ${priority.option}`}><span className={`h-2 w-2 shrink-0 rounded-full ${priority.btnDot}`} />{priority.label}</span></div></td>
                  <td className="px-2 py-2 text-dark-text2"><SopCellPreview value={entry.notes || "-"} /></td>
                </tr>
              );
            })}
          </tbody>
        </table></ColorableTable>
      </div>
    </div>
  );

  const renderChecklistSection = () => (
    <div className={ACT_SURFACE}>
      {/* Header band. Scrolls its own controls on narrow viewports rather than
          pushing the table wider — the table is what this section is for. */}
      <div className={ACT_BAND}>
        <ColumnPill label="Activity" tone="indigo" size="md" icon=<ListChecks size={12} /> />
        <div className="flex max-w-full flex-wrap items-center gap-2 overflow-x-auto theme-scrollbar">
          <div className={ACT_SEG} role="group" aria-label="Week">
            {([["this", "This Week"], ["past", "Past Week"]] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={checklistWeek === key}
                onClick={() => setChecklistWeek(key)}
                className={`${ACT_SEG_BTN} ${checklistWeek === key ? ACT_SEG_ON : ACT_SEG_OFF}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className={ACT_SEG} role="group" aria-label="Frequency">
            {OFTEN_OPTIONS.map(option => (
              <button disabled={!canEditSection("checklist")}
                key={option}
                type="button"
                aria-pressed={checklistFrequency === option}
                onClick={() => applyChecklistFrequencyToAll(option)}
                className={`${ACT_SEG_BTN} ${checklistFrequency === option ? ACT_SEG_ON : ACT_SEG_OFF}`}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
      </div>

      <TaskDescriptionPopover
        open={Boolean(descriptionRow) && canUseFeature("detail_description") && canViewSection("checklist")}
        title={descriptionRow?.label ?? ""}
        description={descriptionRow?.description}
        owner={descriptionRow?.owner}
        frequency={descriptionRow?.frequency}
        onClose={() => setDescriptionRow(null)}
      />

      {/* This wrapper stays `overflow-visible` ON PURPOSE. The row controls are
         `AddableCombo`s whose dropdown is absolutely positioned, not portalled,
         so any scroll container here would cut them off — and `overflow-x-auto`
         is not an escape, because a specified overflow-x with a visible
         overflow-y computes that axis to `auto` as well, clipping just the same.
         Responsiveness instead comes from `min-w` on the table below: the tab
         body (`ToolDropArea`) is already the scroll container, so a narrow
         viewport scrolls there, exactly where the popovers were clipped before
         this redesign. Behaviour unchanged; the table simply stops being
         crushed. */}
      <div className="w-full">
        <ColorableTable id="SopPage-3"><table className="w-full min-w-[760px] table-fixed text-xs">
          {/* One quiet spatial pill per column, per the company header-pill
              standard. The previous header gave every column its own hue —
              six competing colours across one row, which reads as noise rather
              than hierarchy — so the colour now lives on the row controls that
              actually carry meaning (frequency, priority, totals). */}
          <thead className="bg-dark-bg2">
            <tr>
              {([
                /* Header hue is deliberately NOT the hue of the data under it:
                   an amber header over amber chips reads as one flat block, and
                   the header stops doing its job of naming the column. */
                ["Task / Responsibility", "w-[26%] min-w-[220px] px-3 text-left", "indigo"],
                ["Owner", "w-[150px] px-2 text-center", "violet"],
                ["Frequency", "w-[150px] px-2 text-center", "cyan"],
              ] as const).map(([label, cell, tone]) => (
                <th key={label} scope="col" className={`${cell} py-2.5`}>
                  <ColumnPill label={label} tone={tone} />
                </th>
              ))}
              {isCountFrequency(checklistFrequency) && (
                <th scope="col" className="w-[96px] px-2 py-2.5 text-center">
                  <ColumnPill label="Week Total" tone="teal" />
                </th>
              )}
              <th scope="col" className="w-[150px] px-2 py-2.5 text-center">
                <ColumnPill label="Completed Date" tone="amber" />
              </th>
              <th scope="col" className="w-[140px] px-2 py-2.5 text-center">
                <ColumnPill label="Priority" tone="rose" />
              </th>
            </tr>
          </thead>
          <tbody>
            {checklistRows.map((item, index) => {
              const isParentChecklistRow = index === 0;
              const saved = subtaskChecklistState[item.key] || { checks: {}, date: "", frequency: item.often || "Daily" };
              const rowFrequency = isParentChecklistRow ? checklistFrequency : saved.frequency;
              const rowDate = isParentChecklistRow ? getEffectiveDate(checklistDate) : getEffectiveDate(saved.date);
              const updateRowFrequency = (value: string) => {
                saveActivityInformation(item.key, { frequency: value });
              };
              /* The sheet cell may name several people; the row picker offers
                 them individually, plus everyone else on the roster. */
              const rowPeople = ownersOfRow(item.owner, ownerRoster);
              const rowOwner = checklistOwners[item.key] ?? (rowPeople.length === 1 ? rowPeople[0] : "");
              const activityOwnerOptions = Array.from(new Set([...rowPeople, ...ownerRoster, ...(rowOwner ? [rowOwner] : [])]));
              const updateRowOwner = (value: string) => setRowOwnerFor(item.key, value);
              const rowPriority = activityPriorities[item.key] || item.priority || "medium";
              const rowCounts = dailyCounts[item.key] || {};
              const updateRowDate = (value: string) => {
                if (isParentChecklistRow) updateChecklistDate(value);
                else updateSubtaskChecklistDate(item.key, value);
              };
              return (
                <Fragment key={item.key}>
                <tr className="group border-t border-dark-border/50 align-middle transition-colors duration-150 hover:bg-dark-bg3/50 h-10">
                  <td className="px-2 py-2">
                    <div className="flex items-center gap-2">
                      {!isParentChecklistRow && <span className="shrink-0 rounded-full border border-dark-border bg-dark-bg px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-dark-text3">{index}</span>}
                      {/* The description is not printed under the row — it
                          pushed the seven day columns off screen, and those are
                          what this table is for. It opens on click instead. */}
                      <button disabled={!canUseFeature("detail_description")}
                        type="button"
                        onClick={() => featureRef.current("detail_description") && setDescriptionRow({
                          label: item.label, description: item.description,
                          owner: rowOwner || item.owner, frequency: rowFrequency,
                        })}
                        title="Click to read the description"
                        className="cursor-pointer text-left text-[13px] font-semibold leading-snug text-dark-text underline-offset-4 transition-colors duration-150 hover:text-indigo-600 hover:underline dark:hover:text-indigo-300"
                      >
                        {item.label}
                      </button>
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <div className={ACT_CELL_WRAP}>
                    {/* Editable, and offering ONE person per option — the sheet
                        cell may name several, but an activity row is worked by
                        somebody in particular. */}
                    <AddableCombo
                      id={`activity-owner-${index}`}
                      disabled={infoSaving || !canEditSection("checklist")}
                      value={rowOwner}
                      onChange={updateRowOwner}
                      placeholder="Select employee"
                      searchPlaceholder="Search or add a name..."
                      triggerClass={`${ACT_CELL} ${ACT_ROW_TONE.owner}`}
                      options={activityOwnerOptions.map(name => ({
                        value: name,
                        label: name,
                        group: "Team",
                        icon: <User size={13} className="text-indigo-500 dark:text-indigo-300" />,
                      }))}
                      onCreate={async name => name.trim() || null}
                    />
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <div className={ACT_CELL_WRAP}>
                    <AddableCombo
                      id={`activity-frequency-${index}`}
                      disabled={infoSaving || !canEditSection("checklist")}
                      value={rowFrequency}
                      onChange={updateRowFrequency}
                      placeholder="Select frequency"
                      searchPlaceholder="Search frequency..."
                      triggerClass={`${ACT_CELL} ${ACT_ROW_TONE.frequency}`}
                      options={OFTEN_OPTIONS.map(option => ({
                        value: option,
                        label: option,
                        group: "Frequency",
                        icon: <Repeat size={13} className="text-sky-500 dark:text-sky-300" />,
                      }))}
                    />
                    </div>
                  </td>
                  {isCountFrequency(rowFrequency) && (
                    <td className="px-2 py-2 text-center">
                      <span className="inline-flex h-7 items-center rounded-md border border-emerald-200 bg-emerald-50/80 px-2.5 text-[11px] font-medium tabular-nums text-emerald-700 ring-1 ring-inset ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10">
                        {/* A metric-backed task (Customer Service) already has
                            REAL daily numbers from its source — Freshdesk, Ooma,
                            Shopify. Those are the counts; typing over them would
                            replace measured work with a guess. So the total sums
                            the live values on those rows, and the hand-entered
                            ones everywhere else. Either way Daily Count reports
                            a real week total instead of 0. */}
                        {isParentChecklistRow && metricAnalytics
                          ? checklistDays.reduce((sum, d) => {
                              // An edited day wins over the source figure.
                              const edited = rowCounts[d.key];
                              if (edited !== undefined) return sum + edited;
                              const src = metricAnalytics.days?.find(x => x.key === d.key);
                              return sum + (src?.value || 0);
                            }, 0)
                          : Object.values(rowCounts).reduce((a, b) => a + (b || 0), 0)}
                      </span>
                    </td>
                  )}
                  <td className="px-2 py-2">
                    {/* A native date input can only ever render the browser's
                        locale format, so "26 Sep" is drawn by us and the real
                        input is laid transparently over it. The picker, the
                        keyboard and the value all stay native — only the face
                        of the control changes. */}
                    <label className={`relative mx-auto ${ACT_DATE_CELL} flex items-center justify-center`}>
                      <span className="pointer-events-none select-none tracking-wide">{formatDayMonth(rowDate)}</span>
                      <input disabled={!canUseLocalActivity}
                        type="date"
                        value={rowDate}
                        onChange={e => updateRowDate(e.target.value)}
                        aria-label="Completed date"
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      />
                    </label>
                  </td>
                  <td className="px-2 py-2">
                    <div className={ACT_CELL_WRAP}>
                    <AddableCombo
                      id={`activity-priority-${index}`}
                      disabled={infoSaving || !canEditSection("checklist")}
                      value={rowPriority}
                      onChange={value => setRowPriorityFor(item.key, value)}
                      placeholder="Select priority"
                      searchPlaceholder="Search priority..."
                      triggerClass={`${ACT_CELL} ${ACT_ROW_TONE.priority}`}
                      options={PRIORITY_OPTIONS.map(option => ({
                        value: option.value,
                        label: option.label,
                        group: "Priority",
                        icon: <span className={`h-2 w-2 rounded-full ${option.btnDot}`} />,
                      }))}
                    />
                    </div>
                  </td>
                  {false && (rowFrequency?.toLowerCase() === "as needed" ? (() => {
                    const checks = isParentChecklistRow ? weekChecks : saved.checks;
                    const completedCount = Object.values(checks).filter(Boolean).length;
                    const received = receivedCounts[`${item.key}.${weekStorageKey}`] ?? 0;
                    const pending = Math.max(0, received - completedCount);

                    const getEventSummaryLabel = (label: string) => {
                      const words = (label || "work").trim().split(/\s+/);
                      const lastWord = words[words.length - 1].toLowerCase();
                      let plural = lastWord;
                      if (!lastWord.endsWith("s")) {
                        if (lastWord.endsWith("y")) {
                          plural = lastWord.slice(0, -1) + "ies";
                        } else if (lastWord.endsWith("ch") || lastWord.endsWith("sh")) {
                          plural = lastWord + "es";
                        } else {
                          plural = lastWord + "s";
                        }
                      }
                      return `${plural} received`;
                    };

                    const handleCompleteEvent = () => {
                      const nextUncheckedDay = checklistDays.find(day => !checks[day.key]);
                      if (nextUncheckedDay) {
                        if (isParentChecklistRow) {
                          toggleWeekCheck(nextUncheckedDay.key, nextUncheckedDay.dateValue);
                        } else {
                          toggleSubtaskChecklistDay(item.key, nextUncheckedDay.key, nextUncheckedDay.dateValue);
                        }
                      }
                    };

                    const handleUncompleteEvent = () => {
                      const lastCheckedDay = [...checklistDays].reverse().find(day => checks[day.key]);
                      if (lastCheckedDay) {
                        if (isParentChecklistRow) {
                          toggleWeekCheck(lastCheckedDay.key, lastCheckedDay.dateValue);
                        } else {
                          toggleSubtaskChecklistDay(item.key, lastCheckedDay.key, lastCheckedDay.dateValue);
                        }
                      }
                    };

                    return (
                      <td colSpan={7} className="px-4 py-4 align-middle">
                        <div className="flex flex-wrap items-center gap-3 text-xs text-dark-text2 bg-dark-bg3/40 border border-dark-border px-3.5 py-2 rounded-xl">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-dark-text">{received}</span>
                            <span className="text-dark-text3">{getEventSummaryLabel(item.label)}</span>
                            <div className="flex flex-col gap-0.5 ml-1">
                              <button disabled={!canEditSection("checklist")}
                                type="button"
                                onClick={() => updateReceivedCount(item.key, received + 1)}
                                className="hover:text-indigo-400 p-0.5 leading-none transition-colors"
                              >
                                ▲
                              </button>
                              <button
                                type="button"
                                disabled={!canEditSection("checklist") || (received <= 0)}
                                onClick={() => updateReceivedCount(item.key, received - 1)}
                                className="hover:text-indigo-400 p-0.5 leading-none transition-colors disabled:opacity-30"
                              >
                                ▼
                              </button>
                            </div>
                          </div>
                          <span className="text-dark-text3/50">•</span>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-emerald-400">{completedCount}</span>
                            <span className="text-dark-text3">completed</span>
                            <div className="flex items-center gap-1 ml-1.5">
                              <button
                                type="button"
                                disabled={!canUseLocalActivity || (completedCount >= 7)}
                                onClick={handleCompleteEvent}
                                className="rounded border border-indigo-500/35 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-bold text-indigo-300 transition-all hover:bg-indigo-500/20"
                              >
                                + Log
                              </button>
                              <button
                                type="button"
                                disabled={!canUseLocalActivity || (completedCount <= 0)}
                                onClick={handleUncompleteEvent}
                                className="rounded border border-dark-border bg-dark-bg3 px-2.5 py-1 text-[10px] font-bold text-dark-text3 transition-all hover:bg-dark-bg"
                              >
                                - Undo
                              </button>
                            </div>
                          </div>
                          <span className="text-dark-text3/50">•</span>
                          <div className="flex items-center gap-1.5">
                            <span className={`font-bold ${pending > 0 ? "text-amber-400" : "text-dark-text3"}`}>{pending}</span>
                            <span className="text-dark-text3">pending</span>
                          </div>
                        </div>
                      </td>
                    );
                  })() : checklistDays.map((day, dayIndex) => {
                    const sourceDay = sourceAnalytics?.days?.[dayIndex];
                    if (isParentChecklistRow && metricAnalytics) {
                      const liveValue = sourceDay?.value ?? 0;
                      /* A hand-entered figure OVERRIDES the live source value.
                         These rows are fed by Freshdesk / Ooma / Shopify, and I
                         had made them read-only on the reasoning that typing
                         over a measured number replaces fact with a guess. The
                         owner asked for them to be editable, so the live value
                         is kept and shown, and an override simply sits on top —
                         nothing is destroyed, and clearing the box brings the
                         source figure straight back. */
                      const override = rowCounts[day.key];
                      const hasOverride = override !== undefined;
                      const value = hasOverride ? override : liveValue;
                      const people = sourceDay?.people || [];
                      return (
                        <td key={day.key} className="px-2 py-2 text-center align-top">
                          <div className="flex flex-col items-center gap-1.5">
                            <input disabled={!canEditSection("checklist")}
                              type="number" min={0} max={9999} inputMode="numeric"
                              value={hasOverride ? override : (liveValue || "")}
                              placeholder={String(liveValue || 0)}
                              aria-label={`${item.label} ${day.label} count`}
                              title={hasOverride
                                ? `Edited. Source reported ${liveValue}. Clear the box to restore it.`
                                : "Live value from the source — type to override"}
                              onChange={e => setDailyCountFor(item.key, day.key, e.target.value)}
                              className={`inline-flex min-w-[46px] max-w-[56px] justify-center rounded-md border px-1 py-1 text-center text-xs font-black tabular-nums outline-none transition-colors [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${hasOverride
                                  ? "border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : value
                                  ? "border-indigo-500/35 bg-indigo-500/10 text-indigo-600 focus:border-indigo-500 dark:text-indigo-200"
                                  : "border-dark-border bg-dark-bg text-dark-text3 focus:border-indigo-500"
                                }`}
                            />

                            {people.length > 0 && (
                              <div className="flex w-full flex-col gap-1">
                                {people.map(person => (
                                  <div key={person.name} className="flex items-center justify-between gap-1 rounded-md border border-indigo-500/25 bg-indigo-500/10 px-1.5 py-1 text-[10px] leading-none text-indigo-700 dark:text-indigo-200">
                                    <span className="truncate capitalize">{person.name}</span>
                                    <span className="rounded bg-indigo-500/25 px-1.5 py-0.5 font-black tabular-nums text-indigo-900 dark:text-indigo-50">{person.count}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </td>
                      );
                    }
                    /* Daily Count: the day takes a NUMBER — how many pieces
                       were done — and any number above zero counts as done, so
                       the tick the owner asked for is implied by the figure
                       rather than being a second thing to click. */
                    if (isDailyCount(rowFrequency)) {
                      const count = rowCounts[day.key] ?? 0;
                      return (
                        <td key={day.key} className="px-1.5 py-2 text-center">
                          <input disabled={!canEditSection("checklist")}
                            type="number" min={0} max={9999} inputMode="numeric"
                            value={count || ""}
                            placeholder="-"
                            aria-label={`${item.label} ${day.label} count`}
                            onChange={e => setDailyCountFor(item.key, day.key, e.target.value)}
                            className={`h-8 w-full rounded-md border px-1 text-center font-mono text-[13px] font-bold tabular-nums outline-none transition-colors duration-150 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${
                              count > 0
                                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "border-dark-border bg-dark-bg text-dark-text3 placeholder:text-dark-text3/50 hover:border-indigo-400 focus:border-indigo-500"
                            }`}
                          />
                        </td>
                      );
                    }

                    /* Parent row: editable number input for ALL 7 days */
                    if (isParentChecklistRow) {
                      const count = rowCounts[day.key] ?? 0;
                      return (
                        <td key={day.key} className="px-1.5 py-2 text-center">
                          <input disabled={!canEditSection("checklist")}
                            type="number" min={0} max={9999} inputMode="numeric"
                            value={count || ""}
                            placeholder="-"
                            aria-label={`${item.label} ${day.label} count`}
                            onChange={e => setDailyCountFor(item.key, day.key, e.target.value)}
                            className={`h-8 w-full rounded-md border px-1 text-center font-mono text-[13px] font-bold tabular-nums outline-none transition-colors duration-150 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${
                              count > 0
                                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "border-dark-border bg-dark-bg text-dark-text3 placeholder:text-dark-text3/50 hover:border-indigo-400 focus:border-indigo-500"
                            }`}
                          />
                        </td>
                      );
                    }

                    /* Subtask rows: checkboxes for ALL 7 days */
                    const checked = Boolean(saved.checks[day.key]);

                    return (
                      <td key={day.key} className="px-2 py-2 text-center">
                        <button disabled={!canUseLocalActivity}
                          type="button"
                          onClick={() => toggleSubtaskChecklistDay(item.key, day.key, day.dateValue)}
                          className={`inline-flex h-5 w-5 items-center justify-center rounded border transition-all ${checked
                              ? "border-indigo-500 bg-indigo-600 text-white shadow-[0_0_10px_rgba(99,102,241,0.35)]"
                              : "border-dark-border bg-dark-bg hover:border-indigo-400"
                            }`}
                          aria-label={`${checked ? "Uncheck" : "Check"} ${item.label} ${day.label}`}
                        >
                          {checked && <Check size={13} />}
                        </button>
                      </td>
                    );
                  }))}
                </tr>
                <tr className="border-t border-dark-border/50 bg-dark-bg3/20">
                  <td colSpan={isCountFrequency(checklistFrequency) ? 6 : 5} className="px-3 py-2">
                    {(() => {
                      const noteText = activityNotes[item.key] ?? "";
                      const open = openActivityNotes[item.key] ?? Boolean(noteText);
                      const panelId = `activity-notes-panel-${index}`;
                      return (
                        <>
                          <button disabled={!canEditSection("checklist")}
                            type="button"
                            aria-expanded={open}
                            aria-controls={panelId}
                            onClick={() => setOpenActivityNotes(previous => ({ ...previous, [item.key]: !open }))}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] font-semibold text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
                          >
                            <ChevronRight size={12} className={`transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
                            Notes &amp; record
                            {!open && noteText.trim() && (
                              <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] tabular-nums text-indigo-600 dark:text-indigo-300">
                                {noteText.trim().length}
                              </span>
                            )}
                          </button>
                          {open && (
                            <div id={panelId} className="pb-2 pt-2.5">
                              {renderActivityNotesEditor(item.key, `activity-notes-${index}`, () => void addActivityRecord({
                                row_key: item.key,
                                task_name: item.label,
                                activity_date: rowDate || new Date().toISOString().slice(0, 10),
                                assigned: rowOwner || item.owner || "Unassigned",
                                frequency: rowFrequency,
                                priority: rowPriority,
                                notes: activityNotes[item.key] ?? "",
                              }))}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </td>
                </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table></ColorableTable>
      </div>
    </div>
  );

  /* Extracted so the Asset tab and a boarded Subtasks card render the SAME
     markup against the same state — a second copy would drift the first time
     either was touched. */

  /* ── Analytics ─────────────────────────────────────────────────────────────
   * The week's numbers read ACROSS THE TOP, not down a 280px rail beside the
   * chart. The rail cost the seven day columns a fifth of the width for four
   * numbers that need one line, which is why the grid underneath felt cramped
   * and the numbers themselves felt like an afterthought bolted to its side.
   *
   * Each number is a stat pill: value and label together, one hue per meaning,
   * so the row scans as a set rather than a paragraph of figures. The progress
   * bar then spans the full width beneath them — a week's progress is a week
   * wide, and a bar is the one element that genuinely earns the whole row. */
  const renderAnalyticsSection = () => {
    if (isOutOfStockSop) return <LazyPane label="out of stock workspace"><OutOfStockWorkspace key={rowKey + "-oos-activity-" + metricAnalytics?.days?.[0]?.date}
      surface="activity" initialWeek={metricAnalytics?.days?.[0]?.date} canEdit={canEditSection("checklist")} canRefresh={canUseFeature("refresh")} /></LazyPane>;
    if (isRetailPhoneCallsSop) {
      return <LazyPane label="retail phone calls report"><RetailPhoneCallsReport key={`${rowKey}-calls-activity`} surface="activity" owner={row.owner || ""} /></LazyPane>;
    }
    if (metricAnalytics?.sourceUnavailable) {
      return <p role="status" className="rounded-md border border-dark-border bg-dark-bg2 p-4 text-xs text-dark-text2">{/returns.*exchanges/i.test(metricAnalytics.label) ? "Completion data unavailable" : "Refund data unavailable"}. Refresh to retry.</p>;
    }
    const metric = checklistAnalytics.mode === "metric";
    const percent = metric ? 100 : checklistAnalytics.completionPercent;
    /* The four stat chips wear the same plate as every other pill in the tab,
       so the band at the top and the grid below read as one object. */
    const stats: { label: string; value: string; tone: HeaderTone }[] = [
      {
        label: metric ? "Total" : "Complete",
        value: metric ? String(checklistAnalytics.completedTicks) : `${checklistAnalytics.completionPercent}%`,
        tone: "indigo",
      },
      {
        label: metric ? "Best day" : "Done today",
        value: String(metric ? checklistAnalytics.bestDay?.completed ?? 0 : checklistAnalytics.todayCompleted),
        tone: "emerald",
      },
      {
        label: metric ? "Avg/day" : "Pending today",
        value: String(checklistAnalytics.pendingTicks),
        tone: "amber",
      },
      {
        label: metric ? "Peak" : "Best day",
        value: `${checklistAnalytics.bestDay?.label || "-"} · ${metric ? checklistAnalytics.completedTicks : `${checklistAnalytics.completedTicks}/${checklistAnalytics.possibleTicks}`}`,
        tone: "violet",
      },
    ];

    return (
      <div className={ACT_SURFACE}>
        <div className={ACT_BAND}>
          <ColumnPill label="Analytics" tone="violet" size="md" />
          {/* Wraps rather than scrolls: four short pills fit two-up on a phone,
              and a horizontal scrollbar for four numbers would be absurd. */}
          <div className="flex flex-wrap items-center gap-2">
            {stats.map(stat => (
              <span
                key={stat.label}
                className={`inline-flex items-baseline gap-1.5 rounded-md border px-3 py-1.5 ring-1 ring-inset transition-colors duration-150 ${PILL_LIFT} ${HEADER_TONE[stat.tone]}`}
              >
                <span className="text-[13px] font-semibold leading-none tabular-nums">{stat.value}</span>
                <span className="text-[10px] font-medium uppercase leading-none tracking-wide opacity-70">{stat.label}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="border-b border-dark-border px-4 py-3">
          <div
            className="h-1.5 overflow-hidden rounded-full bg-dark-bg3"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Week completion"
          >
            <div
              className="h-full rounded-full bg-indigo-600 transition-[width] duration-300 dark:bg-indigo-500"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>

        <div className="min-w-0 p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <ColumnPill label={checklistAnalytics.mode === "metric" ? "Daily volume" : "Daily completion"} tone="emerald" size="sm" />
          </div>
          {checklistRows.map((item, rowIndex) => renderAsNeededSummary(item, rowIndex))}
          {/* ── The week as a MATRIX ────────────────────────────────────────
             This is a 4-by-7 grid of values, so it is drawn as one. Seven
             standalone day cards each repeated the same task labels down their
             own length — four labels printed twenty-eight times — which buried
             the values they were labelling and made comparing one task across
             the week impossible, because its seven cells never shared a line.
             Labels now sit once down the left and the days run across the top,
             so every task reads as a single row you can follow with your eye.

             The mood picker becomes the last row of that same grid rather than
             a footer repeated inside every card: it is one answer per day, and
             a row is exactly what one-answer-per-day looks like. */}
          <div className="overflow-x-auto theme-scrollbar">
            <ColorableTable id="SopPage-4"><table className="w-full min-w-[680px] table-fixed border-separate border-spacing-0">
              <thead>
                <tr>
                  <th scope="col" className="w-[176px] px-2 pb-1.5 text-left align-bottom">
                    <ColumnPill label="Task" tone="slate" size="sm" />
                  </th>
                  {checklistAnalytics.dayTotals.map((day, dayIndex) => {
                    const isToday = checklistDays[dayIndex]?.dateValue === new Date().toISOString().slice(0, 10);
                    const isBest = day.key === checklistAnalytics.bestDay?.key && day.completed > 0;
                    return (
                      <th key={day.key} scope="col" className="px-1 pb-1.5 text-center align-bottom">
                        {/* The today marker sits INSIDE the chip. As a dot hung
                            off the top edge it was sliced in half by the
                            horizontal scroll container, which clips both axes
                            the moment overflow-x is set. */}
                        <span
                          className={`inline-flex min-w-[48px] flex-col items-center rounded-md border px-1.5 py-1 ring-1 ring-inset transition-colors duration-150 ${PILL_LIFT} ${HEADER_TONE[DAY_TONES[dayIndex % DAY_TONES.length]]} ${isToday ? "ring-2 ring-indigo-500/40" : ""}`}
                        >
                          <span className="inline-flex items-center gap-1 text-[9px] font-bold uppercase leading-none tracking-wider">
                            {isToday && <span className="h-1 w-1 rounded-full bg-current" />}
                            {day.label}
                          </span>
                          <span className="mt-0.5 text-[8.5px] font-medium leading-none tabular-nums opacity-70">{day.dateLabel}</span>
                        </span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {checklistRows.map((item, rowIndex) => (
                  <tr key={item.key} className="group/day">
                    <th
                      scope="row"
                      className="truncate border-t border-dark-border px-2 py-2.5 text-left text-[10px] font-semibold text-dark-text2 transition-colors duration-150 group-hover/day:text-dark-text"
                      title={item.label}
                    >
                      {item.label}
                    </th>
                    {checklistAnalytics.dayTotals.map((day, dayIndex) => {
                      const isToday = checklistDays[dayIndex]?.dateValue === new Date().toISOString().slice(0, 10);
                      return (
                        <td
                          key={day.key}
                          className={`border-t border-dark-border/50 px-1.5 py-2 align-middle transition-colors duration-150 ${isToday ? "bg-indigo-500/[0.06]" : "group-hover/day:bg-dark-bg3/30"}`}
                        >
                          {renderDailyCompletionControl(item, rowIndex, day, dayIndex)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                <tr>
                  <th scope="row" className="border-t border-dark-border px-2 py-2.5 text-left align-middle">
                    <ColumnPill label="Mood" tone="violet" size="sm" />
                  </th>
                  {checklistAnalytics.dayTotals.map((day, dayIndex) => {
                    const isToday = checklistDays[dayIndex]?.dateValue === new Date().toISOString().slice(0, 10);
                    return (
                      <td
                        key={day.key}
                        className={`border-t border-dark-border px-1.5 py-2 align-middle ${isToday ? "bg-indigo-500/[0.06]" : ""}`}
                      >
                        <div className="flex items-center justify-center gap-1" aria-label={`${day.label} mood`}>
                          {([
                            ["angry", "\u{1F620}", "Angry"],
                            ["sad", "\u{1F614}", "Sad"],
                            ["happy", "\u{1F604}", "Happy"],
                          ] as const).map(([mood, glyph, label]) => {
                            const selected = dayMoods[day.key] === mood;
                            const tone = MOOD_TONE[mood];
                            return (
                              <button disabled={!canUseLocalActivity}
                                key={mood}
                                type="button"
                                onClick={() => selectDayMood(day.key, mood)}
                                aria-label={`Mark ${day.label} as ${label}`}
                                aria-pressed={selected}
                                title={label}
                                className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border leading-none transition-all duration-150 hover:scale-110 active:scale-95 ${selected ? tone.on : tone.off}`}
                              >
                                <span style={EMOJI_FONT} className="select-none text-[16px] leading-none">{glyph}</span>
                              </button>
                            );
                          })}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table></ColorableTable>
          </div>
          {isReturnsAndExchangesSop && <ReturnsActivityBreakdown days={checklistDays} />}
        </div>
      </div>
    );
  };

  /* What every Overview card is handed. The heavy sections arrive as already
     rendered NODES rather than being reimplemented for the board: they have one
     implementation each (`renderSopSection`, `renderChecklistSection`, …) and a
     second copy would drift from the first the moment either was edited.

     A section the current user cannot view is passed as `null`, and the card
     says so plainly — the board must not become a way around the per-section
     permissions the drawer enforces on its own tabs. */
  const sopFieldCtx: SopFieldCtx = {
    row,
    taskName,
    isSubtask,
    /* Each slot is rendered with ITS OWN section's edit permission, not with a
       blanket read-only. Passing `false` here is what left a boarded Assign
       Assets card with no way to add a link: the card was the real component,
       but built in its read-only mode.

       Because every one of these renders the SAME component against the SAME
       state and handlers the tab uses, a link added on the Overview board and a
       link added on the Resources tab are one action — there is no second copy
       to keep in step, which is why they cannot drift. */
    sopSlot:       canViewSection("sop")       ? <LazySlot render={() => renderSopSection(canEditSection("sop"))} />             : null,
    checklistSlot: canViewSection("checklist") ? <LazySlot render={() => renderChecklistSection()} />                            : null,
    historySlot:   canViewSection("history")   ? <LazySlot render={() => renderHistorySection()} />                              : null,
    resourcesSlot: canViewSection("resources") ? <LazySlot render={() => renderResourcesSection(canEditSection("resources"))} /> : null,
    insightSlot:   canViewSection("insight")   ? <LazySlot render={() => renderAnalyticsSection()} />                            : null,
    /* Subtasks removed - passing null */
    subtasksSlot: null,
    /* Two sections, not one: `renderAssetsSection` draws the assignee's card and
       the employees' card side by side, so each is its own component here. */
    /* The Workflow tab is now always available when the section is visible */
    workflowSlot: !isSubtask && canViewSection("workflow") ? (
      <WorkBoard
        canEdit={canUseFeature("workflow_actions") && canViewSection("workflow")}
        canReassign={canUseFeature("workflow_reassign") && canViewSection("workflow")}
        taskName={taskName}
        row={row}
        subtasks={[]}
        isSubtask={isSubtask}
        busyKey={busyKey}
        onSetStatus={onSetStatus}
        onSetPriority={onSetPriority}
      />
    ) : null,
    /* `renderAttachmentCard` takes readOnly, so these are the negation of the
       edit right — and the assignee card additionally honours the same
       `canManageAssignedAssets` gate the Resources tab applies to it. */
    assignedAssetsSlot: canViewSection("asset")
      ? <LazySlot render={() => renderAttachmentCard("assigned", true)} />
      : null,
    employeeAssetsSlot: canViewSection("asset")
      ? <LazySlot render={() => renderAttachmentCard("employee", true)} />
      : null,

    /* The Resources tab's pair — the SAME two cards, drawn editable, which is
       how that tab draws them. This is why they are separate components from
       the Asset pair above: on the Asset tab they are a compact read-only
       summary, on Resources they are the full upload-and-link form, and someone
       boarding "Assign Assets" means one or the other, not a coin toss. */
    resourcesAssignedSlot: canViewSection("resources")
      ? <LazySlot render={() => renderAttachmentCard("assigned", !canEditSection("resources") || !canManageAssignedAssets)} />
      : null,
    resourcesEmployeeSlot: canViewSection("resources")
      ? <LazySlot render={() => renderAttachmentCard("employee", !canEditSection("resources"))} />
      : null,
  };

  const isWorkPanelOpen = showWorkPanel && !workPanelClosed;
  const doneToday = row.daily && row.status?.done;

  /* ── The Overview board, drawn ONCE for both surfaces ─────────────────────
     `overview2` is this popup's own Overview tab; `overview1` is the SOP
     dashboard's First Overview department tab, which renders this drawer in
     `embedded` mode.

     One function, not two copies. That is the whole point: the layout presets,
     the card chrome, the drag, the resize and — the part that was actually
     asked for — the TOOLS all come from the same `SopPushSurface` call with the
     same props, so a Calendar dropped on First Overview is the same widget at
     the same default size as the one on the popup's Overview, exactly as the
     Designer's Option 1 canvas draws it. Only the surface key and the tool slot
     differ, because the two boards hold different things. */
  /* Layout presets — the Designer's Option 1 controls. A preset does not
     introduce a second kind of state: it computes a box per card and commits it
     through the SAME move/resize actions a hand-drag uses, so presets and manual
     nudges persist and undo identically.
     Rendered as bare buttons rather than a row, so the popup can stack them
     over the board while the First Overview tab lays them beside its picker —
     one definition, two placements. */
  const renderLayoutPresets = (surface: Surface) =>
    canManageTools && SOP_LAYOUT_PRESETS.map(preset => (
      <button
        key={preset.mode}
        type="button"
        onClick={() => applySopLayout(preset.mode, surface)}
        title={preset.blurb}
        aria-pressed={sopLayoutMode?.[surface] === preset.mode}
        className={`inline-flex h-7 cursor-pointer items-center rounded-full border px-3 text-[10.5px] font-bold tracking-tight transition-colors duration-150 ${
          sopLayoutMode?.[surface] === preset.mode ? preset.active : preset.idle
        }`}
      >
        {preset.label}
      </button>
    ));

  const renderDetailSection = (section: Exclude<SopDetailTab, "overview">) => {
    const canEdit = canEditSection(section);
    if (section === "steps") {
      if (workOrderId) return <SopWorkOrderSubtasks key={detailKey} id={workOrderId} canEdit={canEdit && canUseFeature("workflow_actions")}
        subtasks={subtasks}
        onSaved={async () => { await loadWorkOrderSubtasks(); emitWorkOrderUpdated(workOrderId); }} />;
      return <SopSheetSubtasks key={detailKey} recordKey={detailKey} canEdit={canEdit} subtasks={isSubtask ? [] : subtasks} />;
    }
    if (section === "tags") return <SopDetailTags key={detailKey} recordKey={detailKey} canEdit={canEdit} />;
    return <>
      <div className="tm-head2"><b>Files & Google Sheets</b></div>
      {renderResourcesSection(canEdit && canEditSection("resources"))}
    </>;
  };

  const renderOverviewBoard = (surface: Surface) => {
    const items = (surface === "overview1" ? sopBoard.overview1 : sopBoard.overview2)
      .filter(item => { const source = SOP_FIELD_BY_ID[item.fieldId]?.tab; return canViewSection(source === "activity" ? "checklist" : source || ""); });
    const slot = slotFor(surface);
    const toolIds = toolIdsFor(surface);

    /* ── The tool store is keyed `${slot}_${widgetId}`, GLOBALLY ─────────────
       Every write already went to that compound key — `movePosition` and
       `resizePosition` below both build it — but the whole map was handed to
       the surface, which reads it as `toolPositions[widgetId]`. Those never
       matched, so nothing a tool's own box recorded was ever read back: its
       dragged position, its resized size, and the `manual` flag that decides
       whether the reset control appears. That is why Reset showed on component
       cards and never on tools.
       Sliced to plain widget ids here, exactly as the W List board does with
       its own `toolsForSlot` — which is why the W List side already worked. */
    const toolPositions: Record<string, AttachedPosition> = {};
    const toolSettings: Record<string, WidgetSettings> = {};
    for (const id of toolIds) {
      const saved = sopTools.positions[`${slot}_${id}`];
      if (saved) toolPositions[id] = saved;
      const stored = sopTools.settings[`${slot}_${id}`];
      if (stored) toolSettings[id] = stored;
    }
    return (
      /* Inside the popup the board owns its scroller, because the popup is a
         fixed box. On the First Overview TAB it must not: a scrolling box
         inside the scrolling page is two tracks over the same content, and the
         wheel stops dead the moment the pointer crosses into the inner one.
         The board simply grows there and the page scrolls it — one scroller,
         which is what makes it feel smooth. Padding is tighter too, since the
         tab has no popup chrome to clear. */
      <div
        ref={sopBoardHostRef}
        /* A flex COLUMN on the tab, so the board below can be told to fill it:
           a board that stops at its last card leaves the space underneath
           belonging to the scroller, and a tool dropped there hits nothing. */
        className={embedded ? "flex min-w-0 flex-1 flex-col pb-4" : "flex-1 overflow-y-auto p-5"}
      >
        {/* Layout presets — the Designer's Option 1 controls. A preset does not
            introduce a second kind of state: it computes a box per card and
            commits it through the SAME move/resize actions a hand-drag uses, so
            presets and manual nudges persist and undo identically. */}
        {/* On the First Overview TAB these ride on the control row above
            instead, so the canvas is not asked to give up a second row to four
            pills that fit beside the picker. */}
        {!embedded && (items.length > 0 || toolIds.length > 0) && (
          <div className="mb-4 flex flex-wrap items-center justify-end gap-1.5">
            {renderLayoutPresets(surface)}
          </div>
        )}
        {/* The board is the page here — no bordered card wrapper. A frame around
            a free canvas fights the dragging: cards would look like they were
            escaping a box they were never inside. */}
        {!embedded && surface === "overview2" && isRetailPhoneCallsSop && (
          <div className="mb-5">
            <LazyPane label="retail phone calls report"><RetailPhoneCallsReport key={`${rowKey}-calls-overview`} surface="overview" owner={row.owner || ""} /></LazyPane>
          </div>
        )}
        {!embedded && surface === "overview2" && isOutOfStockSop && <div className="mb-5">
          <LazyPane label="out of stock workspace"><OutOfStockWorkspace key={rowKey + "-oos-overview-" + metricAnalytics?.days?.[0]?.date} surface="overview"
            initialWeek={metricAnalytics?.days?.[0]?.date} canEdit={false} canRefresh={canUseFeature("refresh")} /></LazyPane>
        </div>}
        {/* The board's cards come from /api/preferences/sop.pushed.<task>. A task never opened in this
            browser has no local copy, so the board was blank until that call answered. Paint the row we
            already hold meanwhile. */}
        {!sopBoard.hydrated && items.length === 0 && toolIds.length === 0 && (
          <dl className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2" aria-busy="true">
            {([
              ["Description", (row.description && row.description.trim()) || (customTask?.description && customTask.description.trim()) || ""],
              ["Owner", row.owner || ""],
              ["Spot checker", row.spot_checker || customTask?.created_by_name || ""],
              ["Frequency", row.often || ""],
            ] as const).map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-md border border-dark-border p-3">
                <dt className="mb-1 text-xs text-dark-text3">{label}</dt>
                <dd className="whitespace-pre-wrap break-words text-sm text-dark-text">{value || "—"}</dd>
              </div>
            ))}
          </dl>
        )}
        <SopPushSurface
          canEdit={canManageTools}
          items={items}
          ctx={sopFieldCtx}
          onRemove={uid => sopBoard.requestRemove(surface, uid)}
          onMove={(uid, x, y) => sopBoard.move(surface, uid, x, y)}
          onResize={(uid, w, h, manual) => sopBoard.resize(surface, uid, w, h, manual)}
          toolData={panelData}
          toolIds={toolIds}
          toolPositions={toolPositions}
          toolSettings={toolSettings}
          onToolSettingsChange={(widgetId, patch) => sopTools.patchSettings(`${slot}_${widgetId}`, patch)}
          grow={embedded}
          /* Attached AND placed where it was dropped. `attach` alone left the
             tool with no position, so it was auto-flowed to the end of the
             stack however carefully it had been aimed. */
          onToolDrop={(widgetId, x, y) => {
            sopTools.attach(slot, widgetId);
            if (x !== undefined && y !== undefined) sopTools.movePosition(`${slot}_${widgetId}`, x, y);
          }}
          onToolRemove={widgetId => sopTools.requestRemove(slot, widgetId, "this Overview")}
          onToolMove={(widgetId, x, y) => sopTools.movePosition(`${slot}_${widgetId}`, x, y)}
          onToolResize={(widgetId, w, h, manual) => sopTools.resizePosition(`${slot}_${widgetId}`, w, h, manual)}
        />
        {!embedded && detailOverviewTabs.map(({ id }) => id !== "overview" && <section key={id} className="tm-e mt-5 space-y-3 border-t border-dark-border pt-4" aria-label={SOP_DETAIL_TABS.blocks[id].label}>
          {id !== "files" && <h3 className="text-sm font-semibold text-dark-text">{SOP_DETAIL_TABS.blocks[id].label}</h3>}
          {renderDetailSection(id)}
        </section>)}
      </div>
    );
  };

  /* ── Embedded: the First Overview department tab ──────────────────────────
     The SAME drawer, minus its modal shell. Every slot on `sopFieldCtx` is
     already built above from this task's real state, so rendering the board
     here reuses that one implementation rather than standing up a second copy
     on the page that would drift the first time either was edited. */
  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        {/* This branch returns before the popup's own render, so it mounts the
            removal dialogs itself — without them a bin here did nothing. */}
        {canManageTools && sopTools.removalDialog}
        {canManageTools && sopBoard.removalDialog}
        {/* ONE control row, and no heading.
            There were two headings — this component's and the page's — both
            reading "First Overview", directly under a tab already labelled
            First Overview. The tab names the surface; saying it twice more
            below it is three answers to a question nobody asked, and it cost
            two rows of the canvas to do it.
            The page's own controls (the task picker) come in through
            `embeddedActions` so they sit on this row rather than starting a
            second one. */}
        {/* ONE row for every control this tab has: the layout presets, the task
            picker and Push to Overview. They were on two rows stacked against
            the same right edge, which read as one crowded block and cost the
            canvas a row it did not need to give. */}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {(sopBoard.overview1.length > 0 || toolIdsFor("overview1").length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">{renderLayoutPresets("overview1")}</div>
          )}
          {embeddedActions}
          <SopPushFilter
                  canEdit={canManageTools}
            overview1Items={sopBoard.overview1}
            overview2Items={sopBoard.overview2}
            availableTabs={availableFieldTabs}
            onToggle={(surface, fieldId) => sopBoard.requestToggle(surface, fieldId)}
          />
        </div>
        {canUseFeature("details") ? renderOverviewBoard("overview1") : <div className="p-5 text-sm text-dark-text3">Task details are not available.</div>}
        {lightboxEl}
      </div>
    );
  }

  // Mount outside the page's loading and workspace stacking contexts so the
  // dialog covers the workspace header as well as its scrollable content.
  return createPortal(
    <>
      {/* The tool- and component-removal dialogs. Rendered once per page; they portal to the body, so they are unaffected by where they sit in the tree. */}
      {canManageTools && sopTools.removalDialog}
      {canManageTools && sopBoard.removalDialog}
      {/* ── The task sits BETWEEN the two rails, not on top of them ───────────
          This was `fixed inset-0`, which covered both: the department rail on
          the left entirely, and — because the old `right` fell back to 0 when
          the Tools panel was shut — the collapsed 48px tool rail too. Both were
          still VISIBLE, which is what made it confusing: they looked available
          and were dead, because the scrim was lying over them eating the clicks.

          Pinned now to the live variables Layout and PanelHost publish
          (`--tdo-sidebar-w`: 60px collapsed / 210px open, `--tdo-right-panel-w`:
          48px collapsed / its width when open). Both rails stay collapsed AND
          usable while a task is open — you can expand either one, switch page or
          grab a tool without closing the task first, exactly as the Designer and
          the W List popup behave. The fallbacks cover the first paint, before
          either publisher's effect has run. */}
      <div
        className="fixed inset-y-0 z-[90] bg-slate-900/45 backdrop-blur-md backdrop-saturate-150 transition-[left,right] duration-200 ease-out dark:bg-slate-950/65"
        style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 48px)" }}
        onClick={() => (onBack ?? onClose)()}
      />
      <div
        className="fixed inset-y-0 z-[91] flex items-center justify-center p-6 transition-[left,right] duration-200 ease-out"
        style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 48px)" }}
        onClick={() => (onBack ?? onClose)()}
      >
        <div
          ref={sopDialog.ref}
          role="dialog"
          aria-modal="true"
          aria-label={taskName}
          /* The transition is dropped while a handle is held, or every pointer
             move would be animated against itself and the box would lag the
             cursor. */
          className={`relative flex gap-4 ${sopDialog.resizing ? "" : "transition-[width,height] duration-150 ease-out"}`}
          style={{ width: sopDialog.size.w, height: sopDialog.size.h, maxWidth: "100%", maxHeight: "100%" }}
          onClick={e => e.stopPropagation()}
        >
          {/* Eight edges and corners, 1.5-3.5px wide, so they sit above the
              body without ever stealing a click from it. */}
          {RESIZE_HANDLES.map(h => (
            <div
              key={h.dir}
              onPointerDown={e => sopDialog.start(e, h.dir)}
              className={`absolute z-30 ${h.className}`}
              aria-hidden
            />
          ))}
          {/* Main SOP Detail Sheet Modal */}
          <div className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl min-w-0">

            {/* ── Header — flat layout with Work Panel toggle button ── */}
            <PopupHeader navigation={<>                {isSubtask && (
                  <button
                    onClick={() => (onBack ?? onClose)()}
                    className="mb-1.5 inline-flex items-center gap-1 rounded-md border border-dark-border bg-dark-bg px-2 py-1 text-[10px] font-semibold text-dark-text3 transition-colors hover:border-indigo-500/40 hover:text-indigo-300"
                  >
                    <ChevronLeft size={12} /> Back to {taskName}
                  </button>
                )}
</>} crumbs={isSubtask ? `SOP Subtask - ${taskName}` : "SOP Task"} title={<h2 className="tm-ttl">{title}</h2>} review={{ kind: "sop_detail", label: "SOP details" }} status={<>                  <FreqPill often={row.often} />
                  {doneToday && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
                      <CheckCircle2 size={11} /> Done today
                    </span>
                  )}
</>} actions={<>
                {isSaved && (
                  <>


                    {/* Approve Action (Only if active) */}
                    {isActive && (
                      <>
                        {approvalStatus !== "APPROVED" ? (
                          <button
                            type="button"
                            disabled={!canUseFeature("detail_approve")}
                            onClick={async () => {
                              try {
                                if (!featureRef.current("detail_approve")) return;
                                await api.sop.approveTaskByKey({ sop_task_key: rowKey });
                                setApprovalStatus("APPROVED");
                                setTtSaveFeedback("SOP version approved successfully!");
                                setTimeout(() => setTtSaveFeedback(null), 4000);
                              } catch (e: any) {
                                alert(e.message || "Failed to approve SOP version");
                              }
                            }}
                            className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-700 shadow-sm transition-all"
                          >
                            ✓ Approve SOP
                          </button>
                        ) : null}
                      </>
                    )}
                  </>
                )}
                {/* Add a tool as a tab. A bare plus sitting with the other
                    header icons: it is a chrome action on the popup, the same
                    kind of thing as settings and close, so it belongs in that
                    cluster rather than as a labelled pill in the tab strip. */}
                <button
                  type="button"
                  disabled={!canManageTools}
                  onClick={() => { if (featureRef.current("detail_tools")) setIsAddTabModalOpen(true); }}
                  title="Add a tool as a new tab"
                  aria-label="Add a tool as a new tab"
                  className="rounded-md p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"
                >
                  <Plus size={18} />
                </button>

                {canConfigureDetailTabs && <>
                  <button ref={detailTabsButton} type="button" data-panel-trigger aria-expanded={showDetailTabs}
                    className={`tm-btn ghost sm ${showDetailTabs ? "on" : ""}`} onClick={() => setShowDetailTabs(open => !open)}>
                    <Layers size={14} />Tabs
                  </button>
                  {showDetailTabs && <TabsPanel api={{ ...detailLayout, layout: permittedDetailLayout, move: moveDetailSection }} onClose={closeDetailTabs} />}
                </>}

                {/* Add Components sits with the popup's other chrome, next to
                    the tool plus — both are "put something on this popup". */}
                {/* On EVERY tab, not just Overview — pushing a component is
                    something you decide while looking at it, and the control
                    that does it should be under your hand at that moment.

                    `tab` scopes the menu to the components of the tab you are
                    actually on. Overview passes none: it is a destination, not
                    a source, so from there the whole catalogue is offered. The
                    drawer's `checklist` tab is the registry's `activity`, so it
                    is mapped rather than hoped to match. */}
                <SopPushFilter
                  canEdit={canManageTools}
                  overview1Items={sopBoard.overview1}
                  overview2Items={sopBoard.overview2}
                  availableTabs={availableFieldTabs}
                  tab={pushMenuTab}
                  /* Overview offers the whole catalogue and is called "Add
                     Components"; a scoped tab offers its own pieces and is a
                     push. `pushMenuTab` is undefined exactly on Overview, so
                     it is the same test that decides the scope — the same
                     wording rule the Designer and the W List popup follow. */
                  label={pushMenuTab ? "Push to Overview" : "Add Components"}
                  onToggle={(surface, fieldId) => sopBoard.requestToggle(surface, fieldId)}
                />

                {/* Only shown once the box is genuinely the user's own. A
                    Reset offered on a size nobody changed is a button that
                    does nothing — and you have to press it to find that out. */}
                {sopDialog.customized && (
                  <button
                    type="button"
                    onClick={sopDialog.reset}
                    title="Reset the popup to its default size"
                    aria-label="Reset the popup to its default size"
                    className="rounded-md p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"
                  >
                    <Minimize2 size={18} />
                  </button>
                )}

                <button disabled={!canUseFeature("detail_settings")}
                  type="button"
                  onClick={() => { if (featureRef.current("detail_settings")) setShowSettings(prev => !prev); }}
                  className={`rounded-md p-1.5 transition-colors ${showSettings
                      ? "bg-indigo-600/25 text-indigo-300 border border-indigo-500/35"
                      : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text"
                    }`}
                  title="SOP settings & access control"
                >
                  <Settings size={18} />
                </button>

                <button onClick={onClose} className="rounded-md p-1.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text">
                  <X size={18} />
                </button>
</>} />

            {/* Collapsible settings / access control bar */}
            {showSettings && canUseFeature("detail_settings") && (
              <div className="flex shrink-0 items-center justify-between gap-4 border-b border-dark-border bg-dark-bg3/30 px-5 py-2.5 animate-in slide-in-from-top-1 duration-150">
                <div className="text-[11px] font-medium text-dark-text3">
                  Configure visibility and edit permissions for this SOP task:
                </div>
                <div className="flex items-center gap-1 rounded-lg border border-dark-border bg-dark-bg px-2 py-1">
                  <div className="flex items-center gap-1.5 px-1.5 text-[10px] font-bold uppercase tracking-wider text-dark-text3 border-r border-dark-border/60 pr-2.5">
                    <Users size={12} className="text-indigo-400" />
                    <span>{tab.toUpperCase()} ACCESS</span>
                  </div>

                  {/* Select Users Dropdown */}
                  <div className="relative w-[140px] shrink-0">
                    <button disabled={!canUseFeature("detail_settings")}
                      type="button"
                      onClick={() => setBulkAccessDropdownOpen(prev => !prev)}
                      className="flex h-7 w-full items-center justify-between gap-1 rounded-md border border-dark-border bg-dark-bg2 px-2 text-left text-[10px] font-medium text-dark-text hover:border-dark-border2"
                    >
                      <span className="truncate">
                        {selectedUserIds.length === 0
                          ? "Select users"
                          : selectedUserIds.length === 1
                            ? tabAccessUsers.find(u => u.id === selectedUserIds[0])?.name || "1 user"
                            : `${selectedUserIds.length} users selected`}
                      </span>
                      <ChevronDown size={12} className={`shrink-0 text-dark-text3 transition-transform ${bulkAccessDropdownOpen ? "rotate-180" : ""}`} />
                    </button>

                    {/* Popover Dropdown */}
                    {bulkAccessDropdownOpen && (
                      <div className="absolute right-0 top-full z-50 mt-1 w-80 rounded-xl border border-dark-border bg-dark-bg2 p-2 shadow-2xl animate-in fade-in zoom-in-95">
                        <div className="mb-1.5 flex items-center justify-between border-b border-dark-border/70 pb-1.5 px-1 text-[10px]">
                          <button disabled={!canUseFeature("detail_settings")}
                            type="button"
                            onClick={() => setSelectedUserIds(tabAccessUsers.map(u => u.id))}
                            className="font-bold text-indigo-400 hover:text-indigo-300"
                          >
                            Select all
                          </button>
                          <button disabled={!canUseFeature("detail_settings")}
                            type="button"
                            onClick={() => setSelectedUserIds([])}
                            className="font-bold text-red-400 hover:text-red-300"
                          >
                            Clear
                          </button>
                        </div>

                        <div className="custom-scrollbar max-h-56 space-y-1 overflow-y-auto pr-1">
                          {tabAccessUsers.map(user => {
                            const checked = selectedUserIds.includes(user.id);
                            const perm = currentSectionPermissions[user.id] || { can_view: true, can_edit: true };
                            return (
                              <button disabled={!canUseFeature("detail_settings")}
                                key={user.id}
                                type="button"
                                onClick={() => {
                                  setSelectedUserIds(prev =>
                                    prev.includes(user.id) ? prev.filter(id => id !== user.id) : [...prev, user.id]
                                  );
                                }}
                                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors ${checked ? "bg-indigo-500/20 text-indigo-100" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"
                                  }`}
                              >
                                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${checked ? "border-indigo-400 bg-indigo-500 text-white" : "border-dark-border bg-dark-bg text-transparent"
                                  }`}>
                                  {checked && <Check size={11} />}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-semibold">{user.name}</span>
                                  <span className="block truncate text-[9px] text-dark-text3">{user.email}</span>
                                </span>
                                <span className="flex shrink-0 items-center gap-1" onClick={e => e.stopPropagation()}>
                                  <button disabled={!canUseFeature("detail_settings")}
                                    type="button"
                                    onClick={() => updatePermissionsForSection(tab, prev => ({
                                      ...prev,
                                      [user.id]: { ...perm, can_view: !perm.can_view }
                                    }))}
                                    className={`flex h-6 w-6 items-center justify-center rounded border transition-colors ${perm.can_view ? "border-indigo-500/50 bg-indigo-500/25 text-indigo-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"
                                      }`}
                                    title={`${user.name} view`}
                                  >
                                    <Eye size={12} />
                                  </button>
                                  <button disabled={!canUseFeature("detail_settings")}
                                    type="button"
                                    onClick={() => updatePermissionsForSection(tab, prev => ({
                                      ...prev,
                                      [user.id]: { ...perm, can_edit: !perm.can_edit }
                                    }))}
                                    className={`flex h-6 w-6 items-center justify-center rounded border transition-colors ${perm.can_edit ? "border-emerald-500/50 bg-emerald-500/25 text-emerald-200" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"
                                      }`}
                                    title={`${user.name} edit`}
                                  >
                                    <Pencil size={12} />
                                  </button>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Eye (Bulk View Access) button */}
                  <button
                    type="button"
                    disabled={!canUseFeature("detail_settings") || (selectedUserIds.length === 0)}
                    onClick={() => {
                      updatePermissionsForSection(tab, prev => {
                        const next = { ...prev };
                        selectedUserIds.forEach(uid => {
                          next[uid] = { ...(next[uid] || { can_view: true, can_edit: true }), can_view: !bulkViewActive };
                        });
                        return next;
                      });
                      setBulkViewActive(!bulkViewActive);
                    }}
                    className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:opacity-40 ${bulkViewActive ? "border-indigo-500/50 bg-indigo-500/20 text-indigo-300" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"
                      }`}
                    title={`${tab.toUpperCase()} view access`}
                  >
                    <Eye size={12} />
                  </button>

                  {/* Pencil (Bulk Edit Access) button */}
                  <button
                    type="button"
                    disabled={!canUseFeature("detail_settings") || (selectedUserIds.length === 0)}
                    onClick={() => {
                      updatePermissionsForSection(tab, prev => {
                        const next = { ...prev };
                        selectedUserIds.forEach(uid => {
                          next[uid] = { ...(next[uid] || { can_view: true, can_edit: true }), can_edit: !bulkEditActive };
                        });
                        return next;
                      });
                      setBulkEditActive(!bulkEditActive);
                    }}
                    className={`flex h-7 w-7 items-center justify-center rounded-md border text-[10px] font-bold transition-colors disabled:opacity-40 ${bulkEditActive ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-300" : "border-dark-border bg-dark-bg text-dark-text3 hover:text-dark-text"
                      }`}
                    title={`${tab.toUpperCase()} edit access`}
                  >
                    <Pencil size={12} />
                  </button>

                  {/* Save button */}
                  <button disabled={!canUseFeature("detail_settings")}
                    type="button"
                    onClick={() => {
                      try {
                        if (!featureRef.current("detail_settings")) return;
                        localStorage.setItem(`sop_tab_access_${rowKey}`, JSON.stringify({
                          userPermissions,
                          sectionPermissions,
                          selectedUserIds,
                          updatedAt: new Date().toISOString()
                        }));
                      } catch (e) { }
                      setAccessSaved(true);
                      setTtSaveFeedback("Access permissions saved successfully!");
                      setTimeout(() => setAccessSaved(false), 3000);
                      setTimeout(() => setTtSaveFeedback(null), 4000);
                    }}
                    className="flex h-7 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 text-[10px] font-bold text-indigo-200 hover:bg-indigo-500/25 cursor-pointer disabled:opacity-40"
                  >
                    {accessSaved ? <Check size={12} className="text-emerald-300" /> : <Shield size={12} />}
                    <span>{accessSaved ? "Saved" : "Save"}</span>
                  </button>
                </div>
              </div>
            )}

            {ttSaveFeedback && (
              <div className="border-b border-emerald-500/30 bg-emerald-500/10 px-5 py-2 text-xs font-bold text-emerald-400">
                {ttSaveFeedback}
              </div>
            )}

            {/* ── Tab strip — same container + button styling as the product modal ── */}
            <div
              onDragOver={e => {
                /* `preventDefault` on dragover is what makes an element a valid
                   drop target at all — without it `drop` never fires. */
                if (!featureRef.current("detail_tools") || !isWidgetDrag(e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = Array.from(e.dataTransfer.types)
                  .some(t => t.toLowerCase() === "fromslot") ? "move" : "copy";
                if (!tabDropActive) setTabDropActive(true);
              }}
              onDragLeave={e => {
                /* Only clear when the pointer has actually left the strip, not
                   when it crosses onto a child — dragleave fires for both. */
                if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                setTabDropActive(false);
              }}
              onDrop={e => {
                if (!featureRef.current("detail_tools") || !isWidgetDrag(e)) return;
                e.preventDefault();
                setTabDropActive(false);
                const widgetId = e.dataTransfer.getData("widgetId");
                const def = widgetId ? REGISTRY_BY_ID[widgetId] : null;
                if (!def) return;
                /* A tool dragged off a gap is MOVED onto the strip, not copied —
                   without this it became a tab and stayed where it was, so one
                   drag produced two of the same tool. */
                const fromSlot = e.dataTransfer.getData("fromSlot");
                if (fromSlot) sopTools.remove(fromSlot, widgetId);
                setTab(sopToolTabs.addTab(def.id, def.label));
              }}
              className={`shrink-0 border-b px-5 py-3 flex items-center justify-between gap-3 transition-colors ${
                tabDropActive
                  ? "border-indigo-400 bg-indigo-50 dark:border-dark-accent dark:bg-dark-accent/10"
                  : "border-dark-border"
              }`}
            >
              <div role="tablist" aria-label="SOP sections" className="tm-e product-popup-tabs !border-b-0 !px-0">
                {[...detailTabs.map(({ id }): [string, string] => [id, SOP_DETAIL_TABS.blocks[id].label]), ...visibleTabs]
                  .map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={tab === key}
                      onClick={() => setTab(key)}
                      /* Drag a tool onto a tab and it opens, so a widget can be
                         carried across tabs in one gesture and dropped into
                         whichever gap the reader actually wants it in. The tab
                         is not a drop target itself — it only reveals its own
                         gaps, which are. */
                      onDragOver={e => {
                        if (!featureRef.current("detail_tools") || !isWidgetDrag(e)) return;
                        e.preventDefault();
                        if (tab !== key) setTab(key);
                      }}
                      className="cursor-pointer transition-colors duration-150"
                    >
                      {SOP_DETAIL_TABS.blocks[key as SopDetailTab]?.icon ?? <ProductTabIcon label={label} />}{label}
                    </button>
                  ))}
                {customTabs.map((ct) => (
                  <div
                    key={ct.id}
                    className={`group relative flex shrink-0 items-center border-b-2 text-xs transition-colors ${tab === ct.id ? "border-dark-accent font-medium text-dark-accent" : "border-transparent text-dark-text2 hover:text-dark-text"
                      }`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab === ct.id}
                      onClick={() => setTab(ct.id)}
                      className="inline-flex h-[38px] items-center gap-[7px] px-3"
                    >
                      <ProductTabIcon label={ct.label} />{ct.label}
                    </button>
                    {/* Asks first, like every tool — admin-only. */}
                    {sopToolTabs.canRemove && (
                      <button
                        type="button"
                        title="Delete this tool tab"
                        onClick={(e) => {
                          e.stopPropagation();
                          sopToolTabs.requestRemove(ct);
                        }}
                        className="mr-1.5 cursor-pointer rounded p-0.5 opacity-70 transition-all hover:bg-black/20 hover:opacity-100 text-current"
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Turn any tool into a tab of its own — the Task Tracker's feature,
                  which SOP had the modal and the state for but no way to reach:
                  nothing in the file called `setIsAddTabModalOpen(true)`, so the
                  whole path was unreachable. */}
              {tabDropActive && (
                <span className="pointer-events-none inline-flex shrink-0 items-center gap-1.5 rounded-full border border-indigo-300 bg-white px-3 py-1 text-[11px] font-bold text-indigo-700 dark:border-dark-accent/50 dark:bg-dark-bg2 dark:text-dark-accent">
                  Drop to add as a tab
                </span>
              )}
            </div>

            {/* ── Body ───────────────────────────────── */}
            <div key={`${tab}-${currentTabCanEdit}-${canUseLocalActivity}`} className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {!canViewSection(tab) ? <div className="p-5 text-sm text-dark-text3">No permitted detail tab.</div> : tab === "overview" ? (
                renderOverviewBoard("overview2")
              ) : (tab === "steps" || tab === "files" || tab === "tags") && detailTabs.some(item => item.id === tab) ? (
                <div className="tm-e min-h-0 flex-1 overflow-y-auto p-5">{renderDetailSection(tab)}</div>
              ) : tab === "asset" ? (
                <ToolDropArea className="flex-1 overflow-y-auto p-5" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  <div className="rounded-xl border border-dark-border bg-dark-bg p-5 space-y-6 shadow-xl">
                    {toolGap("asset_0")}

                    <SopInfoDetails
                      key={`${rowKey}-info-${canEditSection("asset")}`}
                      values={{ description: (row.description && row.description.trim()) || (customTask?.description && customTask.description.trim()) || "", owner: row.owner || "", spot_checker: row.spot_checker || (customTask?.created_by_name || ""), frequency: checklistFrequency,
                        escalation_owner: taskInformation[rowKey]?.escalation_owner ?? "" }}
                      escalationLabel={escalationDetailValue}
                      owners={Array.from(new Set([...ownerRoster, ...ownersOfRow(row.owner, ownerRoster), row.spot_checker, customTask?.created_by_name].filter(Boolean))) as string[]}
                      frequencies={OFTEN_OPTIONS as string[]}
                      canEdit={currentTabCanEdit}
                      saving={infoSaving}
                      onSave={patch => persistTaskInformation(rowKey, patch)}
                      between={toolGap("asset_1")}
                    />

                    {toolGap("asset_2")}

                    <div className="border-t border-dark-border/60" />

                    {/* 3. Resources Section */}
                    {renderResourcesSection(currentTabCanEdit)}

                    {toolGap("asset_3")}
                    {toolGap("asset_6")}
                  </div>
                </ToolDropArea>
              ) : tab === "freshdesk" ? (
                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                  <LazyPane label="freshdesk inbox"><FreshdeskInbox canEdit={currentTabCanEdit} /></LazyPane>
                </div>
              ) : tab === "sop" ? (
                <ToolDropArea className="flex-1 overflow-y-auto p-5" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  <div className="rounded-xl border border-dark-border bg-dark-bg p-5 shadow-xl">
                    {toolGap("sop_top")}
                    {renderSopSection(currentTabCanEdit)}
                    {toolGap("sop_bottom")}
                  </div>
                </ToolDropArea>
              ) : tab === "workflow" ? (
                /* The board was rendered bare, so this tab had no gap to drop a
                   tool into at all. It now sits in the same scrollable column
                   every other tab uses, with a landing strip above and below. */
                <ToolDropArea className="flex min-h-0 flex-1 flex-col overflow-y-auto" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  <div className="shrink-0 px-5 pt-3">{toolGap("workflow_top")}</div>
                  <div className="min-h-0 flex-1">
                    <WorkBoard
        canEdit={canUseFeature("workflow_actions") && canViewSection("workflow")}
        canReassign={canUseFeature("workflow_reassign") && canViewSection("workflow")}
                      taskName={taskName}
                      row={row}
                      subtasks={[]}
                      isSubtask={isSubtask}
                      busyKey={busyKey}
                      onSetStatus={onSetStatus}
                      onSetPriority={onSetPriority}
                    />
                  </div>
                  <div className="shrink-0 px-5 pb-3">{toolGap("workflow_bottom")}</div>
                </ToolDropArea>
              ) : tab === "returns_workspace" ? (
                <LazyPane label="returns workspace"><ReturnsWorkspace canEdit={canEditDashboard && currentTabCanEdit} /></LazyPane>
              ) : tab === "oos_workspace" ? (
                <Suspense fallback={<OosWorkspaceSkeleton frame />}><OosWorkspace canEdit={currentTabCanEdit} canSync={canUseFeature("refresh")} /></Suspense>
              ) : tab === "marketplace_workspace" ? (
                <Suspense fallback={<MarketplaceWorkspaceSkeleton frame />}><MarketplaceWorkspace canEdit={currentTabCanEdit} canSync={canUseFeature("refresh")} canVerify={operationsUser?.role === "admin" && currentTabCanEdit} /></Suspense>
              ) : tab === "checklist" ? (
                <ToolDropArea className="flex-1 overflow-y-auto p-5" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  {/* A flat, evenly spaced stack. The three sections are each
                      their own bordered surface, so the outer bordered card that
                      used to wrap them was a box around three boxes — it added a
                      frame and 20px of inset without separating anything. One
                      `space-y` now owns the rhythm, instead of each section
                      carrying its own margin and one tool gap carrying another. */}
                  <div className="space-y-5">
                    {toolGap("activity_top")}
                    {infoError && (
                      <p role="alert" className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">{infoError}</p>
                    )}
                    {infoSaving && (
                      <p role="status" className="inline-flex items-center gap-1.5 text-xs text-dark-text3">
                        <RefreshCw size={11} /> Saving task information...
                      </p>
                    )}
                    {renderChecklistSection()}
                    {toolGap("activity_analytics")}
                    {renderAnalyticsSection()}
                    {renderActivityLogTable()}
                    {toolGap("activity_bottom")}
                  </div>
                </ToolDropArea>
              ) : tab === "history" ? (
                <ToolDropArea className="flex-1 overflow-y-auto p-5" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  <div className="rounded-xl border border-dark-border bg-dark-bg p-5 shadow-xl">
                    {toolGap("history_top")}
                    {renderHistorySection()}
                    {toolGap("history_bottom")}
                  </div>
                </ToolDropArea>
              ) : tab === "resources" ? (
                <ToolDropArea className="flex-1 overflow-y-auto p-5" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  <div className="rounded-xl border border-dark-border bg-dark-bg p-5 shadow-xl">
                    {toolGap("resources_top")}
                    {renderResourcesSection(currentTabCanEdit)}
                    {toolGap("resources_bottom")}
                  </div>
                </ToolDropArea>
              ) : tab === "insight" ? (
                <ToolDropArea className="flex-1 overflow-y-auto p-5" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  <div className="rounded-xl border border-dark-border bg-dark-bg p-5 shadow-xl space-y-4">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-indigo-300">Insights & Metrics</div>
                    {toolGap("insight_top")}
                    {renderAnalyticsSection()}
                    {toolGap("insight_bottom")}
                  </div>
                </ToolDropArea>
              ) : tab === "notes" ? (
                <ToolDropArea className="flex-1 overflow-y-auto p-5" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  {toolGap("notes_top")}
                  {renderTaskNotesTab()}
                  {toolGap("notes_bottom")}
                </ToolDropArea>
              ) : tab.startsWith("custom_") ? (() => {
                const ct = customTabs.find(c => c.id === tab);
                const def = ct ? REGISTRY.find(w => w.id === ct.widgetId) : null;
                if (!def) return <div className="p-5 text-dark-text3">Custom Tab</div>;
                const WidgetBody = def.Body;
                return (
                  <ToolDropArea className="flex-1 overflow-y-auto p-5" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                    {toolGap(`custom_${ct?.id ?? "unknown"}_top`)}
                    <div className="rounded-xl border border-dark-border bg-dark-bg p-5 space-y-4 shadow-xl">
                      <div className="flex items-center justify-between border-b border-dark-border pb-3">
                        <h3 className="text-sm font-bold text-dark-text">{ct?.label}</h3>
                      </div>
                      <WidgetBody
                        settings={ct ? sopToolTabs.settingsFor(ct, def.defaults) : def.defaults}
                        data={panelData ?? { items: [], stages: [], connectionKey: "default_sop_tracker" }}
                        onSettingsChange={patch => { if (ct) sopToolTabs.patchSettings(ct, patch); }}
                      />
                    </div>
                    {toolGap(`custom_${ct?.id ?? "unknown"}_bottom`)}
                  </ToolDropArea>
                );
              })() : (
                /* Work tab - kanban board of subtasks by status */
                <ToolDropArea className="flex min-h-0 flex-1 flex-col overflow-y-auto" onAdd={addToolAt} onMoveSlot={moveToolTo}>
                  <div className="shrink-0 px-5 pt-3">{toolGap("work_top")}</div>
                  <div className="min-h-0 flex-1">
                    <WorkBoard
        canEdit={canUseFeature("workflow_actions") && canViewSection("workflow")}
        canReassign={canUseFeature("workflow_reassign") && canViewSection("workflow")}
                      taskName={taskName}
                      row={row}
                      subtasks={[]}
                      isSubtask={isSubtask}
                      busyKey={busyKey}
                      onSetStatus={onSetStatus}
                      onSetPriority={onSetPriority}
                    />
                  </div>
                  <div className="shrink-0 px-5 pb-3">{toolGap("work_bottom")}</div>
                </ToolDropArea>
              )}
            </div>
          </div>

          {csTicketDrill && canUseFeature("detail_tickets") && canViewSection("checklist") && (
            <div className="tdo-dialog-scrim fixed inset-0 z-[120] flex items-center justify-center bg-black/35 p-4" onClick={() => setCsTicketDrill(null)}>
              <div className="flex max-h-[78vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between border-b border-dark-border px-4 py-3">
                  <div>
                    <h3 className="text-sm font-semibold text-dark-text">Tickets resolved / closed on {csTicketDrill.day}</h3>
                    <p className="text-[11px] text-dark-text3">These add up to the FreshDesk number for that day.</p>
                  </div>
                  <button onClick={() => setCsTicketDrill(null)} className="rounded-md p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" title="Close"><X size={18} /></button>
                </div>
                <div className="flex-1 overflow-auto p-3">
                  {<PageLoadingBoundary loading={Boolean(csTicketDrill.loading)} compact skeleton={<PageSkeleton name="Support tickets" variant="detail" className="!min-h-0 !h-auto"><SkTable rows={4} rowHeight={40} columns={["Ticket","Subject","Status","Created","Resolved/Closed"].map((label, index) => ({ key: String(index), label, kind: "text" as const, width: "20.00%" }))} /></PageSkeleton>}>{(csTicketDrill.loading) ? null : (csTicketDrill.tickets.length === 0 ? (
                    <p className="py-8 text-center text-sm text-dark-text3">No tickets found for this day.</p>
                  ) : (
                    <ColorableTable id="SopPage-5"><table className="w-full text-xs">
                      <thead className="border-b border-dark-border text-[10px] uppercase text-dark-text3">
                        <tr>
                          <th className="px-2 py-2.5 text-left">Ticket</th>
                          <th className="px-2 py-2.5 text-left">Subject</th>
                          <th className="px-2 py-2.5 text-left">Status</th>
                          <th className="px-2 py-2.5 text-left">Created</th>
                          <th className="px-2 py-2.5 text-left">Resolved/Closed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {csTicketDrill.tickets.map(ticket => (
                          <tr key={ticket.id} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
                            <td className="whitespace-nowrap px-2 py-2 font-mono text-indigo-400">#{ticket.id}</td>
                            <td className="max-w-[280px] truncate px-2 py-2 text-dark-text2" title={ticket.subject}>{ticket.subject}</td>
                            <td className="whitespace-nowrap px-2 py-2 text-emerald-500">{ticket.status_label}</td>
                            <td className="whitespace-nowrap px-2 py-2 text-dark-text3">{ticket.created}</td>
                            <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{ticket.closed || ticket.resolved}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table></ColorableTable>
                  ))}</PageLoadingBoundary>}
                </div>
                <div className="border-t border-dark-border px-4 py-2.5 text-[11px] text-dark-text3">
                  <span className="font-medium text-dark-text">{csTicketDrill.count}</span> ticket{csTicketDrill.count === 1 ? "" : "s"} - verify any of these in FreshDesk by its number.
                </div>
              </div>
            </div>
          )}

          {/* Side-by-side Work Order Panel (matches Product section side panel) */}
          {isWorkPanelOpen && (
            <div className="w-[400px] shrink-0 flex flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl">
              <WorkOrderPanel
                itemId={taskName}
                itemType="sop"
                initialAssignee={row.owner}
                availableOwners={availableOwners}
                sopSubtasks={[]}
                initialDescription={buildSopTaskDescription(row)}
                titlePrefix="SOP Task: "
                onClose={() => { setWorkPanelClosed(true); setShowWorkPanel(false); }}
              />
            </div>
          )}
        </div>
      </div>

      {isAddTabModalOpen && canManageTools && (
        <AddComponentModal
          data={panelData ?? { items: [], stages: [], connectionKey: "default_sop_tracker" }}
          onAdd={(def) => {
            setTab(sopToolTabs.addTab(def.id, def.label));
            setIsAddTabModalOpen(false);
          }}
          onClose={() => setIsAddTabModalOpen(false)}
        />
      )}

      {lightboxEl}
    </>,
    document.body,
  );
}

function readStoredSopSheet(source: "listings" | "wholesale_cs"): SopSheetResponse | null {
  const key = source === "wholesale_cs" ? "sop.snapshot.wholesaleCs.v1" : "sop.snapshot.v1";
  try {
    const snap = JSON.parse(localStorage.getItem(key) || "null") as SopSheetResponse | null;
    if (snap && Array.isArray(snap.tasks)) return snap;
  } catch { /* a bad snapshot just means we wait for the network */ }
  return null;
}

export default function SopPage({ auth }: { auth?: {
  user?: (OperationsUser & { id?: number }) | null; sections?: SectionAccess | null;
  canView?: (s: string) => boolean; canEdit?: (s: string) => boolean;
} } = {}) {
  const { dashboards } = useDashboardMenu();
  const dashboard = dashboards.find(item => item.id === "sop");
  const effectiveAccess = useMemo(() => ({ ...auth?.sections?.sop,
    can_view: Boolean(auth?.canView?.("sop") || auth?.canView?.("tdo_sop")),
  }), [auth?.sections?.sop, auth?.sections?.tdo_sop, auth?.canView]);
  const canFeature = useCallback((name: string) => canUseDashboardFeature(
    dashboard, `can_feature_sop_${name}`, auth?.user?.role, effectiveAccess, dashboards,
  ), [dashboard, dashboards, auth?.user?.role, effectiveAccess]);
  const tabOn = useCallback((key: string) => isDashboardTabOn(dashboards, "sop", key), [dashboards]);
  const canEditDashboard = Boolean(auth?.canEdit?.("tdo_sop"));
  const canEditOperations = canEditOperationsWorkspace(auth?.canEdit);
  const canEdit = canEditDashboard && canFeature("edit_rows");
  const canCreate = canEditDashboard && canFeature("create_task");
  const canRefresh = canFeature("refresh");
  const canArrange = canFeature("arrange");
  const canColumns = canFeature("columns");
  const canUpdateStatus = canFeature("update_status");
  const canDetailFeature = useCallback((name: string) => {
    if (!canFeature(name)) return false;
    const visited = new Set<string>();
    let key: string | null | undefined = `can_feature_sop_${name}`;
    while (key) {
      if (visited.has(key) || !tabOn(key.replace(/^can_feature_sop_/, ""))) return false;
      visited.add(key);
      const feature = dashboard?.features?.find(item => item.key === key);
      if (!feature) return false;
      key = feature.parent_key;
    }
    return true;
  }, [canFeature, tabOn, dashboard]);
  const openingSheet = readStoredSopSheet("listings");
  const [storedData, setData] = useState<SopSheetResponse | null>(openingSheet);
  const [loadedSheetSource, setLoadedSheetSource] = useState<"listings" | "wholesale_cs" | undefined>(openingSheet ? "listings" : undefined);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* Its own key: a filter ticked here narrows this board, and must not follow
     the user to the Task Tracker and hide rows there by names this sheet uses. */
  const { layout, setLayout, saving } = usePanelLayout("sop.panel", canArrange, canFeature("tools"));
  const [isEditingLayout, setIsEditingLayout] = useState(false);
  const [draggedLibId, setDraggedLibId] = useState<string | null>(null);

  /* The SOP sheet is wide, so it opens with BOTH rails folded — the page is a
     spreadsheet first, and starting it with two panels eating ~260px of width
     is the wrong default for the thing people came to read. Runs once, on
     mount: it is a starting state, not a rule, so anyone can open either rail
     immediately afterwards and it stays open.

     `collapseSidebar` is Layout's own plain "fold now" request, deliberately
     NOT the `tdo:dialog-open` pair — that one is depth-counted and expects a
     matching close, which a page mount has no business emitting. */
  const foldedOnEntry = useRef(false);
  useEffect(() => {
    /* BUG THIS REPLACES: this used to dispatch `collapseToolPanel` to itself.
       Effects run in declaration order, and the listener for that event is
       registered by the effect BELOW — so the event fired before anything was
       listening and the tools rail never actually folded. The sidebar folded
       only because Layout mounts earlier and was already listening.

       The panel's own state is set directly instead. It is also keyed on
       `layout.open` rather than mount alone: `usePanelLayout` hydrates from
       localStorage and can then be overwritten by the server copy, which would
       otherwise re-open the rail a moment after we folded it. `foldedOnEntry`
       makes it strictly once, so the reader can open the rail straight after
       and it stays open. */
    if (foldedOnEntry.current) return;
    if (!layout.open) { foldedOnEntry.current = true; return; }
    foldedOnEntry.current = true;
    setLayout(l => ({ ...l, open: false }));
  }, [layout.open, setLayout]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("collapseSidebar"));
  }, []);

  /* Both halves of the contract. SOP listened for `openToolPanel` but never for
     `collapseToolPanel`, so the rail could be opened by an event and then never
     folded by one — the asymmetry is why a task popup could not tuck it away.
     Designer, W List and Task Tracker all register the pair; SOP now matches. */
  useEffect(() => {
    const open = () => setLayout((l) => (l.open ? l : { ...l, open: true }));
    const collapse = () => setLayout((l) => (l.open ? { ...l, open: false } : l));
    window.addEventListener("openToolPanel", open);
    window.addEventListener("collapseToolPanel", collapse);
    return () => {
      window.removeEventListener("openToolPanel", open);
      window.removeEventListener("collapseToolPanel", collapse);
    };
  }, [setLayout]);

  const addWidget = useCallback(
    (def: WidgetDef, atIndex?: number, settings?: WidgetInstance["settings"], title?: string) => {
      if (!canArrange) return;
      const instance: WidgetInstance = { uid: uid(), id: def.id, settings: { ...def.defaults, ...settings }, title };
      setLayout((l) => {
        const items = [...l.items];
        items.splice(typeof atIndex === "number" ? Math.max(0, Math.min(atIndex, items.length)) : items.length, 0, instance);
        return { ...l, open: true, items };
      });
    },
    [setLayout, canArrange],
  );

  const { search: routeSearch } = useLocation();
  const routeTab = new URLSearchParams(routeSearch).get("tab");
  const [requestedTab, setTab] = useState<SopTab>(() => {
    return routeTab === "main" || routeTab === "new_overview" ? routeTab : "overview";
  });
  const configuredMainTabs = ([["overview", "Overview", "overview"], ["new_overview", "New Overview", "new_overview"], ["main", "Main", "main"], ["connectionSheet", "Connection Sheet", "connection_sheet"], ["connection", "Connection", "connection"]] as const)
    .filter(([, , key]) => canFeature(key) && tabOn(key));

  const [mainVisited, setMainVisited] = useState(false);
  const [mainFiltersTarget, setMainFiltersTarget] = useState<HTMLDivElement | null>(null);
  const [mainActionsTarget, setMainActionsTarget] = useState<HTMLDivElement | null>(null);
  const [newOverviewVisited, setNewOverviewVisited] = useState(false);
  const [newOverviewFiltersTarget, setNewOverviewFiltersTarget] = useState<HTMLDivElement | null>(null);
  const [newOverviewActionsTarget, setNewOverviewActionsTarget] = useState<HTMLDivElement | null>(null);

  const [requestedTdoDepartment, setSelectedTdoDepartment] = useState("");
  /* Overview lands on All Departments, and clicking the Overview tab returns
     there. It used to open the Production Sheet instead — a view that was not
     in the department strip at all, so the strip showed nothing selected and
     Overview appeared to open something unrelated to it. */
  const [requestedShowTdo, setShowTdoSopOverview] = useState(true);
  /* The First Overview department tab. A fourth, exclusive view of the Overview
     tab alongside the SOP sheet, the department tracker and the production
     sheet — hence its own flag rather than another meaning overloaded onto the
     two existing booleans. */
  const [requestedShowFirst, setShowFirstOverview] = useState(false);
  const [requestedShowCustom, setShowCustomTasks] = useState(false);
  const [requestedSopSource, setSopSource] = useState<"listings" | "wholesale_cs">("listings");
  const departmentKey = (department: string) => `dept_${department.toLowerCase().replaceAll(" ", "_")}`;
  const sourceChoices = [
    { key: "all_departments", label: "All Departments", department: "" },
    { key: "listings", label: "Listings", department: "" },
    ...SOP_TDO_DEPARTMENTS.flatMap(department => [
      { key: departmentKey(department), label: department, department },
      ...(department === "Customer Service" ? [{ key: "wholesale_cs", label: "Wholesale Customer Service", department: "" }] : []),
    ]),
    { key: "first_overview", label: "First Overview", department: "" },
    { key: "custom_tasks", label: "Custom Task", department: "" },
  ].filter(source => canFeature("overview") && tabOn("overview") && canFeature(source.key) && tabOn(source.key));
  const requestedSource = requestedShowCustom ? "custom_tasks" : requestedShowFirst ? "first_overview"
    : requestedShowTdo ? requestedTdoDepartment ? departmentKey(requestedTdoDepartment) : "all_departments" : requestedSopSource;
  const selectedSource = sourceChoices.find(source => source.key === requestedSource) ?? sourceChoices[0];
  const sourceKey = selectedSource?.key;
  const selectedTdoDepartment = selectedSource?.department || "";
  const showTdoSopOverview = sourceKey === "all_departments" || Boolean(sourceKey?.startsWith("dept_"));
  const showFirstOverview = sourceKey === "first_overview";
  const showCustomTasks = sourceKey === "custom_tasks";
  const sopSource = sourceKey === "wholesale_cs" ? "wholesale_cs" : "listings";
  const selectSource = (key: string) => {
    const next = sourceChoices.find(source => source.key === key);
    if (!next) return;
    setSearch(""); // search is per tab: a new source starts with an empty search box
    setSelectedTdoDepartment(next.department);
    setShowTdoSopOverview(key === "all_departments" || key.startsWith("dept_"));
    setShowFirstOverview(key === "first_overview");
    setShowCustomTasks(key === "custom_tasks");
    setSopSource(key === "wholesale_cs" ? "wholesale_cs" : "listings");
  };
  const trackerTabs = sourceChoices.some(source => source.key === "all_departments" || source.department)
    ? TRACKER_TABS.filter(([key]) => key !== "employeeRanking" || auth?.user?.role === "admin") : [];
  const mainTabs = [...configuredMainTabs, ...trackerTabs];
  const tab = mainTabs.some(([key]) => key === requestedTab) ? requestedTab : mainTabs[0]?.[0];
  const trackerTab = trackerTabs.find(([key]) => key === tab)?.[0];
  const isLibraryTab = tab === "main" || tab === "new_overview";
  const selectMainTab = (key: SopTab) => {
    setTab(key);
    if (key === "overview" && sourceChoices[0]) selectSource(sourceChoices[0].key);
  };
  const tabsInPanel = useWorkspaceSubtabs(mainTabs.flatMap(([key, label]) =>
    key === "overview" && sourceChoices.length ? sourceChoices.map(source => ({ key: source.key, label: source.label })) : [{ key, label }]),
    tab === "overview" ? sourceKey ?? tab : tab, key => {
      if (sourceChoices.some(source => source.key === key)) {
        setTab("overview");
        selectSource(key);
      } else selectMainTab(key as SopTab);
    });
  useEffect(() => {
    if (routeTab === null || routeTab === "overview") {
      setTab("overview");
      setSelectedTdoDepartment("");
      setShowTdoSopOverview(true);
      setShowFirstOverview(false);
      setShowCustomTasks(false);
    }
  }, [routeTab]);
  useEffect(() => { if (tab === "main") setMainVisited(true); }, [tab]);
  useEffect(() => { if (tab === "new_overview") setNewOverviewVisited(true); }, [tab]);
  const canReadSheet = tab === "overview" && (sourceKey === "listings" || sourceKey === "wholesale_cs" || sourceKey === "first_overview");
  const data = canReadSheet && loadedSheetSource === sopSource ? storedData : null;
  const canUseOverview = tab === "overview" && Boolean(sourceKey);
  const canOpenDetails = canUseOverview && canFeature("details");
  const canWorkflowActions = canDetailFeature("workflow_actions");
  const pageAccessRef = useRef({ canUseOverview, canReadSheet, canRefresh, canOpenDetails, canEdit, canCreate, canUpdateStatus, canColumns, canWorkflowActions, sourceKey });
  pageAccessRef.current = { canUseOverview, canReadSheet, canRefresh, canOpenDetails, canEdit, canCreate, canUpdateStatus, canColumns, canWorkflowActions, sourceKey };
  useEffect(() => {
    pageAccessRef.current = { canUseOverview, canReadSheet, canRefresh, canOpenDetails, canEdit, canCreate, canUpdateStatus, canColumns, canWorkflowActions, sourceKey };
    return () => {
      pageAccessRef.current = { ...pageAccessRef.current, canUseOverview: false, canReadSheet: false, canRefresh: false, canOpenDetails: false, canEdit: false, canCreate: false, canUpdateStatus: false, canColumns: false, canWorkflowActions: false };
    };
  }, []);
  useEffect(() => { if (tab && tab !== requestedTab) setTab(tab); }, [tab, requestedTab]);
  useEffect(() => { if (sourceKey && sourceKey !== requestedSource) selectSource(sourceKey); }, [sourceKey, requestedSource]);
  const [createWorkflow, setCreateWorkflow] = useState<TaskWorkflow>("hourly");

  /* Every department's tasks, for the First Overview picker. Loaded only once
     that tab is actually opened — the tracker is a whole Google Sheet and the
     rest of this dashboard never needs it — and then kept, so switching tabs
     does not re-fetch it. */
  const linkedWorkspace = useMemo(() => readOperationsLink(window.location.search), []);
  const trackerCatalog = useTrackerTaskCatalog(showFirstOverview || Boolean(linkedWorkspace && canOpenDetails));
  /* Which task the First Overview canvas is about, remembered per user the same
     way every other board preference is. A canvas of task cards with no named
     task is a canvas nobody can trust. */
  const [firstOverviewTask, setFirstOverviewTask] = useState<string>(() => {
    try { return localStorage.getItem("tdo.sop.firstOverviewTask") || ""; } catch { return ""; }
  });
  useEffect(() => {
    try { localStorage.setItem("tdo.sop.firstOverviewTask", firstOverviewTask); } catch { /* private mode */ }
  }, [firstOverviewTask]);
  const [externalSopDetail, setExternalSopDetail] = useState<SopTask | null>(null);
  const { search, setSearch, grouped } = useTeamSearch();
  // Search is per tab: clear it whenever the SOP tab changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setSearch(""); }, [tab]);
  const [ownerFilter, setOwnerFilter] = useState("");
  const [doerFilter, setDoerFilter] = useState("");
  const [freqFilter, setFreqFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [trackerFilters, setTrackerFilters] = useState<{ owners: string[]; doers: string[]; departments: string[]; frequencies: string[] }>({ owners: [], doers: [], departments: [], frequencies: [] });


  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<"All" | "in_progress" | "done" | "pending">("All");
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [openSubtask, setOpenSubtask] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [localPriorities, setLocalPriorities] = useState<Record<string, string>>(() => {
    try {
      const saved = localStorage.getItem("sop.localPriorities");
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const setTaskPriority = useCallback((task: string, subtask: string, priority: string) => {
    const access = pageAccessRef.current;
    if (!access.canUseOverview || access.sourceKey !== sourceKey || (!access.canEdit && !access.canWorkflowActions)) return;
    const key = `${task}|${subtask}`;
    setLocalPriorities(prev => {
      const next = { ...prev, [key]: priority };
      try { localStorage.setItem("sop.localPriorities", JSON.stringify(next)); } catch { }
      return next;
    });
    setData(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        tasks: prev.tasks.map(t => {
          if (t.task !== task) return t;
          if (!subtask) return { ...t, priority };
          return {
            ...t,
            subtasks: (t.subtasks || []).map(s => s.subtask === subtask ? { ...s, priority } : s)
          };
        })
      };
    });
  }, [sourceKey]);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [customDetail, setCustomDetail] = useState<CustomTask | null>(null);
  const [productionSheetRefreshKey, setProductionSheetRefreshKey] = useState(0);
  const [directoryUserNames, setDirectoryUserNames] = useState<string[]>([]);
  useEffect(() => {
    // The department tracker has its own assignee list. This directory is only
    // for the listings sheet and an open task, so All Departments does not
    // pay for it on every visit.
    const needDirectory = !showTdoSopOverview || showFirstOverview || showCustomTasks || Boolean(openTask || externalSopDetail || customDetail);
    if (!needDirectory) return;
    let cancelled = false;
    api.workOrders.assignees()
      .then(users => {
        if (!cancelled && Array.isArray(users)) {
          setDirectoryUserNames(users.map(u => String((u as any).name || u.username || u.email || "")).filter(Boolean));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [showTdoSopOverview, showFirstOverview, showCustomTasks, openTask, externalSopDetail, customDetail]);
  const wholesaleCreated = useDepartmentTasks("Wholesale Customer Service", tab === "overview" && sopSource === "wholesale_cs" && !showTdoSopOverview && !showCustomTasks && !showFirstOverview, productionSheetRefreshKey);
  const wholesaleTasks = useMemo(() => filterDepartmentTasks(wholesaleCreated.tasks, { owner: ownerFilter, frequency: freqFilter, search, priority: priorityFilter, status: statusFilter }), [wholesaleCreated.tasks, ownerFilter, freqFilter, search, priorityFilter, statusFilter]);
  const ownerRoster = useMemo(() => splitOwnerNames(showTdoSopOverview ? trackerFilters.owners : [...(data?.owners ?? []), ...wholesaleCreated.tasks.flatMap(task => task.assignees.map(person => person.name)), ...directoryUserNames]), [showTdoSopOverview, trackerFilters.owners, data, wholesaleCreated.tasks, directoryUserNames]);
  const sectionFrequencies = useMemo(() => showTdoSopOverview ? trackerFilters.frequencies : [...new Set([...(data?.frequencies ?? []), ...wholesaleCreated.tasks.map(taskFrequency)])].sort(), [showTdoSopOverview, trackerFilters.frequencies, data, wholesaleCreated.tasks]);
  useEffect(() => {
    if (ownerFilter && !ownerRoster.includes(ownerFilter)) setOwnerFilter("");
    if (freqFilter && !sectionFrequencies.includes(freqFilter)) setFreqFilter("");
    if (doerFilter && (!showTdoSopOverview || !trackerFilters.doers.includes(doerFilter))) setDoerFilter("");
  }, [ownerRoster, sectionFrequencies, showTdoSopOverview, trackerFilters.doers, ownerFilter, freqFilter, doerFilter]);
  const taskMetaQuery = useGetTaskMetaQuery(showCreateModal);
  const taskTrackerMeta = taskMetaQuery.data;
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const columnMenuRef = useRef<HTMLDivElement | null>(null);
  const [visibleColumns, setVisibleColumns] = useState<Record<SopColumnKey, boolean>>(() => {
    try {
      const saved = localStorage.getItem("sop.visibleColumns");
      const parsed = saved ? JSON.parse(saved) : null;
      return parsed ? { ...DEFAULT_SOP_COLUMNS, ...parsed } : DEFAULT_SOP_COLUMNS;
    } catch {
      return DEFAULT_SOP_COLUMNS;
    }
  });
  const [columnPrefsLoaded, setColumnPrefsLoaded] = useState(false);
  const columnSaveTimer = useRef<number | null>(null);

  const isColumnVisible = (key: SopColumnKey) => visibleColumns[key] !== false;

  const toggleColumn = (key: SopColumnKey) => {
    if (!pageAccessRef.current.canColumns) return;
    setVisibleColumns(prev => {
      const nowVisible = prev[key] !== false;
      // Never let the operator hide every data column.
      if (nowVisible && SOP_COLUMNS.filter(c => prev[c.key] !== false).length <= 1) return prev;
      return { ...prev, [key]: !nowVisible };
    });
  };

  // Server-side preference wins on first load, then local edits sync back.
  useEffect(() => {
    if (!canColumns || !canReadSheet) return;
    let cancelled = false;
    api.getPreference<Partial<Record<SopColumnKey, boolean>>>(SOP_COLUMNS_PREF_KEY)
      .then(res => {
        if (cancelled || !res?.value) return;
        setVisibleColumns(prev => ({ ...prev, ...res.value }));
      })
      .catch(err => console.warn("Failed to load SOP column preference", err))
      .finally(() => { if (!cancelled) setColumnPrefsLoaded(true); });
    return () => { cancelled = true; };
  }, [canColumns, canReadSheet]);

  useEffect(() => {
    if (!canColumns) return;
    localStorage.setItem("sop.visibleColumns", JSON.stringify(visibleColumns));
    if (!columnPrefsLoaded) return;
    if (columnSaveTimer.current) window.clearTimeout(columnSaveTimer.current);
    columnSaveTimer.current = window.setTimeout(() => {
      if (!pageAccessRef.current.canColumns) return;
      api.setPreference(SOP_COLUMNS_PREF_KEY, visibleColumns)
        .catch(err => console.warn("Failed to save SOP column preference", err));
    }, 350);
    return () => { if (columnSaveTimer.current) window.clearTimeout(columnSaveTimer.current); };
  }, [visibleColumns, columnPrefsLoaded, canColumns]);

  useEffect(() => {
    if (!columnMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (columnMenuRef.current && !columnMenuRef.current.contains(e.target as Node)) {
        setColumnMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [columnMenuOpen]);

  /* Which sheet tab this table is showing. Both sources return the SAME
     response shape, so everything below — the table, the row popup, the tools
     and the drag-and-drop board — renders either one with no branching. */

  // Stale-while-revalidate: a bumpable version guards against reading a snapshot
  // whose shape predates a code change. Keyed per SOURCE as well, or switching
  // tabs would repaint the other sheet's rows from cache for a frame.
  const SNAP_KEY = sopSource === "wholesale_cs" ? "sop.snapshot.wholesaleCs.v1" : "sop.snapshot.v1";
  const loadVersion = useRef(0);

  const load = useCallback(async (opts?: { refresh?: boolean; background?: boolean }) => {
    const { refresh, background } = opts ?? {};
    const access = pageAccessRef.current;
    if (!access.canReadSheet || access.sourceKey !== sourceKey || (refresh && !access.canRefresh)) return;
    const version = ++loadVersion.current;
    if (refresh) setRefreshing(true);
    else if (!background) setLoading(true);
    try {
      const args = refresh ? { refresh: true } : undefined;
      const res = sopSource === "wholesale_cs"
        ? await api.getWholesaleCsSheet(args)
        : await api.getSopSheet(args);
      if (version !== loadVersion.current || !pageAccessRef.current.canReadSheet || pageAccessRef.current.sourceKey !== sourceKey) return;
      setLoadedSheetSource(sopSource);
      setData(res);
      setError(null);
      try { localStorage.setItem(SNAP_KEY, JSON.stringify(res)); } catch { /* quota */ }
    } catch (e: any) {
      if (version === loadVersion.current) setError(e?.message || "Failed to load the SOP sheet");
    } finally {
      if (version === loadVersion.current) { setLoading(false); setRefreshing(false); }
    }
  }, [sopSource, SNAP_KEY, canReadSheet, canRefresh, sourceKey]);

  // Paint the last saved sheet immediately, including yesterday's copy, and
  // revalidate behind it. The page used to stay on the full skeleton until
  // Google answered.
  useEffect(() => {
    if (!canReadSheet) { loadVersion.current++; setLoading(false); setRefreshing(false); return; }
    let hadSnapshot = false;
    try {
      const snap = readStoredSopSheet(sopSource);
      if (snap) {
        setLoadedSheetSource(sopSource);
        setData(snap);
        setLoading(false);
        hadSnapshot = true;
      }
    } catch { /* ignore bad snapshot */ }
    if (!hadSnapshot) setLoading(true);
    load({ background: hadSnapshot });
    return () => { loadVersion.current++; };
  }, [load, canReadSheet, sopSource]);

  const tasks = useMemo(() => {
    const rawTasks = data?.tasks ?? [];
    return rawTasks.map(t => {
      const tPriority = localPriorities[`${t.task}|`] || t.priority || "medium";
      return {
        ...t,
        priority: tPriority,
        subtasks: (t.subtasks || []).map(s => ({
          ...s,
          priority: localPriorities[`${t.task}|${s.subtask}`] || s.priority || tPriority || "medium"
        }))
      };
    });
  }, [data, localPriorities]);

  /* The panel sits beside this board, so it reads this board — not the designer
     pipeline it used to fetch on its own, whose owners and statuses belong to a
     different sheet entirely. Built from every task, not the filtered set: the
     panel describes the board, and a filter narrowing its own source would make
     the counts chase themselves. */
  const sopPanelData = useMemo(
    () => ({
      items: sopRowsToPanelItems(
        tasks.map(t => ({
          sheet_row: t.sheet_row,
          task: t.task,
          owner: t.owner,
          priority: t.priority,
          statusKey: statusOf(t),
        })),
      ),
      stages: [],
      connectionKey: "default_sop_tracker",
    }),
    [tasks],
  );

  const panelFilter = useMemo(() => buildPanelFilter(layout.items, []), [layout.items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter(t => {
      /* The panel's filter widgets, read through the same adapter that fed the
         panel, so a value ticked there means the same row here. */
      if (panelFilter.active) {
        const [asPanelItem] = sopRowsToPanelItems([{
          sheet_row: t.sheet_row,
          task: t.task,
          owner: t.owner,
          priority: t.priority,
          statusKey: statusOf(t),
        }]);
        if (!panelFilter.test(asPanelItem)) return false;
      }
      // A row whose Owner cell reads "Shy Edmund" belongs to BOTH of them, so
      // an exact string match would have hidden it from either filter.
      if (ownerFilter && !ownersOfRow(t.owner, ownerRoster).some(o => o === ownerFilter)) return false;
      if (freqFilter && t.often !== freqFilter) return false;
      if (priorityFilter) {
        const norm = (v: string) => (v || "medium").toLowerCase();
        const parentP = norm(t.priority);
        const matchesSub = t.subtasks.some(s => norm(s.priority || t.priority) === priorityFilter);
        if (parentP !== priorityFilter && !matchesSub) return false;
      }

      if (statusFilter !== "All") {
        const parentStatus = statusOf(t);
        if (statusFilter === "done" && parentStatus !== "done") return false;
        if (statusFilter === "in_progress" && parentStatus !== "in_progress") return false;
        if (statusFilter === "pending" && parentStatus !== "open" && parentStatus !== "on_hold") return false;
      }

      if (!q) return true;
      const haystack = [t.task, t.description, t.owner, t.spot_checker, t.next_step,
      ...t.subtasks.flatMap(s => [s.subtask, s.description, s.owner])];
      return haystack.some(v => (v || "").toLowerCase().includes(q));
    });
  }, [tasks, search, ownerFilter, freqFilter, statusFilter, priorityFilter, panelFilter, ownerRoster]);

  // Length column carries no data in the sheet today — hide it unless some row fills it in.
  const hasLength = useMemo(
    () => tasks.some(t => t.length || t.subtasks.some(s => s.length)) || wholesaleCreated.tasks.some(task => task.workflow === "hourly"),
    [tasks, wholesaleCreated.tasks]
  );

  const dailyStats = useMemo(() => {
    let total = 0, done = 0, inProgress = 0;
    for (const t of tasks) {
      for (const row of [t, ...t.subtasks] as (SopTask | SopSubtask)[]) {
        if (!row.daily || !row.status) continue;
        total++;
        if (row.status.status === "done") done++;
        else if (row.status.status === "in_progress") inProgress++;
      }
    }
    return { total, done, inProgress, pending: total - done - inProgress };
  }, [tasks]);

  const toggleExpand = (name: string) =>
    setExpanded(prev => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });

  /** Optimistic status change — the row flips immediately, reverts if the API rejects. */
  const setStatus = useCallback(async (task: string, subtask: string, status: SopStatus) => {
    const access = pageAccessRef.current;
    if (!access.canUpdateStatus || !access.canUseOverview || access.sourceKey !== sourceKey) return;
    const key = `${task}|${subtask}`;
    setBusyKey(key);
    const prevStatus = (() => {
      const t = data?.tasks.find(t => t.task === task);
      const row = subtask ? t?.subtasks.find(s => s.subtask === subtask) : t;
      return row?.status?.status ?? "open";
    })();
    const apply = (value: SopStatus) => setData(prev => prev && {
      ...prev,
      tasks: prev.tasks.map(t => {
        if (t.task !== task) return t;
        /* Creates the status when there is none. It used to return `st`
           untouched if the row had never been seeded, so choosing a status on a
           Weekly / As Needed / Wholesale row changed nothing on screen even
           though the server now accepts it. */
        const patch = (st: any) => ({ ...(st || {}), status: value, done: value === "done" });
        if (!subtask) return { ...t, status: patch(t.status) };
        return { ...t, subtasks: t.subtasks.map(s => s.subtask === subtask ? { ...s, status: patch(s.status) } : s) };
      }),
    });

    apply(status);
    try {
      await api.setSopDailyStatus({ task, subtask, status, date: data?.date });
    } catch (e: any) {
      if (pageAccessRef.current.sourceKey !== sourceKey || !pageAccessRef.current.canReadSheet) return;
      apply(prevStatus);
      setError(e?.message || "Could not save that status");
    } finally {
      setBusyKey(null);
    }
  }, [data, sourceKey]);

  /** Optimistic Owner/Often edit — writes the cell back to the sheet. */
  /* On Listings a top-level task's name is column A; every Wholesale Customer
     Service row is "subtask"-shaped, so its name is column B. The client knows
     which it is showing, so it names the field instead of the server guessing. */
  const taskField: "task" | "subtask" = sopSource === "wholesale_cs" ? "subtask" : "task";

  const editCell = useCallback(async (sheetRow: number, field: "task" | "subtask" | "description" | "owner" | "spot_checker" | "often", value: string) => {
    const access = pageAccessRef.current;
    if (!access.canEdit || !access.canReadSheet || access.sourceKey !== sourceKey) return;
    const key = `cell:${sheetRow}:${field}`;
    setBusyKey(key);
    const prevData = data;
    setData(prev => prev && {
      ...prev,
      tasks: prev.tasks.map(t => {
        if (t.sheet_row === sheetRow) return { ...t, [field]: value };
        return { ...t, subtasks: t.subtasks.map(s => s.sheet_row === sheetRow ? { ...s, [field]: value } : s) };
      }),
    });
    try {
      /* The tab travels with the edit: Wholesale Customer Service rows live on
         the Wholesale tab, and writing them into Listings would overwrite
         unrelated rows that happen to share a row number. */
      await api.setSopCell({
        sheet_row: sheetRow, field, value,
        tab: sopSource === "wholesale_cs" ? "Wholesale" : undefined,
      });
    } catch (e: any) {
      if (pageAccessRef.current.sourceKey !== sourceKey || !pageAccessRef.current.canReadSheet) return;
      setData(prevData);
      setError(e?.message || "Could not save that change");
    } finally {
      setBusyKey(null);
    }
  }, [data, sopSource, sourceKey]);

  const activeTask = openTask ? tasks.find(t => t.task === openTask) ?? null : null;
  const activeSubtask = activeTask && openSubtask
    ? activeTask.subtasks.find(s => s.subtask === openSubtask) ?? null
    : null;
  const drawerTask = externalSopDetail ?? activeTask;
  const drawerRow = externalSopDetail ?? (activeSubtask ?? activeTask);
  // Owner options for inline editing: every distinct owner seen on the sheet.
  /* The task the First Overview canvas is bound to. Falls back to the first
     task in the sheet, so the tab is never a dead end on a fresh account that
     has not chosen one yet. */
  /* Both sources, one picker. A stored choice carrying a department is a
     Responsibility Tracker task (Customer Service, Content, Finance, …); one
     without is a task from the SOP sheet, which is what every selection saved
     before departments existed looks like — so those keep resolving unchanged.
     Falls back to the first sheet task, so the tab is never a dead end on a
     fresh account that has not chosen one yet. */
  const firstOverviewSubject = useMemo(
    () => findTaskChoice(firstOverviewTask, tasks, trackerCatalog.groups) ?? tasks[0] ?? null,
    [tasks, firstOverviewTask, trackerCatalog.groups],
  );

  /* Split, and always including the known team. A sheet tab whose Owner column
     is still empty — Wholesale Customer Service is exactly that — would
     otherwise offer an empty dropdown, so there would be no way to fill it in
     from the dashboard at all. */
  const ownerEditOptions = useMemo(
    () => splitOwnerNames([
      ...(data?.owners ?? []),
      ...tasks.flatMap(t => [t.owner, ...t.subtasks.map(s => s.owner)]),
      ...directoryUserNames,
      ...KNOWN_PEOPLE,
    ].filter(Boolean) as string[]),
    [data?.owners, tasks, directoryUserNames]
  );

  const showCol = (key: SopColumnKey) => isColumnVisible(key) && (key !== "length" || hasLength);
  const colCount = 1 + SOP_COLUMNS.filter(c => showCol(c.key)).length;
  const createdColumnMap: Record<SopColumnKey, DepartmentTaskColumn> = { task: "task", description: "description", owner: "owner", spot_checker: "empty", often: "frequency", length: "hours", next_step: "empty", today: "status", priority: "priority" };
  const createdColumns: DepartmentTaskColumn[] = ["task", ...SOP_COLUMNS.filter(column => showCol(column.key)).map(column => createdColumnMap[column.key])];

  const closeDrawer = useCallback(() => { setOpenTask(null); setOpenSubtask(null); setExternalSopDetail(null); setCustomDetail(null); }, []);
  const drawerSourceRef = useRef<string | undefined>(undefined);
  const openSheetTask = (task: string, subtask: string | null = null) => {
    if (!pageAccessRef.current.canOpenDetails || pageAccessRef.current.sourceKey !== sourceKey) return;
    drawerSourceRef.current = sourceKey;
    setOpenTask(task); setOpenSubtask(subtask);
  };
  const openExternalTask = (task: SopTask) => {
    if (!pageAccessRef.current.canOpenDetails || pageAccessRef.current.sourceKey !== sourceKey) return;
    drawerSourceRef.current = sourceKey;
    setExternalSopDetail(task);
  };
  const openedWorkspaceLink = useRef(false);
  useEffect(() => {
    if (openedWorkspaceLink.current || !linkedWorkspace || !canOpenDetails || !canViewOperationsWorkspace(linkedWorkspace.section, canDetailFeature, auth?.user)) return;
    const department = linkedWorkspace.section === "oos_workspace" ? "Customer Service" : "Marketplaces";
    const task = trackerCatalog.groups.find(group => group.department === department)?.tasks.find(item =>
      linkedWorkspace.section === "oos_workspace" ? isOutOfStockTask(item.task) : item.task === "Marketplace health checks");
    if (!task) return;
    openedWorkspaceLink.current = true;
    drawerSourceRef.current = sourceKey;
    setExternalSopDetail(task);
  }, [linkedWorkspace, canOpenDetails, canDetailFeature, trackerCatalog.groups, sourceKey, auth?.user]);
  useEffect(() => {
    if (!canOpenDetails || (drawerSourceRef.current && drawerSourceRef.current !== sourceKey)) closeDrawer();
    if (!canCreate) setShowCreateModal(false);
    if (!canColumns) setColumnMenuOpen(false);
    if (!canArrange) setIsEditingLayout(false);
  }, [canOpenDetails, sourceKey, canCreate, canColumns, canArrange, closeDrawer]);

  const openWorkflowTaskAsSop = useCallback((wo: any) => {
    if (!pageAccessRef.current.canOpenDetails) return;
    const origin = pageAccessRef.current.sourceKey;
    const firstAssignee = Array.isArray(wo?.assignees) && wo.assignees.length > 0 ? wo.assignees[0] : null;
    const owner = firstAssignee?.name || wo?.assignee_name || wo?.owner || "Unassigned";
    const spotChecker = String(wo?.spot_checker || wo?.created_by_name || wo?.creator_name || wo?.assigned_by_name || wo?.reviewer || "");
    const mapStatus = (value: unknown): SopStatus => {
      const raw = String(value || "open");
      if (raw === "completed" || raw === "done") return "done";
      if (raw === "in_progress") return "in_progress";
      if (raw === "on_hold" || raw === "stuck" || raw === "blocked") return "on_hold";
      return "open";
    };
    const status = mapStatus(wo?.status);
    const title = String(wo?.title || wo?.display_id || `WO-${wo?.id ?? "task"}`);
    const workOrderDeadline = wo?.expected_deadline || wo?.deadline || wo?.due_date || "";
    const workOrderSubtasks = Array.isArray(wo?.subtasks) ? wo.subtasks : [];
    if (!pageAccessRef.current.canOpenDetails || pageAccessRef.current.sourceKey !== origin) return;
    const subtasks: SopSubtask[] = workOrderSubtasks.map((sub: any, index: number) => {
      const subOwner = sub?.assignee_name || owner;
      const subStatus = sub?.is_completed ? "done" : mapStatus(sub?.status || "open");
      return {
        sheet_row: Number(sub?.id) || index + 1,
        subtask: String(sub?.title || `Subtask ${index + 1}`),
        description: String(sub?.pending_reason || ""),
        owner: subOwner,
        spot_checker: spotChecker,
        often: "As Needed",
        length: sub?.time_spent_minutes ? `${sub.time_spent_minutes} min` : "",
        priority: String(sub?.priority || wo?.priority || "medium"),
        deadline: sub?.deadline || sub?.due_date || sub?.expected_deadline || null,
        due_date: sub?.due_date || sub?.deadline || sub?.expected_deadline || null,
        expected_deadline: sub?.expected_deadline || sub?.deadline || sub?.due_date || null,
        daily: false,
        status: { owner: subOwner, status: subStatus, done: subStatus === "done", done_at: sub?.completed_at || null, done_by: null },
      };
    });
    const workflowTask: SopTask = {
      id: Number(wo?.id) || undefined,
      sheet_row: Number(wo?.id) || 0,
      task: title,
      description: String(wo?.description || wo?.notes || wo?.brief || ""),
      owner,
      spot_checker: spotChecker,
      often: wo?.workflow ? taskFrequency(wo) : String(wo?.often || wo?.frequency || wo?.recurrence_rule || "As Needed"),
      length: String(wo?.length || wo?.duration || ""),
      priority: String(wo?.priority || "medium"),
      deadline: workOrderDeadline || null,
      due_date: workOrderDeadline || null,
      expected_deadline: workOrderDeadline || null,
      daily: false,
      status: { owner, status, done: status === "done", done_at: wo?.completed_at || null, done_by: wo?.completed_by || null },
      subtasks,
    };
    setOpenTask(null);
    setOpenSubtask(null);
    drawerSourceRef.current = origin;
    setExternalSopDetail(workflowTask);
  }, []);

  useEffect(() => {
    const open = (event: Event) => {
      const task = (event as CustomEvent<{ task: CustomTask }>).detail?.task;
      if (!task || !pageAccessRef.current.canOpenDetails) return;
      setCustomDetail(task);
      void openWorkflowTaskAsSop(task);
    };
    window.addEventListener("open_custom_sop_task", open);
    return () => window.removeEventListener("open_custom_sop_task", open);
  }, [openWorkflowTaskAsSop]);

  useEffect(() => {
    if (!customDetail) return;
    let alive = true;
    const refresh = () => {
      void api.customTasks.get(customDetail.id).then(task => {
        if (alive) { setCustomDetail(task); void openWorkflowTaskAsSop(task); }
      }).catch(err => {
        if (alive) {
          const msg = err instanceof Error ? err.message : String(err || "");
          if (msg.toLowerCase().includes("not found") || (err as any)?.status === 404) {
            closeDrawer();
          } else {
            setError(msg || "Could not refresh task");
          }
        }
      });
    };
    window.addEventListener("custom_tasks_updated", refresh);
    window.addEventListener("refreshWorkOrders", refresh);
    return () => { alive = false; window.removeEventListener("custom_tasks_updated", refresh); window.removeEventListener("refreshWorkOrders", refresh); };
  }, [customDetail?.id, openWorkflowTaskAsSop, closeDrawer]);

  const updateCreatedTask = async (subtaskName: string, patch: { status?: SopStatus; priority?: string }) => {
    const access = pageAccessRef.current;
    if (!customDetail || !access.canWorkflowActions || !access.canOpenDetails || access.sourceKey !== sourceKey) return;
    setBusyKey(`${customDetail.title}|${subtaskName}`);
    try {
      const status = patch.status === "done" ? "completed" : patch.status;
      if (subtaskName) {
        const matches = customDetail.subtasks.filter(sub => sub.title === subtaskName);
        if (matches.length !== 1) throw new Error("This subtask name is not unique. Open it using its task ID.");
        await api.workOrders.subtasks.update(customDetail.id, matches[0].id, { ...(status ? { status, is_completed: status === "completed" } : {}), ...(patch.priority ? { priority: patch.priority } : {}) });
      } else if (status) await api.workOrders.updateStatus(customDetail.id, { status });
      else if (patch.priority) await api.workOrders.update(customDetail.id, { priority: patch.priority });
      if (pageAccessRef.current.canWorkflowActions && pageAccessRef.current.canOpenDetails && pageAccessRef.current.sourceKey === sourceKey) window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
    } catch (err) { setError(err instanceof Error ? err.message : "Could not update task"); }
    finally { setBusyKey(null); }
  };

  /* Clicking into the sheet folds whatever rail is open. The sheet is the thing
     people came to read, so working in it is a clear signal that the panels are
     no longer wanted — the alternative is reaching back to two separate toggles
     every time.

     `pointerdown` in the CAPTURE phase, so it still fires when a child stops
     propagation. Clicks on the rails themselves are excluded (they arrive here
     through the same document), as are the popup and any menu — collapsing the
     rail out from under someone using a dialog would be hostile. */
  const foldRailsOnSheetClick = useCallback((e: React.PointerEvent) => {
    const el = e.target as HTMLElement | null;
    if (!el) return;
    if (el.closest('[data-panel-host], [data-dropdown-trigger], [data-dropdown-owner], [aria-haspopup]:not([aria-haspopup="false"]), [role="listbox"], [role="dialog"], [role="menu"], .tdo-dialog-panel, .tdo-query-controls')) return;
    if (layout.open) setLayout(l => ({ ...l, open: false }));
    window.dispatchEvent(new CustomEvent("collapseSidebar"));
  }, [layout.open, setLayout]);

  const showOverviewFilters = tab === "overview" && !showFirstOverview && !showCustomTasks;
  const hasInlineSearch = showOverviewFilters || isLibraryTab || (tab === "overview" && showCustomTasks);
  const searchField = <div className="relative w-56 max-w-full">
    <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
    <input id="team-automation-search" type="search" aria-label="Search SOP" value={search} onChange={event => setSearch(event.target.value)}
      placeholder="Search this tab..." className="input-field h-9 w-full pl-8 pr-7 text-xs" />
    {search && <button type="button" aria-label="Clear SOP search" onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3"><X size={12} /></button>}
  </div>;

  return (
    <TableControlsWorkspace scope="sop">
    <PageLoadingBoundary skeletonKey="sop" tab={isLibraryTab ? tab : sourceKey || tab} loading={false} error={!isLibraryTab && !!error && !data} name="SOP sheet" variant="table" scope="page">
    <div
      onPointerDownCapture={foldRailsOnSheetClick}
      className="sop-compact-tables h-full flex flex-row bg-dark-bg text-dark-text overflow-hidden relative"
    >
      <ComponentLibraryDrawer
        isOpen={isEditingLayout && canArrange && canFeature("tools")}
        onClose={() => setIsEditingLayout(false)}
        onAddWidget={(def) => addWidget(def)}
        onDragStartWidget={setDraggedLibId}
        onDragEndWidget={() => setDraggedLibId(null)}
      />

      <div className={`flex-1 min-w-0 h-full p-6 flex flex-col ${isLibraryTab || showCustomTasks ? "overflow-hidden" : "overflow-y-auto"}`}>
        {/* Top bar */}
        <div className="shrink-0">
          <div className={grouped ? "contents" : "mb-5 flex flex-wrap items-start justify-between gap-3"}>
            <TeamPageTitle><div>
              <PanelTitle className="text-xl font-bold">{tab === "overview" && showCustomTasks ? "Custom Task" : "SOP"}</PanelTitle>
              <p className="mt-0.5 text-xs text-dark-text3">
                {tab === "main" ? "Complete SOP library, operating guides, knowledge and performance."
                  : tab === "new_overview" ? "Retail customer service and wholesale operations: complete procedures, guides and performance."
                  : trackerTab ? trackerTabs.find(([key]) => key === trackerTab)?.[1]
                  : showCustomTasks ? "Plan, assign, and follow through on your team's work."
                  : tab === "connectionSheet" || tab === "connection" ? "SOP data sources and connections."
                  : showTdoSopOverview ? `Responsibility tracker - ${selectedTdoDepartment || "All Departments"}`
                  : showFirstOverview ? "Task workspace and execution overview."
                  : `Live from the ${data?.sheet_tab ?? (sopSource === "wholesale_cs" ? "Wholesale Customer Service" : "Listings")} sheet${data?.date ? ` - Daily tasks auto-created for ${data.date}` : ""}`}
              </p>
            </div></TeamPageTitle>

            <TeamToolbar><div className="flex flex-wrap items-center gap-2">
              {tab && !hasInlineSearch && searchField}
              {tab === "overview" && !showTdoSopOverview && !showFirstOverview && !showCustomTasks && (
                <ColumnVisibilityMenu menu="sop" columns={SOP_COLUMNS} disabled={!canColumns} isVisible={isColumnVisible} onToggle={toggleColumn} onReset={() => { if (pageAccessRef.current.canColumns) setVisibleColumns(DEFAULT_SOP_COLUMNS); }} />
              )}

              <div id="sop-tdo-controls-right" className={showTdoSopOverview ? "flex flex-wrap items-center gap-2" : "hidden"} />
              {tab === "main" && <div ref={setMainActionsTarget} className="flex flex-wrap items-center justify-end gap-2" />}
              {tab === "new_overview" && <div ref={setNewOverviewActionsTarget} className="flex flex-wrap items-center justify-end gap-2" />}

              {!isLibraryTab && !trackerTab && <><button disabled={!canCreate} onClick={() => { if (!pageAccessRef.current.canCreate) return; if (showCustomTasks) setCreateWorkflow("hourly"); taskMetaQuery.refetch(); setShowCreateModal(true); }} className="btn-primary inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-all shadow-md disabled:cursor-not-allowed disabled:opacity-50">
                <Plus size={14} /> Create Task
              </button>

              <RefreshButton onRefresh={() => { if (!pageAccessRef.current.canRefresh) return; window.dispatchEvent(new CustomEvent("refreshWorkOrders")); window.dispatchEvent(new CustomEvent("workorder_created")); if (showCustomTasks || showTdoSopOverview) setProductionSheetRefreshKey(k => k + 1); else void load({ refresh: true }); }} refreshing={refreshing} disabled={!canRefresh} /></>}
            </div></TeamToolbar>
          </div>

          {/* Tabs + inline filters (filters lifted up here so the table gets more height) */}
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-b border-dark-border empty:hidden">
            {!tabsInPanel && <div className="flex gap-1">
              {mainTabs.map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => selectMainTab(key)}
                  className={`rounded-t-lg px-4 py-2 text-xs font-medium transition-colors ${tab === key
                      ? "-mb-px border border-dark-border border-b-dark-bg2 bg-dark-bg2 text-dark-text"
                      : "text-dark-text3 hover:text-dark-text2"
                    }`}
                >
                  {label}
                </button>
              ))}
            </div>}

            {tab === "main" && <div ref={setMainFiltersTarget} className="tdo-query-controls flex flex-wrap items-center justify-start gap-2 pb-2" />}
            {tab === "new_overview" && <div ref={setNewOverviewFiltersTarget} className="tdo-query-controls flex flex-wrap items-center justify-start gap-2 pb-2" />}
            {showOverviewFilters && (
              <div className="tdo-query-controls flex flex-wrap items-center justify-start gap-2 pb-2">
                {searchField}
                <CustomDropdown appearance="input" ariaLabel={showTdoSopOverview ? "Filter by assignee" : "Filter by owner"}
                  value={ownerFilter} onChange={setOwnerFilter} className="w-[150px]" portal matchTriggerWidth searchable={ownerRoster.length > 8}
                  options={[{ value: "", label: showTdoSopOverview ? "All Assignees" : "All Owners" }, ...ownerRoster.map(value => ({ value, label: value }))]} />
                {showTdoSopOverview && selectedTdoDepartment !== "AI Team" && (
                  <CustomDropdown appearance="input" ariaLabel="Filter by doer" value={doerFilter} onChange={setDoerFilter}
                    className="w-[150px]" portal matchTriggerWidth searchable={trackerFilters.doers.length > 8}
                    options={[{ value: "", label: "All Doers" }, ...trackerFilters.doers.map(value => ({ value, label: value }))]} />
                )}
                <CustomDropdown appearance="input" ariaLabel="Filter by frequency" value={freqFilter} onChange={setFreqFilter}
                  className="w-[150px]" portal matchTriggerWidth searchable={sectionFrequencies.length > 8}
                  options={[{ value: "", label: "All Frequencies" }, ...sectionFrequencies.map(value => ({ value, label: value }))]} />
                {!showTdoSopOverview && (
                  <CustomDropdown appearance="input" ariaLabel="Filter by priority" value={priorityFilter} onChange={setPriorityFilter}
                    className="w-[150px]" portal matchTriggerWidth
                    options={[{ value: "", label: "All Priorities" }, ...PRIORITY_OPTIONS.map(({ value, label }) => ({ value, label }))]} />
                )}
                {(search || ownerFilter || doerFilter || freqFilter || priorityFilter) && (
                  <button
                    onClick={() => { setSearch(""); setOwnerFilter(""); setDoerFilter(""); setFreqFilter(""); setPriorityFilter(""); }}
                    type="button"
                    className="btn-secondary h-9"
                  >
                    Clear
                  </button>
                )}
                {!showTdoSopOverview && (
                  <span className="rounded-md bg-dark-bg3 px-2 py-1 text-[11px] font-medium text-dark-text3">
                    {filtered.length + wholesaleTasks.length} of {tasks.length + wholesaleCreated.tasks.length}
                  </span>
                )}
              </div>
            )}
          </div>
          {!tabsInPanel && tab === "overview" && (
            <div className="mb-4 flex max-w-full items-center overflow-x-auto custom-scrollbar pb-2">
              <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-dark-border bg-dark-bg2">
                {sourceChoices.map(source => <button key={source.key} type="button" onClick={() => selectSource(source.key)}
                  className={`whitespace-nowrap border-l border-dark-border px-3.5 py-2 text-xs font-medium transition-colors ${sourceKey === source.key
                    ? "bg-indigo-600 text-white" : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2"}`}>
                  {source.label}
                </button>)}
              </div>
            </div>
          )}
          {(!tab || (tab === "overview" && !sourceKey)) && <div className="p-6 text-sm text-dark-text3">No SOP views are shared with your account.</div>}
          {!isLibraryTab && error && (
            <div role="alert" className="card mb-4 flex items-center justify-between gap-3 border border-red-500/40 bg-red-500/5 p-3 text-xs text-red-700 dark:text-red-300">
              <span>{error}</span>
              {canReadSheet && <button type="button" disabled={loading || refreshing} onClick={() => void load()} className="btn-secondary shrink-0 text-xs disabled:opacity-50">Retry</button>}
            </div>
          )}
        </div>

        {/* ═══════ CONNECTION SHEET TAB ═══════ */}
        {(mainVisited || tab === "main") && canFeature("main") && tabOn("main") && (
          <div hidden={tab !== "main"} className={tab === "main" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <ErrorBoundary><Suspense fallback={<SopLibrarySkeleton name="SOP Main" />}>
              <SopMainLibrary key={String(auth?.user?.id ?? "anonymous")} canEdit={canFeature("main_edit")} active={tab === "main"} filtersTarget={mainFiltersTarget} actionsTarget={mainActionsTarget} />
            </Suspense></ErrorBoundary>
          </div>
        )}

        {(newOverviewVisited || tab === "new_overview") && canFeature("new_overview") && tabOn("new_overview") && (
          <div hidden={tab !== "new_overview"} className={tab === "new_overview" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <ErrorBoundary><Suspense fallback={<SopLibrarySkeleton name="SOP New Overview" />}>
              <SopMainLibrary key={`new-overview-${auth?.user?.id ?? "anonymous"}`} variant="new_overview" canEdit={canFeature("new_overview_edit")} active={tab === "new_overview"} filtersTarget={newOverviewFiltersTarget} actionsTarget={newOverviewActionsTarget} />
            </Suspense></ErrorBoundary>
          </div>
        )}

        {tab === "overview" && showCustomTasks && (
          <CustomTaskRegister
            inlineSearch
            canOpenDetails={canOpenDetails}
            canEditTasks={canFeature("custom_actions")}
            canDeleteTasks={canFeature("custom_delete")}
            canViewWorkflow={workflow => canFeature(`custom_${workflow || "all"}`) && tabOn(`custom_${workflow || "all"}`)}
            hideActions
            canCreate={canCreate}
            refreshKey={productionSheetRefreshKey}
            onCreate={workflow => { if (!pageAccessRef.current.canCreate) return; setCreateWorkflow(workflow || "hourly"); taskMetaQuery.refetch(); setShowCreateModal(true); }}
          />
        )}

        {tab === "connectionSheet" && (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
              <div>
                <h2 className="text-sm font-bold text-dark-text">Connection Sheet</h2>
                <p className="mt-0.5 text-[11px] text-dark-text3">
                  Column source and latest sync for the SOP table. Column D (Content) is intentionally not shown.
                </p>
              </div>
            </div>

            <div className="card overflow-hidden">
              <div className="overflow-x-auto">
                <ColorableTable id="SopPage-6" label="First overview"><table className="w-full min-w-max text-xs">
                  <thead>
                    <tr className="border-b-2 border-dark-border text-[10px] uppercase tracking-wide text-dark-text3">
                      <th className="sticky left-0 z-20 w-[150px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left font-semibold">Row</th>
                      {SOP_COLUMN_SOURCE.map(col => (
                        <th key={col.label} className="w-[190px] border-r border-dark-border bg-dark-bg2 px-2 py-2.5 text-left font-semibold last:border-r-0">
                          <span className="block truncate" title={col.label}>{col.label}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-dark-border/50 h-10">
                      <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-2 py-2 font-bold text-indigo-200">Connection</td>
                      {SOP_COLUMN_SOURCE.map(col => (
                        <td key={col.label} className="w-[190px] border-r border-dark-border/50 px-2 py-2 text-dark-text2 last:border-r-0">
                          <span className="inline-flex max-w-full items-center rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] font-semibold">
                            <span className="truncate" title={col.source}>{col.source}</span>
                          </span>
                        </td>
                      ))}
                    </tr>
                    <tr className="h-10">
                      <td className="sticky left-0 z-10 border-r border-dark-border bg-dark-bg2 px-2 py-2 font-bold text-emerald-200">Updated At</td>
                      {SOP_COLUMN_SOURCE.map(col => (
                        <td key={col.label} className="border-r border-dark-border/50 px-2 py-2 text-dark-text2 last:border-r-0">
                          <span className="block truncate">{data?.date ?? "-"}</span>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table></ColorableTable>
              </div>
            </div>
          </div>
        )}

        {/* ═══════ FIRST OVERVIEW ═══════
            The Designer's Option 1 canvas, as a department tab. It renders the
            task drawer in `embedded` mode, so the board, its cards and the tools
            dropped on it are the SAME components at the SAME sizes as the ones
            inside the popup — one implementation, two places it can be seen. */}
        {tab === "overview" && showFirstOverview && (
          /* ── The tab owns the ONE scroller ────────────────────────────
             The SOP page body is `overflow-hidden` (it is a fixed-height shell
             for the sheet views), so a tab that scrolls nothing itself simply
             cannot scroll — which is what left First Overview stuck. The board
             inside deliberately has no scroller of its own, so this is the
             single one, and there is no second track to fight. */
          <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-contain">
            {firstOverviewSubject ? (
              <SopDetailDrawer
                canUseFeature={canDetailFeature}
                canEditDashboard={canEditDashboard}
                /* Keyed by the CHOICE, not the task name — the name alone
                   repeats across departments, so switching from one "Daily
                   Check" to another's would not have remounted and the board
                   would have kept showing the previous task's state. */
                key={firstOverviewTask || firstOverviewSubject.task}
                embedded
                /* The task picker rides on the drawer's own control row, so the
                    canvas gets the full height instead of losing a second row
                    to a header. It offers BOTH sources — the SOP sheet and
                    every department in the Responsibility Tracker — so a
                    Customer Service task can be built here without leaving the
                    tab to open that department first. */
                embeddedActions={
                  <FirstOverviewTaskPicker
                    sheetTasks={tasks}
                    groups={trackerCatalog.groups}
                    value={firstOverviewTask}
                    onChange={setFirstOverviewTask}
                    loading={trackerCatalog.loading}
                    error={trackerCatalog.error}
                  />
                }
                row={firstOverviewSubject}
                taskName={firstOverviewSubject.task}
                subtaskName=""
                subtasks={firstOverviewSubject.subtasks ?? []}
                availableOwners={ownerEditOptions}
                busyKey={busyKey}
                onClose={() => {}}
                onSetStatus={setStatus}
                onSetPriority={setTaskPriority}
                rightPanelOpen={layout.open}
                rightPanelWidth={layout.width}
                panelData={sopPanelData}
              />
            ) : (
              <div className="grid flex-1 place-items-center rounded-xl border border-dashed border-dark-border bg-dark-bg2/50 p-10 text-center">
                <div>
                  <LayoutGrid size={22} className="mx-auto mb-2 text-dark-text3" />
                  {/* This shows ONLY when the sheet has no tasks at all —
                      `firstOverviewSubject` falls back to the first task
                      otherwise. So it must not say "pick a task": the picker
                      lives on the canvas's control row, which is not rendered
                      here, and there would be nothing in it to pick. */}
                  <p className="text-xs font-semibold text-dark-text2">No tasks to build an Overview from yet</p>
                  <p className="mt-1 text-[11px] text-dark-text3">
                    Once the sheet has tasks, pick one here and use Push to Overview inside its popup to send components across.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ═══════ CONNECTION TAB ═══════ */}
        {/* TDO SOP COMBINED TAB */}
        {(trackerTab || (tab === "overview" && showTdoSopOverview)) && (
          <div className="min-h-[calc(100vh-260px)] flex-1 overflow-hidden">
            <LazyPane label="tdo sop page"><TdoSopPage key={trackerTab ?? sourceKey} auth={auth as any} selectedDepartment={trackerTab ? "" : selectedTdoDepartment} embedded initialSubTab={trackerTab ?? "tracker"} onOpenSopTask={openExternalTask}
              canOpenDetails={canOpenDetails} canEditTracker={canEdit}
              canDeleteTasks={canFeature("custom_delete")} canViewHourlyLog={canFeature("tracker_ai_log")}
              canRefresh={canRefresh}
              hideDayChecklistColumns externalOwner={ownerFilter} externalDoer={doerFilter} externalFreq={freqFilter} externalSearch={search} onFiltersReady={setTrackerFilters} refreshKey={productionSheetRefreshKey} /></LazyPane>
          </div>
        )}

        {tab === "connection" && (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
            <Suspense fallback={<WorkspaceConnectionsSkeleton />}>
              {canViewOperationsWorkspace("oos_workspace", canDetailFeature, auth?.user) && <OosConnections />}
              {canViewOperationsWorkspace("marketplace_workspace", canDetailFeature, auth?.user) && <MarketplaceConnections />}
            </Suspense>
            <div className="flex items-start gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
              <Shield size={16} className="mt-0.5 shrink-0 text-indigo-400" />
              <div>
                <h4 className="text-xs font-semibold tracking-wide text-indigo-400">Connection Diagnostics</h4>
                <p className="mt-0.5 text-[11px] text-dark-text3">
                  This dashboard pulls data from the connected Google Sheets integrations below.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Card 1: Original Listings Sheet */}
              <div className="card border-dark-border p-5 transition-all duration-300 hover:border-indigo-500/30 flex flex-col justify-between">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border pb-4">
                    <div className="flex items-center gap-3">
                      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/10">
                        <Table2 size={20} className="text-emerald-400" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-dark-text">Google Sheets API</h4>
                        <p className="text-[11px] text-dark-text3">{data?.sheet_tab ?? "Listings"} + {data?.review_tab ?? "Listings Review"} tabs · live SOP source</p>
                      </div>
                    </div>
                    {error ? (
                      <div className="flex items-center gap-1.5 rounded-full border border-red-500/20 bg-red-500/10 px-3 py-1 text-[11px] font-bold text-red-400">
                        <span className="h-2 w-2 rounded-full bg-red-400" /> Error
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-1 text-[11px] font-bold text-emerald-400">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" /> Connected
                      </div>
                    )}
                  </div>

                  {/* Two tabs are read, so two tabs are listed. Naming the
                      second one inside a paragraph was the reason nobody could
                      find it. Each row deep-links to its own gid and carries its
                      own live status, so a renamed tab or an edited header shows
                      up HERE instead of as silently blank cells on the table. */}
                  <div className="mt-4 space-y-2">
                    {([
                      {
                        name: data?.sheet_tab ?? "Listings",
                        role: "Source of truth - tasks, subtasks, assignee, spot checker, frequency, length. Assignee and Frequency write back here.",
                        ok: true,
                        note: `${tasks.length} task${tasks.length === 1 ? "" : "s"} pulled`,
                      },
                      {
                        name: data?.review_tab ?? "Listings Review",
                        role: "Read only - supplies the Recommended next step column.",
                        ok: data?.review_status?.ok !== false,
                        note: data?.review_status?.ok === false
                          ? (data?.review_status?.reason || "Unavailable")
                          : `${data?.review_status?.matched ?? 0} of ${data?.review_status?.total ?? 0} rows matched`,
                      },
                    ]).map(tab => {
                      const gid = data?.tab_gids?.[tab.name];
                      const href = data?.spreadsheet_id
                        ? `https://docs.google.com/spreadsheets/d/${data.spreadsheet_id}/edit${gid !== undefined ? `?gid=${gid}#gid=${gid}` : ""}`
                        : undefined;
                      return (
                        <div key={tab.name} className="rounded-md border border-dark-border bg-dark-bg3/40 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <ColumnPill label={tab.name} tone={tab.ok ? "indigo" : "rose"} />
                            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] tabular-nums ${tab.ok
                                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                : "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"}`}>
                              {tab.note}
                            </span>
                          </div>
                          <p className="mt-2 text-[11px] leading-relaxed text-dark-text3">{tab.role}</p>
                          {href && (
                            <a href={href} target="_blank" rel="noreferrer"
                              className="mt-2 inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-indigo-600 transition-colors duration-150 hover:text-indigo-500 dark:text-indigo-300">
                              Open this tab
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Spreadsheet ID</div>
                      <div className="mt-1 truncate font-mono text-xs text-dark-text2" title={data?.spreadsheet_id}>{data?.spreadsheet_id ?? "-"}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Last loaded for</div>
                      <div className="mt-1 font-mono text-xs text-dark-text2">{data?.date ?? "-"}</div>
                    </div>
                    <div className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Tasks pulled</div>
                      <div className="mt-1 font-mono text-xs text-dark-text2">{tasks.length}</div>
                    </div>
                  </div>

                  {error && <p className="mt-4 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-[11px] text-red-400">{error}</p>}
                </div>

                {data?.spreadsheet_id && (
                  <a
                    href={`https://docs.google.com/spreadsheets/d/${data.spreadsheet_id}/edit`}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary mt-4 inline-flex items-center justify-center gap-2 text-xs"
                  >
                    Open Google Sheet
                  </a>
                )}
              </div>

              {/* Card 2: TDO Responsibility Tracker Master Sheet */}
              <div className="card border-dark-border p-5 transition-all duration-300 hover:border-indigo-500/30 flex flex-col justify-between">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-border pb-4">
                    <div className="flex items-center gap-3">
                      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/10">
                        <Table2 size={20} className="text-emerald-400" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-dark-text">TDO Responsibility Tracker Sheet</h4>
                        <p className="text-[11px] text-dark-text3">Tracker, AI Team & Hourly tabs · live source</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-1 text-[11px] font-bold text-emerald-400">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" /> Connected
                    </div>
                  </div>

                  <p className="mt-4 text-xs leading-relaxed text-dark-text3">
                    Pulls the master TDO Responsibility Tracker Google Sheet containing task owners, spot checkers, access requirements, frequency, and daily completion checklists across all 15 department tabs.
                  </p>

                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Spreadsheet ID</div>
                      <div className="mt-1 truncate font-mono text-xs text-dark-text2" title="13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po">
                        13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po
                      </div>
                    </div>
                    <div className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Main Tab</div>
                      <div className="mt-1 font-mono text-xs text-indigo-300">Tracker</div>
                    </div>
                    <div className="rounded-lg border border-dark-border bg-dark-bg3 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">Departments</div>
                      <div className="mt-1 font-mono text-xs text-emerald-400">15 Active</div>
                    </div>
                  </div>
                </div>

                <a
                  href="https://docs.google.com/spreadsheets/d/13KWMKyjnCAIbeZ72bWp2R8mJl5xcTdLrl9pm1mdv8Po/edit"
                  target="_blank"
                  rel="noreferrer"
                  className="btn-secondary mt-4 inline-flex items-center justify-center gap-2 text-xs"
                >
                  Open Google Sheet
                </a>
              </div>
            </div>
          </div>
        )}

        {/* ═══════ OVERVIEW TAB ═══════ */}
        {tab === "overview" && Boolean(sourceKey) && !showTdoSopOverview && !showFirstOverview && !showCustomTasks && (
          <div className="flex min-h-0 flex-1 flex-col gap-4">
            {/* Daily summary */}
            <div className="grid shrink-0 grid-cols-2 gap-3 sm:grid-cols-4">
              <div
                onClick={() => setStatusFilter("All")}
                /* No ring here. "Daily today" is the UNFILTERED total, and it
                   is also the default, so ringing it made the board look
                   permanently filtered when nothing was chosen. It now just
                   clears whatever filter is on. */
                className="cursor-pointer transition-all duration-200 transform hover:scale-[1.02]"
              >
                <StatCard label="Daily today" value={dailyStats.total} icon={Repeat} accent="indigo" />
              </div>
              <div
                /* Click the same card again to clear it — a filter you cannot
                   turn off from where you turned it on is a trap. */
                onClick={() => setStatusFilter(prev => prev === "in_progress" ? "All" : "in_progress")}
                className={`cursor-pointer transition-all duration-200 transform hover:scale-[1.02] ${statusFilter === "in_progress" ? "ring-2 ring-amber-500 ring-offset-2 ring-offset-dark-bg" : ""}`}
              >
                <StatCard label="In Progress" value={dailyStats.inProgress} icon={Clock} accent="amber" />
              </div>
              <div
                /* Click the same card again to clear it — a filter you cannot
                   turn off from where you turned it on is a trap. */
                onClick={() => setStatusFilter(prev => prev === "done" ? "All" : "done")}
                className={`cursor-pointer transition-all duration-200 transform hover:scale-[1.02] ${statusFilter === "done" ? "ring-2 ring-emerald-500 ring-offset-2 ring-offset-dark-bg" : ""}`}
              >
                <StatCard label="Done" value={dailyStats.done} icon={CheckCircle2} accent="emerald" />
              </div>
              <div
                /* Click the same card again to clear it — a filter you cannot
                   turn off from where you turned it on is a trap. */
                onClick={() => setStatusFilter(prev => prev === "pending" ? "All" : "pending")}
                className={`cursor-pointer transition-all duration-200 transform hover:scale-[1.02] ${statusFilter === "pending" ? "ring-2 ring-slate-500 ring-offset-2 ring-offset-dark-bg" : ""}`}
              >
                <StatCard label="Pending" value={dailyStats.pending} icon={Circle} accent="slate" />
              </div>
            </div>

            {/* Table — Task column frozen (static), rest slide horizontally.
              flex-fills whatever height the monitor leaves. */}
            <div className="card flex min-h-0 flex-1 flex-col overflow-hidden p-0">
              {wholesaleCreated.error && <div role="alert" className="border-b border-amber-500/20 px-4 py-2 text-xs text-dark-text2">Created tasks could not be loaded: {wholesaleCreated.error} <button onClick={wholesaleCreated.refresh} className="ml-2 text-dark-accent underline">Retry</button></div>}
              <div className="flex-1 overflow-auto">
                <ColorableTable id="SopPage-7" label="Department tasks" manageColumns={false}><table className="w-full min-w-max border-separate border-spacing-0 text-xs">
                  <thead>
                    <tr>
                      <th data-sop-align="start"
                        className="sticky left-0 top-0 z-30 w-[300px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center"
                        style={{ boxShadow: STICKY_EDGE }}
                      >
                        <span className={TH_PILL}>Task / subtask</span>
                      </th>
                      {showCol("description") && <th className="sticky top-0 z-10 min-w-[300px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center"><span className={TH_PILL}>Description</span></th>}
                      {showCol("owner") && <th className="sticky top-0 z-10 w-[140px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center"><span className={TH_PILL}>Owner</span></th>}
                      {showCol("spot_checker") && <th className="sticky top-0 z-10 w-[140px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center"><span className={TH_PILL}>Spot checker</span></th>}
                      {showCol("often") && <th className="sticky top-0 z-10 w-[130px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center"><span className={TH_PILL}>Frequency</span></th>}
                      {showCol("length") && <th className="sticky top-0 z-10 w-[100px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center"><span className={TH_PILL}>Length</span></th>}
                      {showCol("next_step") && <th data-sop-align="start" className="sticky top-0 z-10 w-[260px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-left"><span className={TH_PILL}>Recommended next step</span></th>}
                      {showCol("today") && <th className="sticky top-0 z-10 w-[140px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center"><span className={TH_PILL}>Today</span></th>}
                      {showCol("priority") && <th className="sticky top-0 z-10 w-[130px] border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center"><span className={TH_PILL}>Priority</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    <DepartmentTaskRows
                      canOpenDetails={canOpenDetails}
                      canDelete={canFeature("custom_delete")}
                      tasks={wholesaleTasks}
                      columns={createdColumns}
                      departmentName={selectedTdoDepartment || (sopSource === "wholesale_cs" ? "Wholesale Customer Service" : "Listings")}
                      ownerOptions={splitOwnerNames([...(data?.owners ?? []), ...tasks.flatMap(t => [t.owner, ...t.subtasks.map(s => s.owner)])].filter(Boolean) as string[])}
                      canEdit={canEdit}
                      onUpdateTask={async (taskId, patch) => {
                        if (!pageAccessRef.current.canEdit || pageAccessRef.current.sourceKey !== sourceKey) return;
                        await api.customTasks.update(taskId, patch);
                        if (pageAccessRef.current.canEdit && pageAccessRef.current.sourceKey === sourceKey) window.dispatchEvent(new CustomEvent("custom_tasks_updated"));
                      }}
                    />
                    <TableLoadingBoundary loading={Boolean((loading || refreshing || trackerCatalog.loading) && filtered.length === 0 && wholesaleTasks.length === 0)} colSpan={colCount} skeleton={<PageSkeleton name="Sheet tasks" variant="detail" className="!min-h-0 !h-auto"><div className="flex w-full items-center gap-4 py-3"><SkBlock width="18%" height={10} /><SkBlock width="32%" height={10} /><SkBlock width="24%" height={10} /><SkBlock width="18%" height={22} /></div></PageSkeleton>}>
                    {filtered.length === 0 && wholesaleTasks.length === 0 && !(loading || refreshing || trackerCatalog.loading) && (
                      <tr>
                        <td colSpan={colCount} className="px-3 py-10 text-center text-dark-text3">No SOP tasks match these filters.</td>
                      </tr>
                    )}
                    {filtered.map(task => {
                      const isOpen = expanded.has(task.task);
                      return [
                        <tr
                          key={task.task}
                          className="group cursor-pointer h-10"
                          onClick={() => toggleExpand(task.task)}
                        >
                          <td data-sop-align="start"
                            className="sticky left-0 z-20 border-b border-dark-border/50 bg-dark-bg2 px-2 py-2 transition-colors group-hover:bg-dark-bg3"
                            style={{ boxShadow: STICKY_EDGE }}
                          >
                            <div className="flex items-center gap-2.5">
                              {task.subtasks.length > 0 ? (
                                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors ${isOpen ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300" : "border-dark-border bg-dark-bg3 text-dark-text3 group-hover:border-indigo-500/40 group-hover:text-indigo-300"}`}>
                                  <ChevronRight size={13} className={`transition-transform ${isOpen ? "rotate-90" : ""}`} />
                                </span>
                              ) : (
                                <span className="h-6 w-6 shrink-0" />
                              )}
                              <div className="min-w-0">
                                {/* Deliberately NOT editable. The title is how
                                    people open the task, and that is a daily
                                    action — pairing it with rename would put an
                                    edit box in the way of the thing everyone
                                    actually does. Rename lives in the popup. */}
                                <button
                                  disabled={!canOpenDetails} onClick={e => { e.stopPropagation(); openSheetTask(task.task); }}
                                  className="block truncate text-left text-sm font-semibold text-dark-text transition-colors hover:text-indigo-400"
                                >
                                  {task.task}
                                </button>
                                {task.subtasks.length > 0 && (
                                  <span className="text-[10px] font-medium text-dark-text3">{task.subtasks.length} steps</span>
                                )}
                              </div>
                            </div>
                          </td>
                          {showCol("description") && (
                            <td className="border-b border-dark-border/50 px-2 py-2 text-center text-dark-text2 transition-colors group-hover:bg-dark-bg3/50">
                              <EditableText
                                value={task.description} canEdit={canEdit} multiline
                                busy={busyKey === `cell:${task.sheet_row}:description`}
                                onSave={v => editCell(task.sheet_row, "description", v)}
                              />
                            </td>
                          )}
                          {showCol("owner") && (
                            <td className="border-b border-dark-border/50 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/50">
                              <EditableCell kind="owner" value={task.owner} options={ownerEditOptions} canEdit={canEdit} align="center"
                                busy={busyKey === `cell:${task.sheet_row}:owner`} onSave={v => editCell(task.sheet_row, "owner", v)} />
                            </td>
                          )}
                          {showCol("spot_checker") && (
                            <td className="border-b border-dark-border/50 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/50">
                              <EditableCell kind="spot_checker" value={task.spot_checker} options={ownerEditOptions} canEdit={canEdit} align="center"
                                busy={busyKey === `cell:${task.sheet_row}:spot_checker`} onSave={v => editCell(task.sheet_row, "spot_checker", v)} />
                            </td>
                          )}
                          {showCol("often") && (
                            <td className="border-b border-dark-border/50 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/50">
                              <EditableCell kind="often" value={task.often} options={OFTEN_OPTIONS} canEdit={canEdit} align="center"
                                busy={busyKey === `cell:${task.sheet_row}:often`} onSave={v => editCell(task.sheet_row, "often", v)} />
                            </td>
                          )}
                          {showCol("length") && <td className="border-b border-dark-border/50 px-2 py-2 text-center text-dark-text2 transition-colors group-hover:bg-dark-bg3/50">{task.length || "-"}</td>}
                          {showCol("next_step") && <td data-sop-align="start" className="border-b border-dark-border/50 px-2 py-2 text-left text-dark-text2 transition-colors group-hover:bg-dark-bg3/50"><SopCellPreview value={task.next_step || "-"} /></td>}
                          {showCol("today") && (
                            <td className="border-b border-dark-border/50 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/50">
                              <StatusControl row={task} canEdit={canUpdateStatus} busy={busyKey === `${task.task}|`} onSelect={s => setStatus(task.task, "", s)} />
                            </td>
                          )}
                          {showCol("priority") && (
                            <td className="border-b border-dark-border/50 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/50" onClick={e => e.stopPropagation()}>
                              <PriorityControl
                                value={task.priority || "medium"}
                                canEdit={canEdit}
                                onSave={v => setTaskPriority(task.task, "", v)}
                              />
                            </td>
                          )}
                        </tr>,
                        ...(isOpen ? task.subtasks.map((sub, si) => (
                          <tr key={`${task.task}-${sub.sheet_row}`} className="group h-10">
                            <td data-sop-align="start"
                              className="sticky left-0 z-20 border-b border-dark-border/50 bg-dark-bg2 py-2 pl-4 pr-3 transition-colors group-hover:bg-dark-bg3"
                              style={{ boxShadow: STICKY_EDGE }}
                            >
                              {/* Timeline node: connector line + numbered step */}
                              <div className="flex items-center gap-2.5">
                                <div className="relative flex h-8 w-6 shrink-0 items-center justify-center">
                                  <span className={`absolute left-1/2 top-0 w-px -translate-x-1/2 bg-dark-border ${si === task.subtasks.length - 1 ? "h-1/2" : "h-full"}`} />
                                  <span className="relative z-10 flex h-5 w-5 items-center justify-center rounded-full border border-dark-border bg-dark-bg2 text-[9px] font-bold text-dark-text3 group-hover:border-indigo-500/50 group-hover:text-indigo-300">
                                    {si + 1}
                                  </span>
                                </div>
                                <button
                                  disabled={!canOpenDetails} onClick={() => openSheetTask(task.task, sub.subtask)}
                                  className="truncate text-left text-[13px] font-medium text-dark-text2 transition-colors hover:text-indigo-400"
                                >
                                  {sub.subtask}
                                </button>
                              </div>
                            </td>
                            {showCol("description") && (
                              <td className="border-b border-dark-border/50 bg-dark-bg3/30 px-2 py-2 text-center text-dark-text3 transition-colors group-hover:bg-dark-bg3/60">
                                <EditableText
                                  value={sub.description} canEdit={canEdit} multiline
                                  busy={busyKey === `cell:${sub.sheet_row}:description`}
                                  onSave={v => editCell(sub.sheet_row, "description", v)}
                                />
                              </td>
                            )}
                            {showCol("owner") && (
                              <td className="border-b border-dark-border/50 bg-dark-bg3/30 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/60">
                                <EditableCell kind="owner" value={sub.owner} options={ownerEditOptions} canEdit={canEdit} align="center"
                                  busy={busyKey === `cell:${sub.sheet_row}:owner`} onSave={v => editCell(sub.sheet_row, "owner", v)} />
                              </td>
                            )}
                            {showCol("spot_checker") && (
                              <td className="border-b border-dark-border/50 bg-dark-bg3/30 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/60">
                                <EditableCell kind="spot_checker" value={sub.spot_checker} options={ownerEditOptions} canEdit={canEdit} align="center"
                                  busy={busyKey === `cell:${sub.sheet_row}:spot_checker`} onSave={v => editCell(sub.sheet_row, "spot_checker", v)} />
                              </td>
                            )}
                            {showCol("often") && (
                              <td className="border-b border-dark-border/50 bg-dark-bg3/30 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/60">
                                {/* Editable even when blank — a tab whose Often
                                    column is empty could otherwise never be
                                    filled in from here. */}
                                <EditableCell kind="often" value={sub.often} options={OFTEN_OPTIONS} canEdit={canEdit} align="center"
                                  busy={busyKey === `cell:${sub.sheet_row}:often`} onSave={v => editCell(sub.sheet_row, "often", v)} />
                              </td>
                            )}
                            {showCol("length") && <td className="border-b border-dark-border/50 bg-dark-bg3/30 px-2 py-2 text-center text-dark-text3 transition-colors group-hover:bg-dark-bg3/60">{sub.length || "-"}</td>}
                            {showCol("next_step") && <td data-sop-align="start" className="border-b border-dark-border/50 bg-dark-bg3/30 px-2 py-2 text-left text-dark-text3 transition-colors group-hover:bg-dark-bg3/60"><SopCellPreview value={sub.next_step || "-"} /></td>}
                            {showCol("today") && (
                              <td className="border-b border-dark-border/50 bg-dark-bg3/30 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/60">
                                <StatusControl row={sub} canEdit={canUpdateStatus} busy={busyKey === `${task.task}|${sub.subtask}`} onSelect={s => setStatus(task.task, sub.subtask, s)} />
                              </td>
                            )}
                            {showCol("priority") && (
                              <td className="border-b border-dark-border/50 bg-dark-bg3/30 px-2 py-2 text-center transition-colors group-hover:bg-dark-bg3/60" onClick={e => e.stopPropagation()}>
                                <PriorityControl
                                  value={sub.priority || task.priority || "medium"}
                                  canEdit={canEdit}
                                  onSave={v => setTaskPriority(task.task, sub.subtask, v)}
                                />
                              </td>
                            )}
                          </tr>
                        )) : []),
                      ];
                    })}
                  </TableLoadingBoundary></tbody>
                </table></ColorableTable>
              </div>
            </div>
          </div>
        )}

        {canOpenDetails && drawerTask && drawerRow && (
          <SopDetailDrawer
            canUseFeature={canDetailFeature}
            key={customDetail ? `custom-${customDetail.id}` : drawerTask.task}
            detailSource={externalSopDetail ? `tracker:${externalSopDetail.tracker_department || "Unassigned"}` : sopSource}
            customTask={customDetail}
            canEditDashboard={canEditDashboard}
            canEditOperations={canEditOperations}
            operationsUser={auth?.user}
            row={drawerRow}
            taskName={drawerTask.task}
            subtaskName={externalSopDetail ? "" : (activeSubtask?.subtask ?? "")}
            subtasks={drawerTask.subtasks ?? []}
            availableOwners={ownerEditOptions}
            busyKey={busyKey}
            onClose={closeDrawer}
            onSetStatus={customDetail ? (_task, sub, status) => { void updateCreatedTask(sub, { status }); } : setStatus}
            onSetPriority={customDetail ? (_task, sub, priority) => { void updateCreatedTask(sub, { priority }); } : setTaskPriority}
            onBack={!externalSopDetail && activeSubtask ? () => setOpenSubtask(null) : undefined}
            rightPanelOpen={layout.open}
            rightPanelWidth={layout.width}
            panelData={sopPanelData}
          />
        )}

        {showCreateModal && canCreate && (
          <CreateTaskModal
            canCreate={canCreate}
            meta={taskTrackerMeta ?? EMPTY_TASK_TRACKER_META}
            initialDepartment={showCustomTasks ? "" : sopSource === "wholesale_cs" && !showTdoSopOverview ? "Wholesale Customer Service" : selectedTdoDepartment}
            initialWorkflow={createWorkflow}
            onClose={() => setShowCreateModal(false)}
            onCreated={(_taskId) => {
              setShowCreateModal(false);
              setProductionSheetRefreshKey(k => k + 1);
              void load({ refresh: pageAccessRef.current.canRefresh });
            }}
          />
        )}
      </div>

      {canFeature("tools") && <ErrorBoundary>
        <PanelHost
          canEdit={canArrange}
          connectionKey="default_sop_tracker"
          boardData={sopPanelData}
          layout={layout}
          setLayout={setLayout}
          saving={saving}
          draggedLibId={draggedLibId}
          onLibDropped={() => setDraggedLibId(null)}
          onAddWidget={addWidget}
          onToggleSearch={() => window.dispatchEvent(new CustomEvent("toggleGlobalSearch"))}
        />
      </ErrorBoundary>}
    </div>
    </PageLoadingBoundary>
    </TableControlsWorkspace>
  );
}

export function SopMonitoringDashboard() {
  const [summary, setSummary] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestVersion = useRef(0);

  const [selectedDept, setSelectedDept] = useState<string>("All");
  const [selectedEmp, setSelectedEmp] = useState<string>("All");
  const [selectedStatus, setSelectedStatus] = useState<string>("All");

  const loadSummary = useCallback(async () => {
    const version = ++requestVersion.current;
    setLoading(true);
    setError("");
    try {
      const data = await api.sop.getMonitoringSummary();
      if (version === requestVersion.current) setSummary(data);
    } catch (err) {
      console.error("Error loading monitoring summary:", err);
      if (version === requestVersion.current) setError(err instanceof Error ? err.message : "Monitoring summary could not be loaded.");
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
    return () => { requestVersion.current += 1; };
  }, [loadSummary]);

  const departments = useMemo(() => {
    if (!summary?.active_runs) return [];
    const depts = new Set<string>();
    summary.active_runs.forEach((r: any) => {
      if (r.department_name) depts.add(r.department_name);
    });
    return ["All", ...Array.from(depts)];
  }, [summary]);

  const employees = useMemo(() => {
    if (!summary?.active_runs) return [];
    const emps = new Set<string>();
    summary.active_runs.forEach((r: any) => {
      if (r.started_by_name) emps.add(r.started_by_name);
    });
    return ["All", ...Array.from(emps)];
  }, [summary]);

  const statuses = ["All", "open", "completed", "blocked", "failed"];

  const filteredRuns = useMemo(() => {
    if (!summary?.active_runs) return [];
    return summary.active_runs.filter((r: any) => {
      const matchDept = selectedDept === "All" || r.department_name === selectedDept;
      const matchEmp = selectedEmp === "All" || r.started_by_name === selectedEmp;
      const matchStatus = selectedStatus === "All" || r.status === selectedStatus;
      return matchDept && matchEmp && matchStatus;
    });
  }, [summary, selectedDept, selectedEmp, selectedStatus]);

  if (!summary) return <PageLoadingBoundary skeletonKey="sop_monitoring" contentOnly loading={loading} error={!!error} name="SOP monitoring" variant="cards">
    {!loading && <PageLoadError name="SOP monitoring" message={error || "The monitoring summary is unavailable."} onRetry={() => void loadSummary()} />}
  </PageLoadingBoundary>;

  return (
    <PageLoadingBoundary skeletonKey="sop_monitoring" contentOnly loading={false} name="SOP monitoring" variant="cards">
    <div className="space-y-6 mt-4">
      {/* Metrics Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "Completion Rate", value: `${summary.completion_rate}%`, color: "text-emerald-400" },
          { label: "Overdue Runs", value: summary.overdue_runs, color: summary.overdue_runs > 0 ? "text-rose-400 font-bold animate-pulse" : "text-dark-text" },
          { label: "Blocked Runs", value: summary.blocked_runs, color: summary.blocked_runs > 0 ? "text-amber-400 font-bold" : "text-dark-text" },
          { label: "Outdated Reviews", value: summary.unreviewed_sops, color: summary.unreviewed_sops > 0 ? "text-rose-400" : "text-dark-text" },
        ].map((m, idx) => (
          <div key={idx} className="rounded-xl border border-dark-border bg-dark-bg p-4 shadow-sm">
            <div className="text-[10px] font-bold uppercase tracking-wider text-dark-text3">{m.label}</div>
            <div className={`mt-1 text-2xl font-black ${m.color}`}>{m.value}</div>
          </div>
        ))}
      </div>

      {/* Warnings / Exceptions Panel */}
      {summary.exceptions && summary.exceptions.length > 0 && (
        <div className="rounded-xl border border-rose-500/20 bg-rose-500/[0.03] p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs font-black uppercase text-rose-400">
            <AlertTriangle className="h-4 w-4" />
            Urgent Workflow Exceptions ({summary.exceptions.length})
          </div>
          <div className="space-y-2">
            {summary.exceptions.map((ex: any, idx: number) => (
              <div key={idx} className="flex items-start gap-2 rounded-lg bg-dark-bg/60 border border-dark-border/40 p-2.5 text-xs text-dark-text2">
                <span className="text-rose-500 font-bold">⚠</span>
                <span>{ex.message}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active Runs Table */}
      <div className="rounded-xl border border-dark-border bg-dark-bg2 overflow-hidden shadow-sm">
        <div className="border-b border-dark-border px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <h3 className="text-sm font-bold text-dark-text">Active & Recent SOP Runs</h3>
          <div className="flex flex-wrap items-center gap-3">
            {/* Department Filter */}
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] uppercase font-bold text-dark-text3">Dept:</span>
              <FilterDropdown
                value={selectedDept}
                onChange={e => setSelectedDept(e.target.value)}
                className="rounded-lg border border-dark-border bg-dark-bg px-2.5 py-1 text-[11px] text-white outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              >
                {departments.map((d: string) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </FilterDropdown>
            </div>

            {/* Employee Filter */}
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] uppercase font-bold text-dark-text3">Assignee:</span>
              <FilterDropdown
                value={selectedEmp}
                onChange={e => setSelectedEmp(e.target.value)}
                className="rounded-lg border border-dark-border bg-dark-bg px-2.5 py-1 text-[11px] text-white outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              >
                {employees.map((emp: string) => (
                  <option key={emp} value={emp}>{emp}</option>
                ))}
              </FilterDropdown>
            </div>

            {/* Status Filter */}
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] uppercase font-bold text-dark-text3">Status:</span>
              <FilterDropdown
                value={selectedStatus}
                onChange={e => setSelectedStatus(e.target.value)}
                className="rounded-lg border border-dark-border bg-dark-bg px-2.5 py-1 text-[11px] text-white outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              >
                {statuses.map((st: string) => (
                  <option key={st} value={st}>{st === "All" ? "All" : st.toUpperCase()}</option>
                ))}
              </FilterDropdown>
            </div>

            <span className="rounded-full bg-indigo-500/15 border border-indigo-500/30 px-2.5 py-0.5 text-[10px] font-black text-indigo-400">
              {filteredRuns.length} of {summary.active_runs.length} Runs Shown
            </span>
          </div>
        </div>
        <div className="overflow-x-auto">
          <ColorableTable id="SopPage-8"><table className="w-full text-xs text-left">
            <thead className="border-b border-dark-border bg-dark-bg2 text-[10px] uppercase text-dark-text3">
              <tr>
                <th className="px-2 py-2.5">Run ID</th>
                <th className="px-2 py-2.5">SOP Name</th>
                <th className="px-2 py-2.5">Version</th>
                <th className="px-2 py-2.5">Department</th>
                <th className="px-2 py-2.5">Started By</th>
                <th className="px-2 py-2.5">Started At</th>
                <th className="px-2 py-2.5">Due Date</th>
                <th className="px-2 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredRuns.length > 0 ? (
                filteredRuns.map((run: any) => (
                  <tr key={run.id} className="border-b border-dark-border/50 hover:bg-dark-bg3/50 h-10">
                    <td className="whitespace-nowrap px-2 py-2 font-mono text-indigo-400">#{run.id}</td>
                    <td className="whitespace-nowrap px-2 py-2 font-bold text-dark-text2">{run.sop_name}</td>
                    <td className="whitespace-nowrap px-2 py-2 font-mono text-dark-text3">{run.version_number}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-dark-text3">{run.department_name || "Unassigned"}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{run.started_by_name}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-dark-text3">
                      {new Date(run.started_at).toLocaleDateString()}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-dark-text2">{run.due_date || "-"}</td>
                    <td className="whitespace-nowrap px-2 py-2">
                      <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${run.status === "completed" ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" :
                          run.status === "blocked" ? "bg-amber-500/10 text-amber-400 border border-amber-500/20 animate-pulse" :
                            run.status === "failed" ? "bg-rose-500/10 text-rose-400 border border-rose-500/20" :
                              "bg-sky-500/10 text-sky-400 border border-sky-500/20"
                        }`}>
                        {run.status.toUpperCase()}
                      </span>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={8} className="px-5 py-6 text-center text-sm text-dark-text3 italic">No runs matching the filters.</td>
                </tr>
              )}
            </tbody>
          </table></ColorableTable>
        </div>
      </div>
    </div>
    </PageLoadingBoundary>
  );
}
